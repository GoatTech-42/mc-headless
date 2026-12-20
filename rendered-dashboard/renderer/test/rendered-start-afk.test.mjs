import test from 'node:test';
import assert from 'node:assert/strict';
import { buildOneClickAfk } from '../rendered-start-afk.mjs';
const good=(t)=>({status:'Running',inWorld:true,generation:'fixture1',sampledAt:t,selectedItem:'minecraft:netherite_axe',target:{kind:'block',block:'minecraft:chest',pitch:-87,inputBlocker:null}});
test('one intent performs one start and arms only after two fresh expected snapshots',async()=>{
 let t=1000,r=0;const calls=[];
 const run=buildOneClickAfk({now:()=>t,pause:async(ms)=>{t+=ms},engine:{status:async()=>++r===1?{status:'Stopped'}:good(t),start:async()=>{calls.push('start');return {accepted:true,generation:'fixture1'}},armAttack:async x=>{calls.push(x);return true}}});
 assert.deepEqual(await run(),{state:'attack-armed'});assert.deepEqual(calls,['start',{expectedGeneration:'fixture1'}]);
});
test('never swings on incorrect or unknown target, in-use flag, or wrong selected item',async()=>{
 for(const value of [{target:{kind:'block',pitch:-90}},{target:{kind:'block',block:'minecraft:stone',pitch:-90}},{selectedItem:'minecraft:stick'},{hold:{use:true}}]){
  let t=1000;const run=buildOneClickAfk({now:()=>t,pause:async()=>{t+=5000},engine:{status:async()=>({...good(t),...value}),armAttack:async()=>{assert.fail('unsafe target')}}});
  assert.equal((await run()).state,'saved-aim-or-world-unconfirmed');
 }
});
test('no second launch or rejoin after generation or server outcome changes',async()=>{
 let t=1010,n=0; const run=buildOneClickAfk({now:()=>t,pause:async()=>{t+=500},engine:{status:async()=>++n===3?{...good(t),disposition:'kicked'}:good(t),armAttack:async()=>{assert.fail('kicked session')}}});
 assert.equal((await run()).state,'stopped-before-arming');
});
