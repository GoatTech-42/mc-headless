const AGE = 7_000;
const ENTITY_KINDS = new Set(['player', 'hostile', 'animal', 'other']);
const AIM_TARGETS = new Set(['block', 'entity', 'miss', 'unknown']);
const BLOCKERS = new Set(['onboarding', 'screen', 'mouse-unlocked', 'using-item', 'cooldown']);
const username = /^[A-Za-z0-9_]{3,16}$/;
const amount = /^\$(?:[0-9]{1,3}(?:,[0-9]{3})+|[0-9]+)(?:\.[0-9]+)?[KMBT]?$/;
const properties = ['x','y','z'];
const point = p => p && properties.every(key=>Number.isFinite(p[key]) && Math.abs(p[key])<=32_000_000) && {x:p.x,y:p.y,z:p.z};
const tagged = /^(?:\s*>\s*)?\[\d{2}:\d{2}:\d{2}\] \[Render thread\/INFO\]: \[STDOUT\]: HMC_(RADAR|DONUT_BALANCE|RENDERED_TARGET)_V1 ([^\r\n]+)$/;
const bare = /^(?:\s*>)*\s*HMC_(RADAR|DONUT_BALANCE|RENDERED_TARGET)_V1 ([^\r\n]+)$/;

export function createRenderedTelemetry({ now = Date.now } = {}) {
  let current, money, observedTarget, previousBreak, breakStarts = 0;
  return {
    ingest(line) {
      // Only the live rendered child's stdout feeds this input, never server or browser messages.
      if (typeof line !== 'string' || line.length > 30_000) return false;
      // Strip only the launcher terminal's outer SGR wrapper. Leave the
      // payload and logger tag unchanged, so styled chat still cannot match.
      const outer=line.replace(/^(?:\x1b\[[0-9;]*m)+|(?:\x1b\[[0-9;]*m)+$/g,'');
      const record = tagged.exec(outer) || bare.exec(outer);
      if (!record) return false;
      let p;
      try { p=JSON.parse(record[2]); } catch { return false; }
      if (!p || typeof p !== 'object') return false;
      const t = now();
      if (record[1] === 'RENDERED_TARGET') {
        if (p.ready === false) { observedTarget = undefined; return true; }
        if (p.ready !== true || !['minecraft:chest','minecraft:trapped_chest'].includes(p.block) ||
          !Number.isFinite(p.pitch) || p.pitch < -90 || p.pitch > 90) return false;
        observedTarget = {kind:'block',block:p.block,pitch:p.pitch,sampledAt:t};
        return true;
      }
      if (typeof p.connected !== 'boolean') return false;
      if (record[1] === 'DONUT_BALANCE') {
        if (!p.connected) { money = undefined; return true; }
        if (p.amount !== null && (typeof p.amount !== 'string' || p.amount.length>28 || !amount.test(p.amount))) return false;
        if (!money || t - money.sampledAt >= 70_000) money={history:[]};
        if (p.amount && p.amount !== money.history[0]?.amount) money.history=[{amount:p.amount,time:t},...money.history].slice(0,12);
        money.sample=p.amount?{amount:p.amount,time:t}:null;
        money.sampledAt=t;
        return true;
      }
      if (!p.connected) { current = { connected:false, sampledAt:t, entries:[] }; previousBreak=false; return true; }
      const origin=point(p.origin);
      if (!origin || !Array.isArray(p.entries) || p.entries.length>64) return false;
      const entries=[];
      for (const e of p.entries) {
        const position=point(e?.position);
        if (!Number.isSafeInteger(e?.id) || !ENTITY_KINDS.has(e.kind) || !position) continue;
        const name=e.kind==='player' && typeof e.name==='string' && username.test(e.name) ? e.name : undefined;
        entries.push({id:e.id,kind:e.kind,position,...(name ? {name} : {})});
      }
      const aim = p.aim && AIM_TARGETS.has(p.aim.target) && typeof p.aim.breaking==='boolean'
        ? {target:p.aim.target,breaking:p.aim.breaking,inputBlocker:BLOCKERS.has(p.aim.inputBlocker)?p.aim.inputBlocker:null}:null;
      if (aim?.breaking && !previousBreak) ++breakStarts;
      previousBreak=Boolean(aim?.breaking);
      const hold = p.hold && typeof p.hold.attack==='boolean' && typeof p.hold.use==='boolean'
        ? {attack:p.hold.attack,use:p.hold.use}:null;
      const inv=p.inventory, selected=inv?.selected;
      const candidate=Number.isInteger(selected) && selected>=0 && selected<=8 && Array.isArray(inv?.slots) && inv.slots.length===46 && !inv.open
        ? inv.slots[36+selected]?.id : null;
      const selectedItem=typeof candidate==='string' && /^[a-z0-9_.-]+:[a-z0-9_./-]+$/.test(candidate) && candidate.length<=128 ? candidate : null;
      current={connected:true,sampledAt:t,origin,entries,aim,hold,selectedItem};
      return true;
    },
    snapshot() {
      const t=now(); const radar = current && t-current.sampledAt<AGE ? current : null;
      const donutBalance = radar?.connected && money && t-money.sampledAt<70_000 ? {history:money.history.map(e=>({...e}))} : null;
      const target=radar?.connected && radar.aim?.target==='block' && !radar.aim.inputBlocker && observedTarget && t-observedTarget.sampledAt<=2500
        ? {...observedTarget,inputBlocker:null} : null;
      return {radar,donutBalance,balanceFeed:Boolean(radar?.connected&&money&&t-money.sampledAt<70_000),balanceSample:radar?.connected && money?.sample?{...money.sample}:null,breakStarts,target,selectedItem:radar?.selectedItem??null};
    },
    reset() { current=undefined;money=undefined;observedTarget=undefined;previousBreak=false;breakStarts=0; },
  };
}
