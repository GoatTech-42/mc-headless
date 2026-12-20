import { randomUUID } from 'node:crypto';
import { lstat, readFile, realpath, rename, unlink, writeFile } from 'node:fs/promises';
import { dirname, isAbsolute, normalize } from 'node:path';

const LIMIT=180;
const MONEY=/^\$((?:[0-9]{1,3}(?:,[0-9]{3})+|[0-9]+)(?:\.[0-9]+)?)([KMBT]?)$/;
const multiplier={K:1e3,M:1e6,B:1e9,T:1e12};
export function numericBalance(text) {
  const m=typeof text==='string'&&text.length<=28&&MONEY.exec(text);
  if(!m)return null;
  const n=Number(m[1].replaceAll(',',''))*(multiplier[m[2]]??1);
  return Number.isFinite(n) && n>=0 && n<=Number.MAX_SAFE_INTEGER ? n:null;
}
function result(run, active) {
  if(!run)return {mode:'afk',active:false,history:[],startedAt:null,endedAt:null,perHour:null};
  const {samples,startedAt,endedAt}=run;
  const first=samples[0], last=samples.at(-1), interval=last&&first?last.time-first.time:0;
  const perHour=interval>=60_000 ? (numericBalance(last.amount)-numericBalance(first.amount))*3_600_000/interval : null;
  return {mode:'afk',active,startedAt,endedAt,perHour,history:samples.slice().reverse()};
}
function loadRun(raw) {
  if(!raw||!Number.isSafeInteger(raw.startedAt)||!Array.isArray(raw.samples)||raw.samples.length>LIMIT)return null;
  let previous=raw.startedAt-1;
  const samples=[];
  for(const x of raw.samples) {
    if(!Number.isSafeInteger(x?.time)||x.time<=previous||numericBalance(x.amount)===null)return null;
    samples.push({time:x.time,amount:x.amount});previous=x.time;
  }
  const endedAt=Number.isSafeInteger(raw.endedAt)&&raw.endedAt>=previous?raw.endedAt:samples.at(-1)?.time??raw.startedAt;
  return {startedAt:raw.startedAt,endedAt,samples};
}
export async function openAfkBalance(file, {onWriteError=()=>{}}={}) {
  let current=null, last=null, saved=Promise.resolve(), warned=false;
  if(file) {
    if(!isAbsolute(file)||normalize(file)!==file)throw new Error('Use a private balance history file.');
    const d=dirname(file), dir=await lstat(d);
    if(!dir.isDirectory()||await realpath(d)!==d||dir.uid!==process.getuid()||(dir.mode&0o077))throw new Error('AFK history directory is not private.');
    try {
      const stat=await lstat(file);
      if(!stat.isFile()||stat.uid!==process.getuid()||(stat.mode&0o077)||stat.size>30000)throw new Error('AFK history is not private.');
      const raw=JSON.parse(await readFile(file,'utf8'));
      const interrupted=loadRun(raw.current);
      last=interrupted?.samples.length?interrupted:loadRun(raw.last);
    } catch(e) { if(e.code!=='ENOENT')throw e; }
  }
  function persist() {
    if(!file)return;
    const text=JSON.stringify({version:1,current,last});
    saved=saved.then(async()=>{
      const temp=`${file}.${randomUUID()}.tmp`;
      try { await writeFile(temp,text,{flag:'wx',mode:0o600});await rename(temp,file);warned=false; }
      finally {await unlink(temp).catch(()=>{});}
    }).catch(()=>{if(!warned){warned=true;onWriteError();}});
  }
  return {
    start(now) {if(!Number.isSafeInteger(now)||current)return;current={startedAt:now,endedAt:null,samples:[]};persist();},
    observe(sample) {
      if(!current||!Number.isSafeInteger(sample?.time)||sample.time<current.startedAt||numericBalance(sample.amount)===null)return false;
      const lastSample=current.samples.at(-1);
      if(lastSample&&(sample.time-lastSample.time<20_000))return false;
      current.samples.push({time:sample.time,amount:sample.amount});
      // Preserve the true first point and the last 179 observed points.
      if(current.samples.length>LIMIT)current.samples.splice(1,1);
      persist();return true;
    },
    stop(now) {
      if(!current)return;
      if(current.samples.length)last={...current,endedAt:Math.max(now,current.samples.at(-1).time)};
      current=null;persist();
    },
    snapshot(){return current?result(current,true):result(last,false);},
    flush(){return saved;},
  };
}
