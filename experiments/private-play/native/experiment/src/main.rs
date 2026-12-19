use gst::glib;
use gst::prelude::*;
use std::io::{BufRead, Write};
use std::sync::{Arc, atomic::{AtomicBool, AtomicU64, AtomicUsize, Ordering}, mpsc::{sync_channel,SyncSender}};

#[repr(C)] struct TimeSpec{sec:i64,nsec:i64}
unsafe extern "C" { fn clock_gettime(clock:i32, ts:*mut TimeSpec)->i32; }
fn mono()->u64 {let mut v=TimeSpec{sec:0,nsec:0};if unsafe {clock_gettime(1,&mut v)}==0 {v.sec as u64*1_000_000_000+v.nsec as u64} else {0}}
struct Trace {stage:&'static str, seq:u64, now:u64, pts:u64, mark:i32,rtp:Option<u32>}
fn marker(data:&[u8])->i32{
 if data.len()<640*9{return -1;} let mut bits=0u32;
 for i in 0..24 {let x=4+4*i;let v=(data[6*640+x+1] as u32+data[6*640+x+2] as u32+data[7*640+x+1] as u32+data[7*640+x+2] as u32)/4;if v>65&&v<165{return -1;}if v>=165{bits|=1<<i;} }
 if bits&15!=5{return -1;} let gray=(bits>>4)&65535;if ((gray^(gray>>4)^(gray>>8)^(gray>>12))&15)!=(bits>>20){return -1;}
 let mut id=gray;let mut n=gray>>1;while n>0 {id^=n;n>>=1;}id as i32
}
fn instrument(pipeline:&gst::Pipeline, element:&str, pad:&str, stage:&'static str, send:SyncSender<Trace>)->Result<(),Box<dyn std::error::Error>>{
 let pad=pipeline.by_name(element).ok_or("trace element missing")?.static_pad(pad).ok_or("trace pad missing")?;let ids=AtomicU64::new(0);
 pad.add_probe(gst::PadProbeType::BUFFER,move |_,p|{
 if let Some(gst::PadProbeData::Buffer(ref b))=p.data{let now=mono();let pts=b.pts().map(|x|x.nseconds()).unwrap_or(u64::MAX);let mark=if stage=="pre_x264" {b.map_readable().ok().map(|x|marker(x.as_slice())).unwrap_or(-1)} else {-1};let _=send.try_send(Trace{stage,seq:ids.fetch_add(1,Ordering::Relaxed),now,pts,mark,rtp:None});}
 gst::PadProbeReturn::Ok
 });Ok(())
}

#[link(name = "X11")]
unsafe extern "C" { fn XInitThreads() -> std::ffi::c_int; }

fn line(s: &str) {
    println!("{s}"); let _ = std::io::stdout().flush();
}
fn rtp_probe(pad:&gst::Pad,stage:&'static str,send:SyncSender<Trace>){
    let seq=AtomicU64::new(0);
    pad.add_probe(gst::PadProbeType::BUFFER|gst::PadProbeType::BUFFER_LIST,move|_,info|{
        let check=|b:&gst::BufferRef|{
            let now=mono();if let Ok(packet)=b.map_readable(){let data=packet.as_slice();
                if data.len()<12||data[0]>>6!=2||data[1]&0x80==0{return;}
                let ts=u32::from_be_bytes([data[4],data[5],data[6],data[7]]);
                let pts=b.pts().map(|x|x.nseconds()).unwrap_or(u64::MAX);
                let _=send.try_send(Trace{stage,seq:seq.fetch_add(1,Ordering::Relaxed),now,pts,mark:-1,rtp:Some(ts)});
            }
        };
        match info.data.as_ref(){Some(gst::PadProbeData::Buffer(b))=>check(b),Some(gst::PadProbeData::BufferList(list))=>for b in list.iter(){check(b);},_=>{}}
        gst::PadProbeReturn::Ok
    });
}
mod render_capture {
 use super::*;
 use std::ffi::{c_char,c_int,c_ulong,c_void};
 use std::fs;
 use std::io::{Read,Write};
 use std::os::unix::fs::PermissionsExt;
 use std::os::unix::net::{UnixListener,UnixStream};
 use std::path::Path;
 use std::thread;
 use std::time::Duration;
 const SOCKET:&str="/data/private-bridge/fixture-render-notify.sock";
 const BYTES:usize=640*360*4;
 const MAX_NOTICE_NS:u64=50_000_000;
 #[repr(C)] struct Image{width:c_int,height:c_int,xoffset:c_int,format:c_int,data:*mut c_char,
  byte_order:c_int,bitmap_unit:c_int,bitmap_bit_order:c_int,bitmap_pad:c_int,depth:c_int,bytes_per_line:c_int,bits_per_pixel:c_int,
  red_mask:c_ulong,green_mask:c_ulong,blue_mask:c_ulong}
 #[link(name="X11")]
 unsafe extern "C" {
  fn XOpenDisplay(name:*const c_char)->*mut c_void;
  fn XDefaultRootWindow(d:*mut c_void)->c_ulong;
  fn XGetImage(d:*mut c_void,id:c_ulong,x:c_int,y:c_int,w:u32,h:u32,mask:c_ulong,format:c_int)->*mut Image;
  fn XDestroyImage(i:*mut Image)->c_int;
  fn XCloseDisplay(d:*mut c_void)->c_int;
 }
 struct Display(*mut c_void);impl Drop for Display{fn drop(&mut self){unsafe{XCloseDisplay(self.0);}}}
 struct PixelImage(*mut Image);impl Drop for PixelImage{fn drop(&mut self){unsafe{XDestroyImage(self.0);}}}
 struct Receipt;impl Drop for Receipt{fn drop(&mut self){let _=fs::remove_file(SOCKET);}}
 fn read_bgrx_marker(a:&[u8])->i32{
  let mut bits=0u32;
  for i in 0..24 {
   let x=4+4*i;let mut sum=0;for dy in 6..=7{for dx in 1..=2 {let off=(dy*640+x+dx)*4;sum+=a[off..off+3].iter().copied().map(u32::from).sum::<u32>();}}
   let v=sum/12;if v>70&&v<180{return -1;}if v>=180{bits|=1<<i;}
  }
  if bits&15!=5{return -1;}let gray=(bits>>4)&65535;if ((gray^(gray>>4)^(gray>>8)^(gray>>12))&15)!=(bits>>20){return -1;}
  let mut n=gray;let mut id=gray;while n>1{n>>=1;id^=n;}id as i32
 }
 fn snapshot(d:&Display,id:c_ulong)->Result<PixelImage,String>{
  let q=unsafe{XGetImage(d.0,id,0,0,640,360,c_ulong::MAX,2)};
  if q.is_null(){return Err("XGetImage failed".into());}
  let p=PixelImage(q);let im=unsafe{&*q};
  if im.data.is_null()||im.width!=640||im.height!=360||im.bytes_per_line!=640*4||im.bits_per_pixel!=32||im.byte_order!=0||(im.red_mask,im.green_mask,im.blue_mask)!=(0xff0000,0xff00,0xff){return Err("Unexpected X11 BGRx buffer layout".into());}
  Ok(p)
 }
 fn bytes(p:&PixelImage)->&[u8] {unsafe{std::slice::from_raw_parts((*p.0).data.cast::<u8>(),BYTES)}}
 pub fn start(pipeline:&gst::Pipeline,done:Arc<AtomicBool>)->Result<std::thread::JoinHandle<()>,Box<dyn std::error::Error>>{
  if std::env::var("DISPLAY").as_deref()!=Ok(":93")||Path::new(SOCKET).exists(){return Err("render capture exact fixture precondition failed".into());}
  let listener=UnixListener::bind(SOCKET)?;let guard=Receipt;fs::set_permissions(SOCKET,fs::Permissions::from_mode(0o600))?;listener.set_nonblocking(true)?;
  let source=pipeline.by_name("capture").ok_or("missing appsrc")?;
  Ok(thread::spawn(move||{
   let ret=run(listener,source,&done,&guard);
   if ret.is_err(){line(r#"{"event":"render_notify_capture_error"}"#);done.store(true,Ordering::SeqCst);}
  }))
 }
 fn run(listener:UnixListener,source:gst::Element,done:&AtomicBool,_guard:&Receipt)->Result<(),String>{
  let d=unsafe{XOpenDisplay(c":93".as_ptr())};if d.is_null(){return Err("display unavailable".into());}let d=Display(d);let root=unsafe{XDefaultRootWindow(d.0)};
  let mut conn:Option<UnixStream>=None;let mut b=[0u8;512];let mut messages=Vec::<u8>::with_capacity(1024);let mut prev=-1;let mut last_notice=-1;let mut misses=0u32;
  while !done.load(Ordering::SeqCst){
   if conn.is_none(){
    match listener.accept(){Ok((c,_))=>{c.set_nonblocking(true).map_err(|e|e.to_string())?;conn=Some(c);},Err(e) if e.kind()==std::io::ErrorKind::WouldBlock=>{},Err(e)=>return Err(e.to_string())}
   }
   let mut last=None;let mut dead=false;
   if let Some(c)=conn.as_mut(){
    while messages.len()<4096 {
     match c.read(&mut b){Ok(0)=>{dead=true;break;},Ok(n)=>messages.extend_from_slice(&b[..n]),Err(e) if e.kind()==std::io::ErrorKind::WouldBlock=>break,Err(_)=>{dead=true;break;}}
    }
    let n=messages.len()/16;if n>1{return Err("fixture notice capacity exceeded".into());}
    for row in messages.chunks_exact(16){let head=u32::from_be_bytes(row[0..4].try_into().unwrap());let mark=u32::from_be_bytes(row[4..8].try_into().unwrap());let ns=u64::from_be_bytes(row[8..16].try_into().unwrap());if head!=0x4d434846||mark>65535||ns==0{return Err("invalid private frame notice".into());}last=Some((mark as i32,ns));}
    messages.drain(..n*16);
   }
   if dead{conn=None;messages.clear();last=None;last_notice=-1;}
   if let Some((wanted,game_ns))=last {
    let recv=mono();
    let skips=if last_notice<0{0}else{(wanted-last_notice-1)&65535};last_notice=wanted;
    if skips>0{line(&format!(r#"{{"event":"render_notice_coalesced","wanted":{wanted},"skipped":{skips}}}"#));}
    if recv.saturating_sub(game_ns)>MAX_NOTICE_NS{
      misses+=1;line(&format!(r#"{{"event":"render_notice_expired","wanted":{wanted},"age_ns":"{}","misses":{misses}}}"#,recv.saturating_sub(game_ns)));
      if let Some(c)=conn.as_mut(){if c.write_all(&[0xa5]).is_err(){conn=None;messages.clear();last_notice=-1;}}
      continue;
    }
    let mut snap=snapshot(&d,root)?;let mut found=read_bgrx_marker(bytes(&snap));
    if found==prev||found<0||((found-wanted)&65535)>1 {thread::sleep(Duration::from_millis(1));snap=snapshot(&d,root)?;found=read_bgrx_marker(bytes(&snap));}
    if found==prev||found<0||((found-wanted)&65535)>1 {
      misses+=1;line(&format!(r#"{{"event":"render_notify_gap","wanted":{wanted},"actual":{found},"misses":{misses}}}"#));
      if let Some(c)=conn.as_mut(){if c.write_all(&[0xa5]).is_err(){conn=None;messages.clear();last_notice=-1;}}
      continue;
    }
    let at=mono();let b=gst::Buffer::from_mut_slice(bytes(&snap).to_vec());
    line(&format!(r#"{{"event":"render_notify_snap","source_id":{found},"expected_source_id":{wanted},"game_ns":"{game_ns}","notice_ns":"{recv}","snap_ns":"{at}"}}"#));
    let flow=source.emit_by_name::<gst::FlowReturn>("push-buffer",&[&b]);if flow!=gst::FlowReturn::Ok&&!done.load(Ordering::SeqCst){return Err("appsrc push failed".into());}
    prev=found;
    if let Some(c)=conn.as_mut(){if c.write_all(&[0xa5]).is_err(){conn=None;messages.clear();last_notice=-1;}}
   } else {thread::sleep(Duration::from_millis(1));}
  }
  Ok(())
 }
}
fn main() -> Result<(), Box<dyn std::error::Error>> {
    if unsafe { XInitThreads() } == 0 { return Err("XInitThreads failed".into()); }
    gst::init()?;
    let preflight=std::env::args().nth(1).as_deref()==Some("--preflight-registry");
    for name in ["rtph264pay", "rtph264depay", "x264enc", "h264parse", "webrtcbin", "errorignore", "whepserversink"] {
        let f = gst::ElementFactory::find(name).ok_or("required factory missing")?;
        let _ = f.load()?;
    }
    let pay = gst::ElementFactory::factories_with_type(gst::ElementFactoryType::PAYLOADER, gst::Rank::MARGINAL);
    let h264 = pay.iter().any(|f|f.name()=="rtph264pay");
    line(&format!("{{\"event\":\"h264_payloader_discovery\",\"found\":{h264},\"list\":{}}}",pay.len()));

    if preflight {
        if !h264{return Err("H.264 payloader preflight denied".into());}
        line(r#"{"event":"fixture_registry_preflight_ok","encoders":0,"peers":0}"#);
        return Ok(());
    }
    let mut args = std::env::args(); args.next();
    let notify=std::env::var("MCH_PLAY_CAPTURE_EXPERIMENT").as_deref()==Ok("render-notify");
    let local_source = match (args.next().as_deref(), args.next()) {
        (Some("color-bars"), None) => "videotestsrc name=capture is-live=true pattern=ball",
        (Some("fixture-x11"), None) if notify&&std::env::var("DISPLAY").as_deref()==Ok(":93") =>
            "appsrc name=capture is-live=true do-timestamp=true format=time max-buffers=1 max-bytes=1000000 max-time=0 leaky-type=downstream caps=video/x-raw,format=BGRx,width=640,height=360,framerate=30/1",
        (Some("fixture-x11"), None) if std::env::var("DISPLAY").as_deref() == Ok(":93") =>
            "ximagesrc name=capture display-name=:93 use-damage=false show-pointer=false startx=0 starty=0 endx=639 endy=359",
        _ => return Err("expected color-bars or fixture-x11 on the dedicated fixture display".into()),
    };
    // Only raw frames may be dropped. Keep the encoded access-unit sequence intact.
    let variant=std::env::var("MCH_PLAY_MEDIA_EXPERIMENT").unwrap_or_else(|_|"reference".into());
    let (format,key_interval)=match variant.as_str(){"reference"=>("byte-stream",30),"avc3"=>("avc3",30),"idr10"=>("byte-stream",10),_=>return Err("unknown fixture media experiment".into())};
    let raw_queue=if notify||std::env::var("MCH_PLAY_EXPERIMENT_MATCH_QUEUE").as_deref()==Ok("1") {1} else {2};
    let graph = format!("{local_source} ! video/x-raw,width=640,height=360,framerate=30/1 ! queue max-size-buffers={raw_queue} max-size-time=0 max-size-bytes=0 leaky=downstream ! videoconvert ! video/x-raw,format=I420 ! x264enc name=capped_encoder speed-preset=ultrafast tune=zerolatency bframes=0 rc-lookahead=0 sync-lookahead=0 threads=1 key-int-max={key_interval} bitrate=1800 ! h264parse config-interval=-1 ! video/x-h264,stream-format={format},alignment=au,profile=constrained-baseline ! whepserversink name=relay");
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
    signaller.connect("session-requested",false,move |_|{line(&format!(r#"{{"event":"signaller_session_requested","clock_ns":"{}"}}"#,mono()));None});
    if std::env::var("MCH_PLAY_TRACE").as_deref()==Ok("1") {
        let (send,recv)=sync_channel::<Trace>(256);
        instrument(&pipeline,"capture","src","capture",send.clone())?;
        instrument(&pipeline,"capped_encoder","sink","pre_x264",send.clone())?;
        instrument(&pipeline,"capped_encoder","src","post_x264",send.clone())?;
        let out=send.clone();
        relay.connect("payloader-setup",false,move|v|{
            if v[1].get::<String>().ok().as_deref()!=Some("discovery") && let Ok(el)=v[3].get::<gst::Element>() && let Some(pad)=el.static_pad("src") {rtp_probe(&pad,"rtp_payloader_out",out.clone());}
            Some(false.to_value())
        });
        relay.connect("consumer-pipeline-created",false,move|v|{
            line(&format!(r#"{{"event":"consumer_pipeline_created","clock_ns":"{}"}}"#,mono()));
            if let Ok(p)=v[2].get::<gst::Bin>() {
                let out=send.clone();
                p.connect_deep_element_added(move|_,_,el|{
                    if el.factory().map(|f|f.name()=="rtpbin").unwrap_or(false){
                        for pad in el.src_pads(){if pad.name().starts_with("send_rtp_src_"){rtp_probe(&pad,"rtpbin_out",out.clone());}}
                        let out=out.clone();el.connect_pad_added(move|_,pad|{if pad.name().starts_with("send_rtp_src_"){rtp_probe(pad,"rtpbin_out",out.clone());}});
                    }
                });
            }
            None
        });
        std::thread::spawn(move || for row in recv {line(&format!(r#"{{"event":"media_trace","stage":"{}","seq":{},"clock_ns":"{}","pts_ns":"{}","source_id":{},"rtp_timestamp":{}}}"#,row.stage,row.seq,row.now,row.pts,row.mark,row.rtp.map(|x|x.to_string()).unwrap_or_else(||"null".into())));});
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
    let capture_thread=if notify {Some(render_capture::start(&pipeline,done.clone())?)}else{None};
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
    done.store(true,Ordering::SeqCst);
    if let Some(t)=capture_thread {let _=t.join();}
    pipeline.set_state(gst::State::Null)?;
    line("{\"event\":\"pipeline_stopped\",\"encoders\":0,\"peers\":0}");
    if let Some(e) = failure { return Err(e.into()); }
    Ok(())
}
