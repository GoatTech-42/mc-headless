import assert from 'node:assert/strict';
import test from 'node:test';
import {createRenderedTelemetry} from '../rendered-runtime-state.mjs';
const world={connected:true,origin:{x:1,y:64,z:3},entries:[{id:1,kind:'other',position:{x:2,y:64,z:3},name:'IgnoreMe'}],aim:{target:'block',breaking:true},hold:{attack:true,use:false},raw:'private fixture field'};
const tagged=(k,o)=>`[10:10:00] [Render thread/INFO]: [STDOUT]: HMC_${k}_V1 ${JSON.stringify(o)}`;
test('ingests only structured launcher output, not a forged chat message',()=>{
 let time=10000; const state=createRenderedTelemetry({now:()=>time});
 assert.equal(state.ingest(`[10:10:00] [Render thread/INFO]: [CHAT]: ${tagged('RADAR',world)}`),false);
 assert.equal(state.ingest(`\x1b[32m${tagged('RADAR',world)}\x1b[m`),true);
 assert.equal(state.ingest(`\x1b[32m[10:10:00] [Render thread/INFO]: [CHAT]: ${tagged('RADAR',world)}\x1b[m`),false);
 assert.deepEqual(state.snapshot().radar.entries,[{id:1,kind:'other',position:{x:2,y:64,z:3}}]);
 assert.equal(state.snapshot().radar.raw,undefined);
 assert.equal(state.snapshot().breakStarts,1);
 assert.equal(state.ingest(tagged('RADAR',world)),true);
 assert.equal(state.snapshot().breakStarts,1);
 time+=7000; assert.equal(state.snapshot().radar,null);
});
test('preserves actual balances only, rejects unsafe input and clears on world loss',()=>{
 let time=10000; const state=createRenderedTelemetry({now:()=>time});
 state.ingest(tagged('RADAR',world));
 assert.equal(state.ingest(tagged('DONUT_BALANCE',{connected:true,amount:'not an amount'})),false);
 assert.equal(state.ingest(tagged('DONUT_BALANCE',{connected:true,amount:'$52.9M'})),true);
 assert.deepEqual(state.snapshot().donutBalance.history,[{amount:'$52.9M',time}]);
 state.ingest(tagged('RADAR',{connected:false}));
 assert.equal(state.snapshot().donutBalance,null);
});

test('independently sampled real target and selected tool expire safely',()=>{
  let time=10000; const state=createRenderedTelemetry({now:()=>time});
  const slots=Array(46).fill(null); slots[39]={id:'minecraft:netherite_axe'};
  state.ingest(tagged('RADAR',{...world,inventory:{selected:3,open:false,slots}}));
  assert.equal(state.snapshot().selectedItem,'minecraft:netherite_axe');
  assert.equal(state.snapshot().target,null);
  assert.ok(state.ingest(tagged('RENDERED_TARGET',{ready:true,block:'minecraft:chest',pitch:-89})));
  assert.equal(state.snapshot().target?.block,'minecraft:chest');
  time+=2501; assert.equal(state.snapshot().target,null);
});
