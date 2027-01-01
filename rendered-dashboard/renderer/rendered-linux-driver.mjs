import { talkToChat } from './rendered-chat.mjs';
import { randomBytes } from 'node:crypto';
import { execFile, spawn } from 'node:child_process';
import { access, chmod, lstat, mkdtemp, readdir, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { dirname, isAbsolute, join, normalize } from 'node:path';
import { promisify } from 'node:util';
import { setTimeout as wait } from 'node:timers/promises';
import { tryAcquireGameSession } from './rendered-session-lock.mjs';
import { verifyRenderedModPack } from './rendered-mod-verifier.mjs';
import { validateProxy } from './rendered-proxy.mjs';

const run = promisify(execFile);
const absolute = p => typeof p==='string' && isAbsolute(p) && normalize(p)===p && !p.includes('\0');
const PROFILE = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,63}$/;
const TARGET = /^[A-Za-z0-9][A-Za-z0-9.-]{0,251}:[0-9]{1,5}$/;
const safePid = p => Number.isInteger(p) && p>1;
export function validateRenderedConfig(c) {
  for(const key of ['stateDir','runtimeDir','sessionLock','launcher','java','profileDir','gameLog','logConfig','cameraWorker','cameraDir']) {
    if(!absolute(c[key])) throw new Error('Invalid rendered service path.');
  }
  if(c.proxy!==undefined && !validateProxy(c.proxy))throw new Error('Invalid rendered proxy settings.');
  if(c.proxy && (!absolute(c.proxyShim) || /\s/.test(c.proxyShim)))throw new Error('Configure the rendered proxy shim.');
  if((c.modLock||c.modDir) && (!absolute(c.modLock)||!absolute(c.modDir)))throw new Error('Configure the complete rendered mod lock and directory.');
  if(c.modLock && c.modDir!==join(c.stateDir,'home','mc','fabric-1.21.11-0.20.1','mods'))throw new Error('The mod lock must cover the pinned renderer profile directory.');
  if(!PROFILE.test(c.profile??'') || !TARGET.test(c.server??'') || Number(c.server.split(':').at(-1))<1 || Number(c.server.split(':').at(-1))>65535)
    throw new Error('Approve one rendered profile and server.');
  if(/\s/.test(c.logConfig) || /\s/.test(c.gameLog))throw new Error('Use safe log configuration paths.');
  if(!Number.isInteger(c.display) || c.display<100 || c.display>4096) throw new Error('Use a dedicated rendered display.');
  if(c.externalDisplay!==undefined && typeof c.externalDisplay!=='boolean') throw new Error('Rendered external display flag must be boolean.');
  if(c.externalDisplay && (!absolute(c.displayAuth) || /\s/.test(c.displayAuth))) throw new Error('Configure the rendered display auth file.');
  return {...c};
}

function childGroup(exe, args, opts={}) {
  const child=spawn(exe,args,{detached:true,stdio:['ignore','pipe','pipe'],...opts});
  let done=false;
  const exit=new Promise(resolve=>{
    child.once('error',()=>{done=true;resolve({code:null,signal:null});});
    child.once('close',(code,signal)=>{done=true;resolve({code,signal});});
  });
  const kill = signal=>{
    if(done || !safePid(child.pid))return;
    try{process.kill(-child.pid,signal);}catch(e){if(e.code!=='ESRCH')throw e;}
  };
  return {child,exit,kill};
}

// A launcher can exit while a descendant survives. Never release the
// account lease until every member of the dedicated session is gone.
async function hasLiveSessionMembers(sessions) {
  if (!sessions.size) return false;
  const ids=(await readdir('/proc')).filter(n=>/^\d+$/.test(n));
  for(const pid of ids) {
    try {
      const stat=await readFile(`/proc/${pid}/stat`,'utf8');
      const [state,,pgid,sid]=stat.slice(stat.lastIndexOf(')')+2).split(' ');
      if (state!=='Z' && state!=='X' && (sessions.has(Number(sid))||sessions.has(Number(pgid)))) return true;
    } catch(e) {if(e.code!=='ENOENT'&&e.code!=='ESRCH')throw e;}
  }
  return false;
}

function observeLines(stream, onLine) {
  let partial=''; stream?.setEncoding('utf8');
  stream?.on('data',text=>{
    const chunks=(partial+text).split('\n'); partial=chunks.pop();
    if(partial.length>32_000)partial='';
    for(const line of chunks)if(line.length<=32_000)onLine(line.replace(/\r$/, ''));
  });
}

export function createRenderedLinuxDriver(settings, { legacyRunning }) {
  const c=validateRenderedConfig(settings);
  return {
    legacyRunning,
    async start({onLine,server}) {
      if(await legacyRunning())throw new Error('The legacy client is active.');
      const lease=await tryAcquireGameSession(c.sessionLock,'rendered');
      if(!lease)throw new Error('The account session is locked.');
      let work,x11,game,camera,cleaning;
      const display=`:${c.display}`;
      const closeEverything=()=>cleaning??=Promise.resolve().then(async()=>{
        if(game)game.kill('SIGTERM');
        if(camera)camera.kill('SIGTERM');
        if(x11)x11.kill('SIGTERM');
        await Promise.race([Promise.all([game?.exit,camera?.exit,x11?.exit]),wait(1800)]);
        const children=[game,camera,x11].filter(Boolean);
        for(const child of children)child.kill('SIGKILL');
        const sessions=new Set(children.map(v=>v.child.pid).filter(safePid));
        for(let i=0;i<16;i++){
          if(!await hasLiveSessionMembers(sessions)){
            if(work)await rm(work,{recursive:true,force:true});
            await lease.release();
            return;
          }
          await wait(100);
        }
        throw new Error('A rendered process is still present. The account lock stays closed.');
      });
      try {
        if(await legacyRunning())throw new Error('The legacy client started.');
        const profileFile=join(c.profileDir,`${c.profile}.json`);
        const profileStat=await lstat(profileFile);
        if(!profileStat.isFile() || profileStat.size>65536 || await realpath(profileFile)!==profileFile)throw new Error('Rendered profile must be a pinned regular file.');
        const profile=JSON.parse(await readFile(profileFile,'utf8')), gameProfile=profile?.target?.data?.current;
        if(profile.javaVersion!==21 || profile.path?.source!=='minecraft' || profile.path?.path!=='fabric-1.21.11-0.20.1' ||
           gameProfile?.platform!=='fabric' || gameProfile?.version!=='1.21.11' || gameProfile?.build!=='0.20.1')throw new Error('Rendered profile does not match the approved Minecraft, Fabric and Java versions.');
        // The profile launch must use the tested capped Log4j configuration;
        // keep private log directories and package caps in the unit, not this file.
        await access(c.logConfig);
        if(c.proxy)await access(c.proxyShim);
        if(c.modLock)await verifyRenderedModPack(c.modLock,c.modDir);
        work=await mkdtemp(join(c.runtimeDir,'render-session-'));await chmod(work,0o700);
        const chatPath=join(work,'chat.sock');
        if(c.chatEnabled===true && Buffer.byteLength(chatPath)>=104)throw new Error('Private chat socket path is too long.');
        const auth=join(work,'Xauthority');
        if(c.externalDisplay){await access(c.displayAuth);}else await writeFile(auth,'',{mode:0o600,flag:'wx'});
        const env={DISPLAY:display,XAUTHORITY:c.externalDisplay?c.displayAuth:auth,LANG:'C.UTF-8'};
        if(!c.externalDisplay){
          const cookie=randomBytes(16).toString('hex');
          await run('/usr/bin/xauth',['-f',auth,'add',display,'.',cookie],{env,timeout:2000});
          x11=childGroup('/usr/bin/Xvfb',[display,'-screen','0','768x432x24','-nolisten','tcp','-auth',auth],{env});
          x11.child.stdout.resume();x11.child.stderr.resume();
        }
        let ready=false;
        for(let i=0;i<20;i++){
          try{await run('/usr/bin/xdpyinfo',[],{env,timeout:300,maxBuffer:128*1024});ready=true;break;}
          catch{await wait(150);}
        }
        if(!ready)throw new Error(c.externalDisplay?'External rendered display did not start.':'Private rendered display did not start.');
        const home=join(c.stateDir,'home'); const data=join(home,'data'); const gameDir=join(home,'mc');
        const argv=[`-Duser.home=${home}`,`-Dhmc.files.location=${data}`,`-Dhmc.files.mc=${gameDir}`,
          '-Dhmc.files.mc-detect=false','-Dhmc.jline.enabled=false','-Dhmc.log.file=false','-Dhmc.java.download=false','-Dhmc.updater.enabled=false',
          `-Dhmc.java.versions=${dirname(dirname(c.java))}`,'-Dhmc.account.refresh.interval=72000','launch','--target','profile',`--server=${server??c.server}`,c.profile];
        game=childGroup(c.launcher,argv,{cwd:c.stateDir,env:{...env,...(c.chatEnabled===true?{MCH_PRIVATE_CHAT_SOCKET:chatPath}:{}),HOME:home,USERPROFILE:home,
          APPDATA:join(home,'config'),LOCALAPPDATA:data,XDG_CONFIG_HOME:join(home,'config'),XDG_DATA_HOME:data,
          XDG_STATE_HOME:join(home,'state'),XDG_CACHE_HOME:join(home,'cache'),TEMP:join(home,'temp'),TMP:join(home,'temp'),TMPDIR:join(home,'temp'),
          JAVA_HOME:dirname(dirname(c.java)),PATH:dirname(c.java),...c.externalDisplay?{}:{LIBGL_ALWAYS_SOFTWARE:'1',LP_NUM_THREADS:'1'},MALLOC_ARENA_MAX:'1',MALLOC_TRIM_THRESHOLD_:'131072',MALLOC_MMAP_THRESHOLD_:'131072',
          ...(c.proxy?{LD_PRELOAD:c.proxyShim,MCH_PROXY_MODE:c.proxy.mode,MCH_PROXY_HOST:c.proxy.host,MCH_PROXY_PORT:String(c.proxy.port),
            MCH_PROXY_USER:c.proxy.username??'',MCH_PROXY_PASS:c.proxy.password??''}:{}),
          // Low-heap AFK profile: Serial GC avoids G1 region and worker overhead on a small heap.
          _JAVA_OPTIONS:`-Xms64M -Xmx${c.heapMaxMiB??352}M -Xmn24M -Xss512k -XX:+UseSerialGC -XX:MaxMetaspaceSize=144M -XX:ReservedCodeCacheSize=32M -XX:MaxDirectMemorySize=64M -XX:ActiveProcessorCount=1 -XX:CICompilerCount=1 -XX:TieredStopAtLevel=1 ${c.drawEvery?`-Dmch.render.drawEvery=${c.drawEvery} `:''}${c.packetLog?`-Dmch.probe.packets=${c.packetLog} `:''}-Dlog4j.configurationFile=${c.logConfig} -Dlog4j2.configurationFile=${c.logConfig} -Dmch.render.log.dir=${dirname(c.gameLog)}`}});
        observeLines(game.child.stdout,onLine);game.child.stderr.resume();
        camera=childGroup('/usr/bin/python3',[c.cameraWorker,'--display',String(c.display),'--xauthority',c.externalDisplay?c.displayAuth:auth,'--log',c.gameLog,'--output',c.cameraDir],{env});
        camera.child.stdout.resume();camera.child.stderr.resume();
        const focusGame=async ()=>{
            const {stdout}=await run('/usr/bin/xdotool',['search','--onlyvisible','--name','^Minecraft'],{env,timeout:300,maxBuffer:512});
            const ids=stdout.trim().split('\n');if(ids.length!==1 || !/^\d+$/.test(ids[0]))return false;
            await run('/usr/bin/xdotool',['windowmove',ids[0],'0','0'],{env,timeout:300,maxBuffer:512});
            await run('/usr/bin/xdotool',['windowsize',ids[0],'768','432'],{env,timeout:300,maxBuffer:512});
            await run('/usr/bin/xdotool',['windowfocus','--sync',ids[0]],{env,timeout:400,maxBuffer:512});
            const focused=(await run('/usr/bin/xdotool',['getwindowfocus'],{env,timeout:300,maxBuffer:512})).stdout.trim();
            if(focused!==ids[0])return false;
          return true;
        };
        const key=async (down)=>{
          if(down && !await focusGame())return false;
          await run('/usr/bin/xdotool',[down?'keydown':'keyup','k'],{env,timeout:300,maxBuffer:512});
          return true;
        };
        const exit=game.exit.then(async result=>{
          await closeEverything();
          return {disposition:result.signal==='SIGSEGV'?'segmentation-fault':'unknown'};
        });
        const xkeys=args=>run('/usr/bin/xdotool',args,{env,timeout:1500,maxBuffer:512});
        // '/' opens the command line; the engine confirms the screen before typing.
        const openCommand=async()=>{if(!await focusGame())return false;await xkeys(['key','slash']);return true;};
        const typeCommand=async text=>{
          if(!/^[a-z]{1,16}$/.test(text))return false;
          await xkeys(['type','--delay','40',text]);await xkeys(['key','Return']);return true;
        };
        return {openCommand,typeCommand,exit,stop:closeEverything,chat:c.chatEnabled===true?request=>talkToChat(chatPath,request):undefined,armAttack:()=>key(true),releaseAttack:()=>key(false)};
      } catch(error) { await closeEverything().catch(()=>{}); throw error; }
    },
  };
}
