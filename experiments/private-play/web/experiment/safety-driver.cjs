'use strict';
// Scratch driver; DevTools is an inherited pipe, never a listener.
const cp=require('node:child_process'),fs=require('node:fs');
const virtual=process.env.MCH_FIXTURE_VIRTUAL_SEAT==='1';
const testCase=process.env.MCH_FIXTURE_SAFETY_CASE||'escape';
if(!['escape','pointer-unlock','stale-frame','node-stall'].includes(testCase))throw Error('unsupported fixture safety case');
const mode=process.argv[2]||'smoke';if(!['smoke','look','course','course-short','safety'].includes(mode))throw Error('unknown run mode');
const auth=fs.readFileSync(process.env.MCH_FIXTURE_AUTH || '/fixture-auth/browser-fixture-bootstrap','utf8').trim();if(!/^[0-9a-f]{64}$/.test(auth))throw Error('fixture sign-in missing');
const args=['--remote-debugging-pipe','--user-data-dir='+(process.env.MCH_FIXTURE_BROWSER_PROFILE||'/browser-state/profile'),'--no-first-run','--disable-background-networking','--disable-sync','--disable-default-apps','--force-device-scale-factor=1','--window-size=1040,650','--autoplay-policy=no-user-gesture-required','--disable-extensions','--mute-audio','--disable-gpu','--allow-loopback-in-peer-connection','--disable-features=WebRtcHideLocalIpsWithMdns'];
if(virtual)args.push('--kiosk','--ozone-platform=x11','--disable-setuid-sandbox');
if(process.env.MCH_ISOLATED_BROWSER_NO_SANDBOX==='1')args.push('--no-sandbox');
const browser=cp.spawn(process.env.MCH_FIXTURE_CHROME||'/chrome/chrome-headless-shell',args,{stdio:['ignore','ignore','pipe','pipe','pipe']});
browser.stderr.pipe(process.stderr);
let id=0,buffer=Buffer.alloc(0),fail;const pending=new Map();
const nap=(ms)=>new Promise(ok=>setTimeout(ok,ms));
const cdp=(method,params={},sessionId)=>new Promise((ok,bad)=>{const key=++id;const tim=setTimeout(()=>{pending.delete(key);bad(Error('CDP timeout '+method));},9000);pending.set(key,{ok,bad,tim});browser.stdio[3].write(JSON.stringify({id:key,method,params,...(sessionId?{sessionId}:{})})+'\0');});
browser.stdio[4].on('data',x=>{buffer=Buffer.concat([buffer,x]);let pos;while((pos=buffer.indexOf(0))!==-1){const raw=buffer.subarray(0,pos);buffer=buffer.subarray(pos+1);let d;try{d=JSON.parse(raw);}catch{continue;}const q=pending.get(d.id);if(!q)continue;pending.delete(d.id);clearTimeout(q.tim); if(d.error)q.bad(Error(d.error.message));else q.ok(d.result);}});
browser.on('error',e=>{fail=e;});browser.on('exit',()=>{for(const q of pending.values()){clearTimeout(q.tim);q.bad(fail||Error('Chromium exited'));}pending.clear();});
const output=(event,data)=>console.log(JSON.stringify({event,...data}));
(async()=>{
 let S;
 const B=await cdp('Browser.getVersion');output('browser',{product:B.product,protocolVersion:B.protocolVersion,virtualSeat:virtual});
 const {targetId}=virtual?(await cdp('Target.getTargets')).targetInfos.find(t=>t.type==='page')||await cdp('Target.createTarget',{url:'about:blank'}):await cdp('Target.createTarget',{url:'about:blank',width:1040,height:650});
 const {sessionId}=await cdp('Target.attachToTarget',{targetId,flatten:true});S=sessionId;
 const I=(m,p={})=>cdp(m,p,S);
 const evalJs=async(expression)=>{const r=await I('Runtime.evaluate',{expression,awaitPromise:true,returnByValue:true});if(r.exceptionDetails)throw Error('browser fixture evaluate failed');return r.result.value;};
 const wait=async(f,label,ms=9000)=>{const stop=Date.now()+ms;do{const r=await f();if(r)return r;await nap(125);}while(Date.now()<stop);throw Error(label+' timeout');};
 const xdo=(args)=>new Promise((resolve,reject)=>cp.execFile('/usr/bin/xdotool',args,{timeout:1500},err=>err?reject(err):resolve()));
 const mover=(sign)=>xdo(['mousemove_relative','--',String(sign*12),'0']);
 const courseMode=mode.startsWith('course');
 if(courseMode&&!virtual)throw Error('This deterministic course needs the dedicated browser X11 seat');
 const click=async(selector)=>{const a=await evalJs(`(() => { const r=document.querySelector(${JSON.stringify(selector)}).getBoundingClientRect();return [r.x+r.width/2,r.y+r.height/2]; })()`);for(const type of ['mousePressed','mouseReleased'])await I('Input.dispatchMouseEvent',{type,x:a[0],y:a[1],button:'left',clickCount:1});return a;};
 if(virtual)await I('Page.bringToFront');
 await I('Page.enable');await I('Runtime.enable');await I('Page.navigate',{url:'http://127.0.0.1:43102/'});
 await wait(()=>evalJs('typeof fixtureReadout==="function"'),'fixture UI');
 const denied=await evalJs('fetch("/state").then(x=>x.status)');if(denied!==401)throw Error('anonymous fixture did not deny');
 const authorized=await evalJs(`fetch('/session',{method:'POST',headers:{'X-Fixture-Bootstrap':${JSON.stringify(auth)}}}).then(x=>x.status)`);
 if(authorized!==200)throw Error('synthetic auth failed');
 const pre=await evalJs('fetch("/state").then(x=>x.json())');if(pre.mode!=='widgets'||pre.worker||pre.peer)throw Error('initial widgets not idle');output('initial_widgets',pre);
 const anchors=async()=>evalJs('(async()=>{const rows=[];for(let i=0;i<12;i++){const lo=performance.now(),r=await fetch("/clock-sample",{cache:"no-store"});const o=await r.json(),hi=performance.now();rows.push({lo,hi,ns:o.ns});}return rows;})()');
 output('clock_anchors_before',{rows:await anchors()});
 await click('#play');
 try{
  await wait(()=>evalJs('fixtureReadout().status==="Play"'),'decoded frame',14000);
  output('decoded_video',{value:await evalJs('({width:video.videoWidth,height:video.videoHeight,visibility:document.visibilityState})')});
  const image = await I('Page.captureScreenshot',{format:'png'});
  fs.writeFileSync((process.env.MCH_FIXTURE_BROWSER_PROFILE||'/browser-state/profile')+'/decoded-frame.png',Buffer.from(image.data,'base64'));
  if(mode==='look'||courseMode||mode==='safety'){
   const a=await evalJs('([innerWidth/2,innerHeight/2])');if(virtual){const pt=await evalJs('([Math.round(screenX+(outerWidth-innerWidth)/2+innerWidth/2),Math.round(screenY+outerHeight-innerHeight+innerHeight/2)])');await xdo(['mousemove','--sync',...pt.map(String)]);await nap(95);await xdo(['click','1']);}else for(const type of ['mousePressed','mouseReleased'])await I('Input.dispatchMouseEvent',{type,x:a[0],y:a[1],button:'left',clickCount:1});await wait(()=>evalJs('document.pointerLockElement===document.querySelector("video")'),'pointer lock',4000);
   await nap(350);
   if(mode==='safety'){
    if(!virtual)throw Error('safety proof uses only the virtual seat');
    await xdo(['keydown','w']);
    try{
     await wait(()=>evalJs('fixtureReadout().rows.some(x=>x.event==="key"&&x.code==="KeyW"&&x.on)'),'held W',2000);
     await wait(()=>evalJs('fetch("/state").then(x=>x.json()).then(x=>x.armed)'),'armed controls',2200);
     output('held_fixture_key',{code:'KeyW',testCase,atNs:process.hrtime.bigint().toString()});
     if(testCase==='escape')await xdo(['key','Escape']);
     else if(testCase==='pointer-unlock')await evalJs('(document.exitPointerLock(),true)');
     else if(testCase==='stale-frame')await evalJs('(document.getElementById("video").pause(),true)');
     else if(testCase==='node-stall')await nap(1000);
     output('safety_triggered',{testCase,atNs:process.hrtime.bigint().toString()});
     await wait(()=>evalJs('fixtureReadout().status==="Widgets"'),'safety auto-shed',4500);
    }finally{await xdo(['keyup','w']);}
   }else if(courseMode){
    const plan=JSON.parse(fs.readFileSync(process.env.MCH_FIXTURE_COURSE,'utf8'));if(plan.name!=='private-course-v1'||plan.duration_ms!==300000)throw Error('unexpected timeline');
    const held=new Set();const pressed=new Set();let begins=performance.now()+65,last=0;
    output('course_started',{mode,clock:'node_monotonic',atNs:process.hrtime.bigint().toString(),plannedMs:mode==='course-short'?75000:plan.duration_ms});
    try{for(const action of plan.events){
     const {at_ms:at,kind}=action;if(mode==='course-short'&&at>=75000)break;if(at<last||at<0||at>300000)throw Error('invalid replay timeline');last=at;
     const remaining=begins+at-performance.now();if(remaining>0)await nap(remaining);
     if(kind==='phase'){await evalJs(`fixturePhase(${JSON.stringify(action.name)})`);if(action.name!=='complete'&&!(await evalJs('document.pointerLockElement===document.querySelector("video")')))throw Error('course lost pointer lock');output('course_phase',{name:action.name,at_ms:at,clock_ns:process.hrtime.bigint().toString()});}
     else if(kind==='look')await xdo(['mousemove_relative','--',String(action.x),'0']);
     else if(kind==='key'){if(!/^(w|a|s|d|space|Shift_L|Control_L|[123])$/.test(action.key))throw Error('invalid synthetic key');await xdo([action.on?'keydown':'keyup',action.key]);if(action.on)held.add(action.key);else held.delete(action.key);}
     else if(kind==='button'){if(![1,3].includes(action.button))throw Error('invalid synthetic button');await xdo([action.on?'mousedown':'mouseup',String(action.button)]);if(action.on)pressed.add(action.button);else pressed.delete(action.button);}
     else throw Error('invalid synthetic event');
    }}finally{for(const k of held)await xdo(['keyup',k]);for(const n of pressed)await xdo(['mouseup',String(n)]);}
   }else for(let i=0;i<(process.env.MCH_FIXTURE_LOOK_TRIALS?Number(process.env.MCH_FIXTURE_LOOK_TRIALS):20);i++){
    const sign=i%2?1:-1; await evalJs(`fixtureTrial(${i+1},${sign})`);
    if(virtual)await mover(sign);else await I('Input.dispatchMouseEvent',{type:'mouseMoved',x:a[0]+sign*18,y:a[1],button:'none'});
    await nap(350+i%63);
   }
   if(mode!=='safety'){
    const after = await I('Page.captureScreenshot',{format:'png'});
    fs.writeFileSync((process.env.MCH_FIXTURE_BROWSER_PROFILE||'/browser-state/profile')+'/decoded-after-look.png',Buffer.from(after.data,'base64'));
    await I('Input.dispatchKeyEvent',{type:'keyDown',key:'Escape',code:'Escape',windowsVirtualKeyCode:27});
    await I('Input.dispatchKeyEvent',{type:'keyUp',key:'Escape',code:'Escape',windowsVirtualKeyCode:27});
   }
  }else{await nap(2500);await click('#widgets');}
  const result=await wait(async()=>{const x=await evalJs('fetch("/state").then(x=>x.json())');return x?.mode==='widgets'&&!x.worker&&!x.peer&&x;},'returned widgets',4000);
  output('returned_widgets',result);output('clock_anchors_after',{rows:await anchors()});
 }finally{output('browser_trace',await evalJs('fixtureReadout()'));}
})().catch(e=>{output('failed',{message:e.message});process.exitCode=1;}).finally(async()=>{try{await cdp('Browser.close');}catch{};browser.kill();});
