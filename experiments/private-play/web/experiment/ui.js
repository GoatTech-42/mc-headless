'use strict';
(() => {
 const video=document.querySelector('#video'), status=document.querySelector('#status');
 const plays=document.querySelector('#play'), widgets=document.querySelector('#widgets'), pointer=document.querySelector('#pointer');
 let ws=null,pc=null,actionId=0,active=false,last=-1,lastCode=-1,run=0,latestFrame=0,peerStats=[],coursePhase=null,probeLevel="full",jbTarget=null,diag=false;
 const rows=[], edge=document.createElement("canvas");edge.width=160;edge.height=11;const ep=edge.getContext("2d",{willReadFrequently:true});
 const roi=document.createElement('canvas');roi.width=24;roi.height=18;const pix=roi.getContext('2d',{willReadFrequently:true});
 const stamp=document.createElement('canvas');stamp.width=96;stamp.height=5;const sp=stamp.getContext('2d',{willReadFrequently:true});let marked=0;
 function readStamp(){
  sp.drawImage(video,4,4,96,5,0,0,96,5);const data=sp.getImageData(0,0,96,5).data,b=[];
  for(let i=0;i<24;i++){let v=0;for(let x=1;x<=2;x++)for(let y=2;y<=3;y++){const o=(y*96+i*4+x)*4;v+=data[o]+data[o+1]+data[o+2];}v/=12;if(v>70&&v<180)return null;b.push(v>=180?1:0);}
  if(b[0]!==1||b[1]!==0||b[2]!==1||b[3]!==0)return null;
  let gray=0,check=0;for(let i=0;i<16;i++)gray|=b[i+4]<<i;for(let i=0;i<4;i++)check|=b[i+20]<<i;
  if(((gray^(gray>>4)^(gray>>8)^(gray>>12))&15)!==check)return null;
  let id=gray;for(let x=gray>>1;x;x>>=1)id^=x;return id;
 }

 const at=()=>performance.now();const rec=(event,values)=>{if(rows.length<35000)rows.push({event,browserMs:at(),...values});};
 const post=(p)=>fetch(p,{method:'POST',cache:'no-store'});
 const send=(m)=>{if(ws?.readyState===WebSocket.OPEN&&ws.bufferedAmount<4000)ws.send(JSON.stringify(m));};
 function mean(d){let n=0;for(let i=0;i<d.length;i+=4)n+=d[i]+d[i+1]+d[i+2];return n/(d.length/4*3);}
 function frame(tag,now,m){
  if(!active||tag!==run)return;
  if(video.videoWidth>=640&&m.presentedFrames>last){
   last=m.presentedFrames;latestFrame=at();const probeStart=latestFrame;let rgb;
   if(probeLevel==="full"&&(!coursePhase||last%5===0))try{pix.drawImage(video,380,115,24,18,0,0,24,18);rgb=mean(pix.getImageData(0,0,24,18).data);}catch{}
   let sourceId=null, edgeCenter=null, edgeCount=0;try{if(probeLevel!=="minimal")sourceId=readStamp();if(probeLevel==="full"&&document.pointerLockElement===video&&!coursePhase){ep.drawImage(video,0,124,640,44,0,0,160,11); const d=ep.getImageData(0,0,160,11).data;let sum=0;for(let z=0;z<d.length;z+=4)if((d[z]+d[z+1]+d[z+2])/3>23){edgeCount++;sum+=(z/4)%160;}if(edgeCount>140&&edgeCount<1250)edgeCenter=4*sum/edgeCount;}}catch{} if(sourceId!==null)marked++;
   send({t:'frame',id:last,source:sourceId});rec('video_callback',{wallTime:now,expectedDisplayTime:m.expectedDisplayTime,presentationTime:m.presentationTime,receiveTime:m.receiveTime,captureTime:m.captureTime,rtpTimestamp:m.rtpTimestamp,callbackWorkMs:at()-probeStart,mediaTime:m.mediaTime,presentedFrames:m.presentedFrames,sourceId,markerValid:sourceId!==null,roiMean:rgb,edgeCenter,edgeCount,width:video.videoWidth,height:video.videoHeight,phase:coursePhase});
   if(status.textContent!=='Play')status.textContent='Play';
  }
  video.requestVideoFrameCallback((n,f)=>frame(tag,n,f));
 }
 function waitIce(p){return new Promise((ok,bad)=>{if(p.iceGatheringState==='complete')return ok();const tim=setTimeout(()=>{p.removeEventListener('icegatheringstatechange',change);bad(Error('ICE gathering timed out'));},6500);function change(){if(p.iceGatheringState==='complete'){clearTimeout(tim);p.removeEventListener('icegatheringstatechange',change);ok();}}p.addEventListener('icegatheringstatechange',change);});}
 async function begin(){
  if(active)return;
  const mine=++run;active=true;status.textContent='Starting';rec('play_click');
  try{
   if((await post('/play')).status!==202)throw Error('start denied');
   if(run!==mine)return;
   ws=new WebSocket(`ws://${location.host}/controls`);ws.onclose=()=>{if(active&&run===mine)void end('control_closed');};
   pc=new RTCPeerConnection({iceServers:[]});const pr=pc;const tr=pr.addTransceiver('video',{direction:'recvonly'});if(jbTarget!==null){if(!('jitterBufferTarget' in tr.receiver))throw Error('jitterBufferTarget unsupported');tr.receiver.jitterBufferTarget=jbTarget;rec('jitter_target',{requested:jbTarget,effective:tr.receiver.jitterBufferTarget});}
   pr.ontrack=e=>{if(run!==mine)return;video.srcObject=new MediaStream([e.track]);video.play().catch(()=>{});video.requestVideoFrameCallback((n,m)=>frame(mine,n,m));};
   pr.onconnectionstatechange=()=>{rec('connection_state',{value:pr.connectionState});if(active&&run===mine&&['failed','closed','disconnected'].includes(pr.connectionState))void end('media_connection_loss');};
   await pr.setLocalDescription(await pr.createOffer());await waitIce(pr);
   const sdp=pr.localDescription.sdp;rec('candidate_offer',{count:(sdp.match(/^a=candidate:/gm)||[]).length,hasIpv4Loopback:/\b127\.0\.0\.1\b/.test(sdp)});
   const r=await fetch('/video',{method:'POST',headers:{'Content-Type':'application/sdp'},body:sdp,cache:'no-store'});
   if(r.status!==201)throw Error(`WHEP ${r.status}`);
   const s=await r.text();rec('candidate_answer',{count:(s.match(/^a=candidate:/gm)||[]).length,hasIpv4Loopback:/\b127\.0\.0\.1\b/.test(s)});
   await pr.setRemoteDescription({type:'answer',sdp:s});
  }catch(e){rec('play_error',{message:e.message});await end('play_error');status.textContent=e.message;}
 }
 async function end(why){
  if(!active)return;active=false;run++;send({t:'clear'});ws?.close();ws=null;pc?.close();pc=null;video.srcObject=null;last=-1;lastCode=-1;latestFrame=0;
  if(document.pointerLockElement)document.exitPointerLock();rec('widgets',{why});status.textContent='Widgets';await post('/widgets').catch(()=>{});
 }
 plays.addEventListener('click',begin);widgets.addEventListener('click',()=>end('widgets_button'));
 function lock(){if(active&&latestFrame&&!document.pointerLockElement)video.requestPointerLock();}
 pointer.addEventListener('click',lock); video.addEventListener('click',lock);
 document.addEventListener('pointerlockchange',()=>{rec('pointer_lock',{active:document.pointerLockElement===video});if(!document.pointerLockElement&&active)void end('pointer_unlocked');});
 window.fixtureDiagnostics=(level,target,events)=>{
   if(active||!['full','marker','minimal'].includes(level)||!(target===null||Number.isInteger(target)&&target>=0&&target<=100))return false;
   probeLevel=level;jbTarget=target;diag=!!events;
   if(diag&&PerformanceObserver.supportedEntryTypes.includes('long-animation-frame')){
     const lengths=new PerformanceObserver(es=>{for(const k of es.getEntries())rec('long_animation_frame',{time:k.startTime,duration:k.duration,blockingDuration:k.blockingDuration,renderStart:k.renderStart,firstUIEventTimestamp:k.firstUIEventTimestamp});});lengths.observe({type:'long-animation-frame',buffered:true});
   }
   rec('probe_level',{level,target,events:diag});return true;
 };
 for(const event of ['pointerrawupdate','pointermove'])window.addEventListener(event,e=>{if(diag&&permitted()&&e.isTrusted&&(e.movementX||e.movementY)){const coalesced=e.getCoalescedEvents?.()||[];rec(event,{eventMs:e.timeStamp,x:e.movementX,y:e.movementY,coalesced:coalesced.map(k=>({stamp:k.timeStamp,x:k.movementX,y:k.movementY}))});}},{passive:true});
 const permitted=()=>active&&document.pointerLockElement===video&&at()-latestFrame<225;
 for(const [evt,on] of [['keydown',true],['keyup',false]])window.addEventListener(evt,e=>{
  if(e.key==='Escape'&&on&&active){void end('escape');return;}if(!permitted()||e.repeat||!/^(Key[WASDE]|Space|ShiftLeft|ControlLeft|Digit[1-9])$/.test(e.code))return;
  e.preventDefault();rec('key',{code:e.code,on});send({t:'key',code:e.code,on});
 });
 window.addEventListener('mousemove',e=>{if(!permitted()||!e.isTrusted||!(e.movementX||e.movementY))return;const x=Math.max(-100,Math.min(100,e.movementX|0)),y=Math.max(-100,Math.min(100,e.movementY|0));const action=++actionId;rec('pointer',{x,y,action,eventMs:e.timeStamp});send({t:'look',x,y,action});});
 for(const [evt,on] of [['mousedown',true],['mouseup',false]])window.addEventListener(evt,e=>{if(!permitted()||![0,2].includes(e.button))return;const b=e.button?3:1;e.preventDefault();rec('button',{b,on});send({t:'button',b,on});});
 video.addEventListener('wheel',e=>{if(!permitted()||!e.deltaY)return;e.preventDefault();const dy=Math.sign(e.deltaY);rec('scroll',{dy});send({t:'scroll',dy});},{passive:false});
 video.addEventListener('contextmenu',e=>e.preventDefault());
 window.addEventListener('blur',()=>{if(active)void end('blur');});document.addEventListener('visibilitychange',()=>{if(active&&document.hidden)void end('hidden');});
 setInterval(async()=>{
  if(!pc||!active)return;
  try{const s=await pc.getStats();const values=[];
   for(const q of s.values()){
    if(q.type==='inbound-rtp'&&q.kind==='video')values.push({type:q.type,bytesReceived:q.bytesReceived,framesDecoded:q.framesDecoded,framesDropped:q.framesDropped,packetsLost:q.packetsLost,jitter:q.jitter,jitterBufferDelay:q.jitterBufferDelay,jitterBufferTargetDelay:q.jitterBufferTargetDelay,jitterBufferMinimumDelay:q.jitterBufferMinimumDelay,jitterBufferEmittedCount:q.jitterBufferEmittedCount,totalDecodeTime:q.totalDecodeTime,freezeCount:q.freezeCount,totalFreezesDuration:q.totalFreezesDuration});
    if(q.type==='transport'&&q.selectedCandidatePairId){const pair=s.get(q.selectedCandidatePairId);values.push({type:'selected-pair',local:s.get(pair?.localCandidateId)?.candidateType,remote:s.get(pair?.remoteCandidateId)?.candidateType,roundTripTime:pair?.currentRoundTripTime});}
   }
   rec('rtc_stats',{values,quality:video.getVideoPlaybackQuality()});
  }catch{}
 },1000);
 // Scratch-only automation consumes a raw transcript after a run. It does not simulate input.
 window.fixturePhase=(name)=>{if(typeof name==="string"&&/^[a-z-]{3,49}$/.test(name)){coursePhase=name;rec("course_phase",{name});}};
 window.fixtureTrial=(id,direction)=>{if(Number.isInteger(id)&&Math.abs(direction)===1)rec("fixture_trial",{id,direction});};
 window.fixtureReadout=()=>({active,status:status.textContent,rows:rows.slice(),visibility:document.visibilityState,sourceRenderStamp:marked>0});
})();
