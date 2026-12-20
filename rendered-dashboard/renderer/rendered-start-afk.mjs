const MAX_WORLD_MS = 105_000;
const VALID_CHESTS = new Set(['minecraft:chest','minecraft:trapped_chest']);

function canArm(view, session, time) {
  return view?.generation === session && view?.status === 'Running' && view?.inWorld === true &&
    Number.isSafeInteger(view.sampledAt) && time - view.sampledAt >= 0 && time - view.sampledAt <= 6_000 &&
    view.target?.kind === 'block' && VALID_CHESTS.has(view.target?.block) &&
    Number.isFinite(view.target.pitch) && view.target.pitch >= -90 && view.target.pitch <= -65 &&
    view.target.inputBlocker == null && view.selectedItem === 'minecraft:netherite_axe' && !view.hold?.use;
}

export function buildOneClickAfk({ engine, now = Date.now, pause = ms => new Promise(resolve => setTimeout(resolve, ms)) }) {
  let inFlight = false;
  return async function startAfk() {
    if (inFlight) return { state:'already-starting' };
    inFlight = true;
    try {
      const previous = await engine.status();
      if (previous?.legacyRunning) return {state:'another-client-active'};
      let session = previous?.generation;
      if (previous?.status === 'Stopped' || previous?.status === 'Error') {
        const launched=await engine.start();
        if (!launched?.accepted || typeof launched.generation !== 'string') return {state:'start-failed'};
        session=launched.generation;
      }
      if (typeof session !== 'string' || !session) return {state:'session-unverified'};
      const deadline=now()+MAX_WORLD_MS;
      let lastFresh; let count=0;
      while(now()<=deadline) {
        const value=await engine.status();
        if (!value || value.generation!==session || value.legacyRunning || ['Stopped','Stopping','Error'].includes(value.status)) return {state:'session-changed'};
        if (value.disposition || value.inWorld === false && value.hadWorld === true) return {state:'stopped-before-arming'};
        if (value.inWorld && value.hold?.attack && !value.hold?.use) return {state:'already-active'};
        if (canArm(value,session,now())) {
          if (value.sampledAt !== lastFresh) { ++count; lastFresh=value.sampledAt; }
          if (count >= 2) {
            // The supervisor repeats all target/generation checks immediately before the input.
            // No aim, movement, command, Use, or reconnect action is included in the one-click intent.
            return {state:await engine.armAttack({expectedGeneration:session}) ? 'attack-armed' : 'arm-declined'};
          }
        } else { lastFresh=undefined; count=0; }
        await pause(500);
      }
      return {state:'saved-aim-or-world-unconfirmed'};
    } finally { inFlight=false; }
  };
}
