'use strict';
const http=require('node:http'), net=require('node:net'), fs=require('node:fs'), cp=require('node:child_process'), crypto=require('node:crypto');
const {WebSocketServer}=require('ws');
const tag='/data/MCH_LATENCY_FIXTURE';if(fs.readFileSync(tag,'utf8').trim()!=='mc-headless-private-play-v1')throw Error('fixture marker missing');
const fabricEnabled=process.env.MCH_FIXTURE_FABRIC_LOOK==='1';
const origin='http://127.0.0.1:43102', cookie='mch_play_fixture', bodyMax=48000;
const bootstrap=crypto.randomBytes(32).toString('hex'), session=crypto.randomBytes(32).toString('hex');
fs.writeFileSync('/data/private-bridge/browser-fixture-bootstrap',bootstrap,{mode:0o600,flag:'wx'});
let mode='widgets',mediaChild=null,control=null,fabricControl=null,xReady=false,fReady=false,socketClient=null,sdpResource=null,posting=false,lastFrame=0,nextSeq=0,generation=null,epoch=0;
const log=(event,extra={})=>console.log(JSON.stringify({event,atNs:process.hrtime.bigint().toString(),...extra}));
const authed=(req)=>req.headers.host==='127.0.0.1:43102' && [req.headers.cookie?.split(';').map(s=>s.trim()).filter(s=>s.startsWith(cookie+'='))].some(x=>x?.length===1&&equal(x[0].slice(cookie.length+1),session));
function equal(a,b){return typeof a==='string'&&a.length===b.length&&crypto.timingSafeEqual(Buffer.from(a),Buffer.from(b));}
const same=(r)=>r.headers.origin===origin&&(!r.headers['sec-fetch-site']||r.headers['sec-fetch-site']==='same-origin');
function plain(res,code,obj={}){if(res.headersSent)return;res.writeHead(code,{'content-type':'application/json','cache-control':'no-store','x-content-type-options':'nosniff'});res.end(JSON.stringify(obj));}
function read(req,max=bodyMax){return new Promise((resolve,reject)=>{let bufs=[],count=0;req.on('data',d=>{count+=d.length;if(count>max){reject(Error('oversize'));req.destroy();}else bufs.push(d);});req.on('error',reject);req.on('end',()=>resolve(Buffer.concat(bufs)));});}
function release(why){
 const controls=[control,fabricControl];control=null;fabricControl=null;xReady=false;fReady=false;
 for(const c of controls)if(c){if(!c.destroyed&&generation)c.end(JSON.stringify({t:'clear',g:generation,s:++nextSeq})+'\n');else c.destroy();}
 generation=null;log('release_requested',{why});
}
function openFixtureActuator(path,which){
 const e=epoch;const own=generation;const c=net.createConnection(path);
 c.on('connect',()=>{
  if(mode!=='play'||e!==epoch||!generation||own!==generation){c.destroy();return;}
  c.write(JSON.stringify({t:'open',g:generation,s:0})+'\n');if(which==='fabric')fReady=true;else xReady=true;
 });
 c.on('error',()=>{if(e===epoch&&mode==='play')cleanup(which+'_input_socket_error');});
 c.on('close',()=>{if(e===epoch&&mode==='play')cleanup(which+'_input_socket_closed');});
 return c;
}
function cleanup(why){
 epoch++;release(why);mode='widgets';sdpResource=null;posting=false;lastFrame=0;const client=socketClient;socketClient=null;
 if(client)client.close(1000,'Widgets');
 if(mediaChild){const p=mediaChild;mediaChild=null;p.stdin.end('stop\n');const grace=setTimeout(()=>{if(p.exitCode===null&&p.signalCode===null)p.kill('SIGKILL');},1500);grace.unref();}
 log('widgets_requested',{why});
}
function start(){
 if(mode!=='widgets'||mediaChild)return false;
 const p=cp.spawn('/bin/bash',['/fixture/node/worker.sh'],{env:{...process.env,DISPLAY:':93'},stdio:['pipe','pipe','inherit']});
 mediaChild=p;mode='play';generation=crypto.randomBytes(16).toString('hex');nextSeq=0;lastFrame=0;const launch=++epoch;
 p.stdin.on('error',()=>{});p.on('error',()=>{if(epoch===launch)cleanup('worker_error');});
 let fragment='';p.stdout.on('data',b=>{fragment+=b.toString();if(fragment.length>65536)return cleanup('worker_log_oversize');let i;while((i=fragment.indexOf('\n'))>=0){const q=fragment.slice(0,i);fragment=fragment.slice(i+1);try{const a=JSON.parse(q);if(a.event==='render_notify_snap')log('render_notify_snap',{source_id:a.source_id,expected_source_id:a.expected_source_id,game_ns:a.game_ns,notice_ns:a.notice_ns,snap_ns:a.snap_ns});else if(a.event==='render_notify_gap')log('render_notify_gap',{wanted:a.wanted,actual:a.actual,misses:a.misses});else if(a.event==='render_notice_coalesced')log('render_notice_coalesced',{wanted:a.wanted,skipped:a.skipped});else if(a.event==='render_notice_expired')log('render_notice_expired',{wanted:a.wanted,age_ns:a.age_ns,misses:a.misses});else if(a.event==='media_trace')log('media_trace',{stage:a.stage,seq:a.seq,clock_ns:a.clock_ns,pts_ns:a.pts_ns,source_id:a.source_id,rtp_timestamp:a.rtp_timestamp});else if(typeof a.event==='string')log('worker_notice',{name:a.event,encoders:a.encoders,peers:a.peers,found:a.found,ok:a.ok,clock_ns:a.clock_ns});}catch{}}});
 p.on('exit',(code,signal)=>{log('worker_exit',{code,signal});if(epoch===launch)cleanup('worker_exit');});
 setTimeout(()=>{if(epoch===launch&&!lastFrame)cleanup('first_frame_expired');},12000).unref();log('play_requested');return true;
}
let lastRateAt=0,rate=0;
function forward(o){
 if(!control||!generation||control.destroyed||!xReady||(fabricEnabled&&(!fabricControl||fabricControl.destroyed||!fReady)))return;
 const sockets=o.t==='ping'&&fabricEnabled?[control,fabricControl]:o.t==='look'&&fabricEnabled?[fabricControl]:[control];
 for(const c of sockets){
  if(c.writableLength>8192){cleanup('control_backlog');return;}
  const s=++nextSeq;if(o.t==='look')log('look_unix_write',{action:o.action,sequence:s,path:fabricEnabled?'fabric':'x11'});
  c.write(JSON.stringify({...o,g:generation,s})+'\n');
 }
}
function frame(ws,m){
 if(socketClient!==ws||mode!=='play'||!generation||!sdpResource)return;
 if(m.t==='clear'){cleanup('browser_clear');return;}
 if(m.t==='frame'){
  if(Number.isInteger(m.id)&&m.id>=0&&m.id>ws.lastFrameId){
   ws.lastFrameId=m.id;
   if(fabricEnabled&&(!Number.isInteger(m.source)||m.source<0||m.source>65535||m.source===ws.lastSource))return;
   if(fabricEnabled)ws.lastSource=m.source;
   lastFrame=performance.now();
   if(!control){
    control=openFixtureActuator('/data/private-bridge/fixture-play-controls.sock','x11');
    if(fabricEnabled)fabricControl=openFixtureActuator('/data/private-bridge/fixture-fabric-look.sock','fabric');
   }else forward({t:'ping'});
  }
  return;
 }
 if(!lastFrame||performance.now()-lastFrame>225)return;
 const now=performance.now();if(now-lastRateAt>1000){rate=0;lastRateAt=now;}if(++rate>280)return cleanup('control_rate_exceeded');
 const codes=/^(Key[WASDE]|Space|ShiftLeft|ControlLeft|Digit[1-9])$/;
 if(m.t==='key'&&codes.test(m.code)&&typeof m.on==='boolean')return forward({t:'key',code:m.code,on:m.on});
 if(m.t==='button'&&[1,3].includes(m.b)&&typeof m.on==='boolean')return forward({t:'button',b:m.b,on:m.on});
 if(m.t==='look'&&[m.x,m.y].every(x=>Number.isInteger(x)&&Math.abs(x)<=100)&&Number.isInteger(m.action)&&m.action>0&&m.action<100000000){log('look_ws_receipt',{action:m.action,x:m.x,y:m.y});return forward({t:'look',x:m.x,y:m.y,action:m.action});}
 if(m.t==='scroll'&&[-1,1].includes(m.dy))return forward({t:'scroll',dy:m.dy});
}
function proxySdp(body,path,method){return new Promise((resolve,reject)=>{
 const req=http.request({hostname:'127.0.0.1',port:43103,path,method,headers:body?{'Content-Type':'application/sdp','Content-Length':body.length}:undefined,timeout:6000},r=>{let b=[],size=0;r.on('data',x=>{size+=x.length;if(size>bodyMax)r.destroy(Error('upstream too large'));else b.push(x);});r.on('error',reject);r.on('end',()=>resolve([r.statusCode,r.headers,Buffer.concat(b)]));});req.on('timeout',()=>req.destroy(Error('relay timeout')));req.on('error',reject);req.end(body);
});}
const server=http.createServer(async(req,res)=>{
 try{
  const path=req.url;if(!path.startsWith('/')||path.includes('?')||path.includes('%')||req.headers.host!=='127.0.0.1:43102')return plain(res,404);
  if(path==='/session'&&req.method==='POST'){
   if(!same(req)||!equal(req.headers['x-fixture-bootstrap'],bootstrap))return plain(res,401);
   res.setHeader('set-cookie',`${cookie}=${session}; Path=/; HttpOnly; SameSite=Strict`);return plain(res,200,{ok:true});
  }
  if(path==='/'&&req.method==='GET'){
   res.writeHead(200,{'content-type':'text/html; charset=utf-8','cache-control':'no-store','Content-Security-Policy':"default-src 'self'; script-src 'self'; media-src 'self' blob:; connect-src 'self' ws://127.0.0.1:43102; style-src 'unsafe-inline'"});return res.end(fs.readFileSync('/fixture/node/index.html'));
  }
  if(path==='/ui.js'&&req.method==='GET'){res.writeHead(200,{'content-type':'application/javascript','cache-control':'no-store'});return res.end(fs.readFileSync('/fixture/node/ui.js'));}
  if(!authed(req))return plain(res,401);
  if(path==='/clock-sample'&&req.method==='GET'){return plain(res,200,{ns:process.hrtime.bigint().toString()});}
  if(path==='/state'&&req.method==='GET')return plain(res,200,{mode,worker:!!mediaChild,peer:!!sdpResource,armed:!!control&&xReady&&(!fabricEnabled||!!fabricControl&&fReady)});
  if(!same(req))return plain(res,403);
  if(path==='/play'&&req.method==='POST')return plain(res,start()?202:409);
  if(path==='/widgets'&&req.method==='POST'){cleanup('widgets_button');return plain(res,200);}
  if(path==='/video'&&req.method==='POST'&&req.headers['content-type']==='application/sdp'){
   if(mode!=='play'||posting||sdpResource||!mediaChild)return plain(res,409);
   posting=true;const at=epoch;
   try{const body=await read(req);let resp;log('whep_offer_received');
    for(let attempt=0;attempt<15;attempt++){
     try{resp=await proxySdp(body,'/whep/endpoint','POST');break;}catch(e){if(e.code!=='ECONNREFUSED'||attempt===14)throw e;await new Promise(r=>setTimeout(r,100));}
    }
    if(at!==epoch)return plain(res,409);
    const [status,h,data]=resp;
    if(status!==201||!/^\/whep\/resource\/[A-Za-z0-9_-]{1,128}$/.test(h.location||'')){log('whep_did_not_create',{status});return plain(res,502);}
    log('whep_answer_ready');sdpResource=h.location;res.writeHead(201,{'Content-Type':'application/sdp','Cache-Control':'no-store'});return res.end(data);
   }finally{if(at===epoch)posting=false;}
  }
  return plain(res,404);
 }catch(e){log('request_failed',{kind:e.code||e.name});return plain(res,502);}
});
const ws=new WebSocketServer({noServer:true,maxPayload:600,perMessageDeflate:false});
server.on('upgrade',(req,sock,head)=>{if(req.url!=='/controls'||!same(req)||!authed(req)||mode!=='play'||socketClient){sock.end('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n');return;}ws.handleUpgrade(req,sock,head,c=>{socketClient=c;c.lastFrameId=-1;c.on('message',b=>{try{frame(c,JSON.parse(b));}catch{cleanup('bad_message');}});c.on('error',()=>{});c.on('close',()=>{if(socketClient===c)cleanup('browser_socket_closed');});});});
setInterval(()=>{if(mode==='play'&&lastFrame&&performance.now()-lastFrame>225)cleanup('stale_video');},30).unref();
for(const signal of ['SIGTERM','SIGINT'])process.on(signal,()=>{cleanup(signal);server.close(()=>process.exit(0));setTimeout(()=>process.exit(0),1700).unref();});
server.listen(43102,'127.0.0.1',()=>log('fixture_gateway_ready'));
