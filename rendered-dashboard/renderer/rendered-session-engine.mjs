import { randomUUID } from 'node:crypto';
import { buildOneClickAfk } from './rendered-start-afk.mjs';
import { createRenderedTelemetry } from './rendered-runtime-state.mjs';
import { nextRenderedAction } from './rendered-supervisor-policy.mjs';

// Actual privilege boundaries are supplied by the host driver; this engine never
// invokes a shell, chooses an account, changes aim, or interprets host paths.
export function createRenderedSessionEngine({ driver, now=Date.now, pause, alert=()=>{}, approvedResume=false, balance, readBalanceFrame }) {
  const telemetry=createRenderedTelemetry({now});
  let proc, generation, state='Stopped', desired='stopped', held=false, hadWorld=false;
  let disposition=null, startedAt=0, restarting, restartCount=0, startingAfk=false, flow='idle';
  let heldHeartbeatWatch;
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
    desired='stopped';
    flow='stopped-before-arming';
    clearTimeout(restarting); restarting=undefined;
    void release().catch(()=>{});
    alert(reason);
  }
  function consumeLine(line, session) {
    if (generation!==session) return;
    if (!telemetry.ingest(line)) return;
    const latest=telemetry.snapshot();
    const current=latest.radar?.connected;
    if(held && current===true)balance?.observe(latest.balanceSample);
    if (current===true) { hadWorld=true; state='Running'; }
    if (hadWorld && current===false && desired==='active') handleDisconnect('disconnected');
  }
  async function start({ rebooting = false } = {}) {
    if (!['Stopped','Error'].includes(state) || proc || await driver.legacyRunning()) return {accepted:false};
    if (!['Stopped','Error'].includes(state) || proc) return {accepted:false};
    if (!rebooting) restartCount=0;
    state='Starting'; desired='active'; hadWorld=false; disposition=null; held=false;
    telemetry.reset(); startedAt=now(); generation=randomUUID();
    const session=generation;
    try {
      const handle=await driver.start({onLine:line=>consumeLine(line,session),onDisconnect:reason=>{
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
  const oneClick=buildOneClickAfk({engine:{status:async()=>({...snapshot(),legacyRunning:await driver.legacyRunning()}),start,armAttack},now,pause});
  return {
    status:snapshot,
    chat(request) {
      if (desired!=='active' || !snapshot().inWorld) return {state:'offline'};
      if (!proc?.chat) return {state:'unavailable'};
      return proc.chat(request);
    },
    async action(op) {
      if(op==='start') return (await start()).accepted;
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
