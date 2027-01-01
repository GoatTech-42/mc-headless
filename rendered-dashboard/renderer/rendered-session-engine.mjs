import { randomUUID } from 'node:crypto';
import { buildOneClickAfk } from './rendered-start-afk.mjs';
import { createRenderedTelemetry } from './rendered-runtime-state.mjs';
import { nextRenderedAction } from './rendered-supervisor-policy.mjs';

// Actual privilege boundaries are supplied by the host driver; this engine never
// invokes a shell, chooses an account, changes aim, or interprets host paths.
export function createRenderedSessionEngine({ driver, now=Date.now, pause, joinDelayMs=5000, reAfk={}, alert=()=>{}, approvedResume=false, balance, readBalanceFrame }) {
  const telemetry=createRenderedTelemetry({now});
  let proc, generation, state='Stopped', desired='stopped', held=false, hadWorld=false;
  let disposition=null, startedAt=0, restarting, restartCount=0, startingAfk=false, flow='idle';
  let heldHeartbeatWatch;
  let server; // set only when this launch targets a non-default server
  let joinAfk=false, joinPending=false, joinTimer;
  const sleep=pause??(ms=>new Promise(resolve=>setTimeout(resolve,ms)));
  // Same setting, after join: the server's own "AFK ended" line sends /afk again.
  const {delayMs=10_000,gapMs=120_000,max=6,windowMs=3_600_000,busyMs=30_000,combatMs=60_000,confirmMs=15_000,retryMs=45_000,retries=2}=reAfk;
  let afkTimer, confirmTimer, afkPending=false, afkSends=[], afkTries=0, afkTyping=false, combatUntil=0;
  function clearAfk() {
    clearTimeout(afkTimer); clearTimeout(confirmTimer); afkPending=false; afkTries=0; combatUntil=0;
  }
  function scheduleAfk(session, wait) {
    clearTimeout(afkTimer);
    afkTimer=setTimeout(()=>void resendAfk(session),wait);
    afkTimer.unref?.();
  }
  async function resendAfk(session) {
    if(!afkPending || afkTyping || generation!==session || desired!=='active')return;
    const at=now(), view=snapshot(), radar=telemetry.snapshot().radar;
    afkSends=afkSends.filter(t=>at-t<windowMs);
    const limit=Math.max(afkSends.length ? afkSends.at(-1)+(afkTries ? retryMs : gapMs) : 0, afkSends.length>=max ? afkSends[0]+windowMs : 0);
    if(limit>at) return scheduleAfk(session,limit-at);
    if(combatUntil>at) return scheduleAfk(session,combatUntil-at);
    // Wait while anything else is using the controls.
    if(!view.inWorld || held || radar?.aim?.inputBlocker || radar?.hold?.use || radar?.hold?.attack) return scheduleAfk(session,busyMs);
    afkSends.push(at); ++afkTries; afkTyping=true;
    const sent=await typeAfk(session);
    afkTyping=false;
    // "now AFK", a stop or a new session may have arrived while typing.
    if(!afkPending || generation!==session)return;
    console.log(sent ? `AFK ended: /afk sent (try ${afkTries}).` : `AFK ended: /afk could not be typed (try ${afkTries}).`);
    clearTimeout(confirmTimer);
    confirmTimer=setTimeout(()=>{
      if(!afkPending || generation!==session)return;
      if(afkTries<=retries)return void resendAfk(session);
      afkPending=false; afkTries=0;
      console.warn('AFK ended: gave up, the server never answered "now AFK".');
    },confirmMs);
    confirmTimer.unref?.();
  }
  // Only the game's own system chat, matched as the whole message, so player chat
  // (which carries a name) can never trigger it.
  function watchAfk(line, session) {
    if(!joinAfk || typeof line!=='string' || line.length>2000 || desired!=='active')return;
    const found=/^(?:\s*>)*\s*\[\d{2}:\d{2}:\d{2}\] \[Render thread\/INFO\]: \[System\] \[CHAT\] (.*)$/.exec(line.replace(/\x1b\[[0-9;]*m/g,'').replace(/\u00a7./g,''));
    if(!found)return;
    const text=found[1].trim().replace(/\u2019/g,"'");
    if(text==="You moved, so you're no longer AFK." || text==="You're no longer AFK.") {
      if(afkPending)return;
      afkPending=true; afkTries=0; scheduleAfk(session,delayMs);
    } else if(text.startsWith("You're now AFK.")) {
      console.log('AFK confirmed by the server.');
      clearTimeout(afkTimer); clearTimeout(confirmTimer); afkPending=false; afkTries=0;
    } else if(/^(?:\u2694\ufe0f?\s*)?You're in combat!/.test(text)) combatUntil=now()+combatMs;
    else if(text==="You're no longer in combat.") {
      const was=combatUntil>now(); combatUntil=0;
      if(was && afkPending)scheduleAfk(session,delayMs);
    }
  }
  // Types /afk once per join. Letters are only typed after the chat screen is
  // seen open, so they can never land as movement or hand-swap keys.
  async function sendJoinAfk(session) {
    const sent=await typeAfk(session);
    if(generation===session) { joinPending=false; if(!sent)console.warn('Join /afk was not sent.'); }
  }
  async function typeAfk(session) {
    const live=()=>generation===session && desired==='active' && proc && snapshot().inWorld;
    const blocker=()=>telemetry.snapshot().radar?.aim?.inputBlocker;
    let sent=false;
    try {
      if(!live() || !proc.openCommand || blocker())return;
      if(!await proc.openCommand())return;
      for(let i=0;i<15 && live();i++) {
        if(blocker()==='screen') { sent=Boolean(await proc.typeCommand('afk')); return sent; }
        await sleep(200);
      }
    } catch {}
    return sent;
  }
  function release() {
    const old=proc;
    clearInterval(heldHeartbeatWatch);heldHeartbeatWatch=undefined;
    if (!held) return Promise.resolve();
    held=false;balance?.stop(now());
    return Promise.resolve(old?.releaseAttack?.());
  }
  function snapshot() {
    const t=telemetry.snapshot();
    return {...t,donutBalance:balance?.snapshot()??t.donutBalance,status:state,generation,hadWorld,disposition,sampledAt:t.radar?.sampledAt??now(),
      inWorld:state==='Running' && t.radar?.connected===true,
      cameraReady:state==='Running' && t.radar?.connected===true && !t.radar?.aim?.inputBlocker,
      hold:t.radar?.hold??null,
      afk:{active:held && state==='Running' && t.radar?.connected===true,ready:Boolean(t.target && t.selectedItem==='minecraft:netherite_axe'),flow}};
  }
  function handleDisconnect(reason) {
    disposition=reason;
    clearAfk();
    desired='stopped';
    flow='stopped-before-arming';
    clearTimeout(restarting); restarting=undefined;
    void release().catch(()=>{});
    alert(reason);
  }
  function consumeLine(line, session) {
    if (generation!==session) return;
    watchAfk(line, session);
    if (!telemetry.ingest(line)) return;
    const latest=telemetry.snapshot();
    const current=latest.radar?.connected;
    if(held && current===true)balance?.observe(latest.balanceSample);
    if (current===true) {
      if(!hadWorld && joinPending && desired==='active') {
        joinTimer=setTimeout(()=>void sendJoinAfk(session),joinDelayMs);
        joinTimer.unref?.();
      }
      hadWorld=true; state='Running';
    }
    if (hadWorld && current===false && desired==='active') handleDisconnect('disconnected');
  }
  async function start({ rebooting = false } = {}) {
    if (!['Stopped','Error'].includes(state) || proc || await driver.legacyRunning()) return {accepted:false};
    if (!['Stopped','Error'].includes(state) || proc) return {accepted:false};
    if (!rebooting) restartCount=0;
    state='Starting'; desired='active'; hadWorld=false; disposition=null; held=false;
    telemetry.reset(); startedAt=now(); generation=randomUUID();
    clearTimeout(joinTimer); joinPending=joinAfk; clearAfk();
    const session=generation;
    try {
      const handle=await driver.start({...(server?{server}:{}),onLine:line=>consumeLine(line,session),onDisconnect:reason=>{
        if (session===generation && desired==='active') handleDisconnect(reason);
      }});
      if (generation!==session || desired!=='active') { await handle.stop(); return {accepted:false}; }
      proc=handle;
      void Promise.resolve(handle.exit).then(result=>onExit(session,result)).catch(()=>onExit(session,{disposition:'unknown'}));
      return {accepted:true,generation:session};
    } catch { state='Error'; desired='stopped'; alert('renderer-launch-failed'); return {accepted:false}; }
  }
  async function onExit(session,result) {
    if (generation!==session) return;
    clearAfk();
    proc=undefined; held=false; balance?.stop(now()); clearInterval(heldHeartbeatWatch);heldHeartbeatWatch=undefined; telemetry.reset();
    const outcome=disposition??result?.disposition??'unknown';
    const operatorStopped=desired==='stopped' && !disposition;
    state=operatorStopped ? 'Stopped' : 'Error';
    if (operatorStopped || disposition) return;
    const verdict=nextRenderedAction({desired, disposition:outcome, restartCount, approvedResume,
      serverSignalSeen:Boolean(disposition),legacyRunning:await driver.legacyRunning()});
    if (verdict.action==='retry-local-start') {
      ++restartCount;
      restarting=setTimeout(()=>{restarting=undefined; if(desired==='active' && generation===session) void start({rebooting:true});},verdict.delayMs);
      restarting.unref?.();
    } else {
      desired='stopped';
      if (verdict.alert) alert(verdict.cause);
    }
  }
  async function stop() {
    clearTimeout(joinTimer); joinPending=false; clearAfk();
    desired='stopped'; disposition=null; clearTimeout(restarting); restarting=undefined; flow='idle';
    const handle=proc;
    if (!handle) { generation=undefined; state='Stopped'; telemetry.reset(); return true; }
    state='Stopping';
    try { await release(); } finally { await handle.stop(); }
    proc=undefined; generation=undefined; telemetry.reset(); state='Stopped';
    return true;
  }
  async function armAttack({expectedGeneration}={}) {
    if (held) return true;
    if (joinPending) return false;
    if (server) return false; // the AFK routine is DonutSMP-specific
    const view=snapshot(), handle=proc;
    if (!handle || desired!=='active' || expectedGeneration!==generation || !view.inWorld ||
        !view.target || view.target.pitch > -65 || view.selectedItem!=='minecraft:netherite_axe' || view.hold?.use ||
        await driver.legacyRunning()) return false;
    // Recheck after the async legacy query; unavailable telemetry never arms.
    const final=snapshot();
    if (handle!==proc || expectedGeneration!==generation || desired!=='active' || !final.inWorld ||
        !final.target || final.target.pitch>-65 || final.selectedItem!=='minecraft:netherite_axe' || final.hold?.use) return false;
    const pressed=Boolean(await handle.armAttack());
    if(!pressed)return false;
    if(handle!==proc || expectedGeneration!==generation || desired!=='active' || !snapshot().inWorld) {
      await handle.releaseAttack();return false;
    }
    held=true;balance?.start(now());
    clearInterval(heldHeartbeatWatch);
    let readingFrame=false;
    heldHeartbeatWatch=setInterval(()=>{
      if(held && !snapshot().inWorld){handleDisconnect('world-heartbeat-stale');return;}
      const info=telemetry.snapshot();
      if(!held || !balance || !readBalanceFrame || !info.balanceFeed || info.balanceSample || readingFrame)return;
      readingFrame=true;
      void readBalanceFrame().then(frame=>{
        const live=telemetry.snapshot();
        if(held && expectedGeneration===generation && live.balanceFeed && !live.balanceSample && frame?.balance)
          balance.observe({time:frame.sampledAt,amount:frame.balance});
      }).catch(()=>{}).finally(()=>{readingFrame=false;});
    },1000).unref();
    return true;
  }
  const oneClick=buildOneClickAfk({engine:{status:async()=>({...snapshot(),...(joinPending?{target:undefined}:{}),legacyRunning:await driver.legacyRunning()}),start,armAttack},now,pause});
  return {
    status:snapshot,
    chat(request) {
      if (desired!=='active' || !snapshot().inWorld) return {state:'offline'};
      if (!proc?.chat) return {state:'unavailable'};
      return proc.chat(request);
    },
    async action(op, options={}) {
      // A running or pending session keeps its target; only a fresh launch may change it.
      if(['start','start-afk'].includes(op) && ['Stopped','Error'].includes(state) && !proc) { server=options.server; joinAfk=options.onJoinAfk===true; }
      if(op==='start') return (await start()).accepted;
      if(server && (op==='start-afk' || op==='afk-start')) return false;
      if(op==='stop') return stop();
      if(op==='afk-start') return armAttack({expectedGeneration:generation});
      if(op==='afk-stop') { await release();return true; }
      if(op==='start-afk') {
        if(startingAfk) return false;
        startingAfk=true;flow='waiting-for-world-and-target';
        void oneClick().then(r=>{flow=r.state;}).catch(()=>{flow='afk-start-failed';}).finally(()=>{startingAfk=false;});
        return true;
      }
      return false;
    },
    elapsedSinceLaunch() {return startedAt===0?null:now()-startedAt;},
  };
}
