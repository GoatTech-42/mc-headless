use gst::glib;
use gst::prelude::*;
use std::io::{BufRead, Write};
use std::sync::{Arc, atomic::{AtomicBool, AtomicU64, AtomicUsize, Ordering}, mpsc::{sync_channel,SyncSender}};

#[repr(C)] struct TimeSpec{sec:i64,nsec:i64}
unsafe extern "C" { fn clock_gettime(clock:i32, ts:*mut TimeSpec)->i32; }
fn mono()->u64 {let mut v=TimeSpec{sec:0,nsec:0};if unsafe {clock_gettime(1,&mut v)}==0 {v.sec as u64*1_000_000_000+v.nsec as u64} else {0}}
struct Trace {stage:&'static str, seq:u64, now:u64, pts:u64, mark:i32}
fn marker(data:&[u8])->i32{
 if data.len()<640*9{return -1;} let mut bits=0u32;
 for i in 0..24 {let x=4+4*i;let v=(data[6*640+x+1] as u32+data[6*640+x+2] as u32+data[7*640+x+1] as u32+data[7*640+x+2] as u32)/4;if v>65&&v<165{return -1;}if v>=165{bits|=1<<i;} }
 if bits&15!=5{return -1;} let gray=(bits>>4)&65535;if ((gray^(gray>>4)^(gray>>8)^(gray>>12))&15)!=(bits>>20){return -1;}
 let mut id=gray;let mut n=gray>>1;while n>0 {id^=n;n>>=1;}id as i32
}
fn instrument(pipeline:&gst::Pipeline, element:&str, pad:&str, stage:&'static str, send:SyncSender<Trace>)->Result<(),Box<dyn std::error::Error>>{
 let pad=pipeline.by_name(element).ok_or("trace element missing")?.static_pad(pad).ok_or("trace pad missing")?;let ids=AtomicU64::new(0);
 pad.add_probe(gst::PadProbeType::BUFFER,move |_,p|{
 if let Some(gst::PadProbeData::Buffer(ref b))=p.data{let now=mono();let pts=b.pts().map(|x|x.nseconds()).unwrap_or(u64::MAX);let mark=if stage=="pre_x264" {b.map_readable().ok().map(|x|marker(x.as_slice())).unwrap_or(-1)} else {-1};let _=send.try_send(Trace{stage,seq:ids.fetch_add(1,Ordering::Relaxed),now,pts,mark});}
 gst::PadProbeReturn::Ok
 });Ok(())
}

#[link(name = "X11")]
unsafe extern "C" { fn XInitThreads() -> std::ffi::c_int; }

fn line(s: &str) {
    println!("{s}"); let _ = std::io::stdout().flush();
}
fn main() -> Result<(), Box<dyn std::error::Error>> {
    if unsafe { XInitThreads() } == 0 { return Err("XInitThreads failed".into()); }
    gst::init()?;
    for name in ["rtph264pay", "x264enc", "h264parse", "webrtcbin", "whepserversink"] {
        let f = gst::ElementFactory::find(name).ok_or("required factory missing")?;
        let _ = f.load()?;
    }
    let pay = gst::ElementFactory::factories_with_type(gst::ElementFactoryType::PAYLOADER, gst::Rank::MARGINAL);
    let h264 = pay.iter().any(|f|f.name()=="rtph264pay");
    line(&format!("{{\"event\":\"h264_payloader_discovery\",\"found\":{h264},\"list\":{}}}",pay.len()));

    let mut args = std::env::args(); args.next();
    let local_source = match (args.next().as_deref(), args.next()) {
        (Some("color-bars"), None) => "videotestsrc name=capture is-live=true pattern=ball",
        (Some("fixture-x11"), None) if std::env::var("DISPLAY").as_deref() == Ok(":93") =>
            "ximagesrc name=capture display-name=:93 use-damage=false show-pointer=false startx=0 starty=0 endx=639 endy=359",
        _ => return Err("expected color-bars or fixture-x11 on the dedicated fixture display".into()),
    };
    // Only raw frames may be dropped. Keep the encoded access-unit sequence intact.
    let graph = format!("{local_source} ! video/x-raw,width=640,height=360,framerate=30/1 ! queue max-size-buffers=2 max-size-time=0 max-size-bytes=0 leaky=downstream ! videoconvert ! video/x-raw,format=I420 ! x264enc name=capped_encoder speed-preset=ultrafast tune=zerolatency bframes=0 rc-lookahead=0 sync-lookahead=0 threads=1 key-int-max=30 bitrate=1800 ! h264parse config-interval=-1 ! video/x-h264,stream-format=byte-stream,alignment=au,profile=constrained-baseline ! whepserversink name=relay");
    let pipeline = gst::parse::launch(&graph)?.downcast::<gst::Pipeline>().map_err(|_| "not a pipeline")?;
    let relay = pipeline.by_name("relay").ok_or("missing relay")?;
    let relay_child = relay.dynamic_cast_ref::<gst::ChildProxy>().ok_or("missing child proxy")?;
    let signaller = relay_child.child_by_name("signaller").ok_or("missing WHEP signaller")?;
    signaller.set_property("host-addr", "http://127.0.0.1:43103");
    signaller.set_property("stun-server", None::<String>);
    signaller.set_property("turn-servers", gst::Array::new(Vec::<glib::SendValue>::new()));
    signaller.set_property("timeout", 5u32);
    signaller.set_property("send-counter-offer", false);
    relay.set_property("stun-server", None::<String>);
    relay.set_property("turn-servers", gst::Array::new(Vec::<glib::SendValue>::new()));
    relay.set_property("video-caps", gst::Caps::builder("video/x-h264").build());
    relay.set_property("enable-control-data-channel", false);
    relay.set_property_from_str("congestion-control", "disabled");
    relay.set_property("do-fec", false);
    if std::env::var("MCH_PLAY_TRACE").as_deref()==Ok("1") {
        let (send,recv)=sync_channel::<Trace>(256);
        instrument(&pipeline,"capture","src","capture",send.clone())?;
        instrument(&pipeline,"capped_encoder","sink","pre_x264",send.clone())?;
        instrument(&pipeline,"capped_encoder","src","post_x264",send)?;
        std::thread::spawn(move || for row in recv {line(&format!(r#"{{"event":"media_trace","stage":"{}","seq":{},"clock_ns":"{}","pts_ns":"{}","source_id":{}}}"#,row.stage,row.seq,row.now,row.pts,row.mark));});
    }
    let peers = Arc::new(AtomicUsize::new(0));
    let done = Arc::new(AtomicBool::new(false));
    let over = Arc::clone(&done);
    let pp = Arc::clone(&peers);
    relay.connect("consumer-added", false, move |values| {
        if let Ok(webrtc) = values[2].get::<gst::Element>() {
            let ice = webrtc.property::<glib::Object>("ice-agent");
            let local = ice.emit_by_name::<bool>("add-local-ip-address", &[&"127.0.0.1"]);
            line(&format!("{{\"event\":\"loopback_candidate_configured\",\"ok\":{local}}}"));
            if !local { over.store(true, Ordering::SeqCst); }
        }
        let n = pp.fetch_add(1, Ordering::SeqCst) + 1;
        line(&format!("{{\"event\":\"peer_added\",\"peers\":{n}}}"));
        if n != 1 { over.store(true, Ordering::SeqCst); }
        None
    });
    let pp = Arc::clone(&peers);
    relay.connect("consumer-removed", false, move |_| {
        let _ = pp.fetch_update(Ordering::SeqCst, Ordering::SeqCst, |v| Some(v.saturating_sub(1)));
        let n = pp.load(Ordering::SeqCst);
        line(&format!("{{\"event\":\"peer_removed\",\"peers\":{n}}}"));
        None
    });
    let stdin_done = Arc::clone(&done);
    std::thread::spawn(move || {
        let mut s = String::new(); let _ = std::io::stdin().lock().read_line(&mut s);
        stdin_done.store(true, Ordering::SeqCst);
    });
    pipeline.set_state(gst::State::Playing)?;
    line("{\"event\":\"pipeline_starting\",\"encoders\":1,\"peers\":0}");
    let bus = pipeline.bus().ok_or("bus not present")?;
    let mut failure = None;
    while !done.load(Ordering::SeqCst) {
        if let Some(msg) = bus.timed_pop(gst::ClockTime::from_mseconds(100)) {
            use gst::MessageView;
            match msg.view() {
                MessageView::Error(e) => { failure = Some(e.error().to_string()); break; }
                MessageView::Eos(..) => break,
                _ => (),
            }
        }
    }
    pipeline.set_state(gst::State::Null)?;
    line("{\"event\":\"pipeline_stopped\",\"encoders\":0,\"peers\":0}");
    if let Some(e) = failure { return Err(e.into()); }
    Ok(())
}
