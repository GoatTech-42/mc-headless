import { lstat, chmod, readFile, realpath, unlink } from 'node:fs/promises';
import { dirname, isAbsolute, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';
import { once } from 'node:events';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { createRenderedControlServer } from './rendered-control-protocol.mjs';
import { createRenderedSessionEngine } from './rendered-session-engine.mjs';
import { createRenderedLinuxDriver } from './rendered-linux-driver.mjs';
import { openAfkBalance } from './rendered-afk-balance.mjs';
import { readOwnerCamera } from './rendered-camera.mjs';

const location=process.argv[2];
if(!isAbsolute(location??'') || normalize(location)!==location)throw new Error('Use an operator-owned renderer settings file.');
const settingStat=await lstat(location);
if(!settingStat.isFile() || settingStat.isSymbolicLink() || settingStat.size>32768 || await realpath(location)!==location || (settingStat.mode&0o022))throw new Error('Renderer settings are not a secure regular file.');
const config=JSON.parse(await readFile(location,'utf8'));
// Optional per-client trim settings (the broker rewrites the settings file above, so they live beside the client state).
try{
  const t=JSON.parse(await readFile(`${config.stateDir}/trim.json`,'utf8'));
  if(t.heapMaxMiB!==undefined){ if(!Number.isInteger(t.heapMaxMiB)||t.heapMaxMiB<256||t.heapMaxMiB>512)throw new Error('Trim heap must be 256 to 512 MiB.'); config.heapMaxMiB=t.heapMaxMiB; }
  if(t.drawEvery!==undefined){ if(!Number.isInteger(t.drawEvery)||t.drawEvery<2||t.drawEvery>40)throw new Error('Trim draw interval must be 2 to 40.'); config.drawEvery=t.drawEvery; }
  for(const k of ['packetLog','modLock'])if(t[k]!==undefined){ if(typeof t[k]!=='string'||!isAbsolute(t[k])||/\s/.test(t[k]))throw new Error('Unsafe trim path.'); config[k]=t[k]; }
}catch(error){ if(error.code!=='ENOENT')throw error; }
if(!config.modLock||!config.modDir)throw new Error('The persistent renderer requires the pinned mod pack.');
if(config.migrationBlockerUnit && (!/^[A-Za-z0-9][A-Za-z0-9_.@-]{0,95}\.service$/.test(config.migrationBlockerUnit) || !/^[a-f0-9]{32}$/.test(config.migrationBlockerInvocation??'')))throw new Error('Invalid migration blocker unit/invocation.');
if(!isAbsolute(config.socket??'') || normalize(config.socket)!==config.socket || config.socket.length>=104 || !config.socket.endsWith('.sock')) throw new Error('Configure a private local socket.');
const directory=dirname(config.socket), parent=await lstat(directory);
if(!parent.isDirectory() || parent.isSymbolicLink() || (parent.mode&0o077) || parent.uid!==process.getuid() || await realpath(directory)!==directory)throw new Error('Rendered control socket parent is not private.');
// Do not unlink a pre-existing socket. A stale endpoint needs operator reconciliation.
try { await lstat(config.socket); throw new Error('The renderer socket already exists.'); }
catch(error) { if(error.code!=='ENOENT')throw error; }
process.umask(0o077);
const run=promisify(execFile);
const migrationGuard=fileURLToPath(new URL('./rendered-temporary-guard.py',import.meta.url));
async function temporary(action='state') {
  if(!config.migrationBlockerUnit)return 'clear';
  try{
    const {stdout}=await run('/usr/bin/python3',[migrationGuard,action,config.migrationBlockerUnit,config.migrationBlockerInvocation],{timeout:action==='stop'?8000:1800,maxBuffer:256});
    const result=stdout.trim();
    return ['clear','active','blocked'].includes(result)?result:'blocked';
  }catch{return 'blocked';}
}
async function legacyRunning() {
  if(await temporary()!=='clear')return true;
  try {
    const s=JSON.parse(await readFile(`${config.sessionLock}/owner.json`,'utf8'));
    return s?.owner!=='rendered';
  } catch(error) { return error.code!=='ENOENT'; }
}
const driver=createRenderedLinuxDriver(config,{legacyRunning});
const balance=config.balanceHistoryFile?await openAfkBalance(config.balanceHistoryFile,{onWriteError:()=>console.warn('AFK balance history could not be saved.')}):null;
const engine=createRenderedSessionEngine({driver,balance,readBalanceFrame:()=>readOwnerCamera(config.cameraDir),approvedResume:config.restartVerifiedLocalCrash===true,alert:reason=>console.warn(`Rendered session stopped: ${reason}`)});
const gated={
  chat:request=>engine.chat(request),
  async status(){
    const view=engine.status();
    if(view.status!=='Stopped')return view;
    const earlier=await temporary();
    if(earlier==='active')return {...view,status:'Running',sampledAt:Date.now(),inWorld:false,afk:{active:false,ready:false,flow:'temporary-renderer-active'}};
    if(earlier!=='clear')return {status:'Error',sampledAt:Date.now(),inWorld:false,afk:{active:false,ready:false,flow:'migration-unverified'}};
    return view;
  },
  async action(op,options){
    if(op==='stop' && engine.status().status==='Stopped' && config.migrationBlockerUnit){
      const earlier=await temporary();
      if(earlier==='active')return (await temporary('stop'))==='clear';
      if(earlier!=='clear')return false;
    }
    return engine.action(op,options);
  }
};
const bridge=createRenderedControlServer(gated).listen(config.socket);
await once(bridge,'listening');
await chmod(config.socket,0o600);
async function shutdown() {
  try { await engine.action('stop'); } catch {}
  await balance?.flush();
  await new Promise(resolve=>bridge.close(resolve));
  await unlink(config.socket).catch(()=>{});
}
for(const sig of ['SIGTERM','SIGINT'])process.once(sig,()=>void shutdown());
