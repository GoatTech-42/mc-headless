import assert from 'node:assert/strict';
import test from 'node:test';
import { createRenderedSessionEngine } from '../rendered-session-engine.mjs';
const line = (kind, record) => `[10:10:00] [Render thread/INFO]: [STDOUT]: HMC_${kind}_V1 ${JSON.stringify(record)}`;
function fixture() {
  const calls=[], alerts=[]; let io, exited, legacy=false;
  const driver={legacyRunning:async()=>legacy,start:async bridge=>{
    calls.push('start'); io=bridge;
    const exit=new Promise(resolve=>{exited=resolve;});
    return {exit,armAttack:async()=>{calls.push('keydown');return true;},releaseAttack:async()=>{calls.push('keyup')},stop:async()=>{calls.push('stop');exited({disposition:'operator-stop'});}};
  }};
  const engine=createRenderedSessionEngine({driver,alert:r=>alerts.push(r)});
  const heartbeat=(type='minecraft:chest')=>{
    const slots=Array(46).fill(null); slots[37]={id:'minecraft:netherite_axe'};
    io.onLine(line('RADAR',{connected:true,origin:{x:0,y:64,z:0},entries:[],inventory:{selected:1,slots,open:false},aim:{target:'block',breaking:false},hold:{attack:false,use:false}}));
    io.onLine(line('RENDERED_TARGET',{ready:true,block:type,pitch:-89}));
  };
  return {engine,alerts,calls,heartbeat,kick:()=>io.onDisconnect('kicked'),exit:outcome=>exited(outcome),legacy:value=>legacy=value};
}
test('rendered start and stop supervise the selected renderer and release the hold',async()=>{
 const {engine,calls,heartbeat}=fixture();
 assert.equal(await engine.action('start'),true);assert.equal(engine.status().status,'Starting');
 heartbeat();assert.equal(engine.status().inWorld,true);
 assert.equal(await engine.action('afk-start'),true);assert.equal(engine.status().afk.active,true);
 assert.equal(await engine.action('stop'),true);assert.equal(engine.status().status,'Stopped');
 assert.deepEqual(calls,['start','keydown','keyup','stop']);
});
test('do not start concurrently or auto-relog after a confirmed server kick',async()=>{
 const f=fixture();f.legacy(true);
 assert.equal(await f.engine.action('start'),false);assert.deepEqual(f.calls,[]);f.legacy(false);
 assert.equal(await f.engine.action('start'),true);f.heartbeat();await f.engine.action('afk-start');
 f.kick();f.exit({disposition:'known-local-crash'});
 await new Promise(resolve=>setImmediate(resolve));
 assert.deepEqual(f.calls,['start','keydown','keyup']);assert.deepEqual(f.alerts,['kicked']);
 assert.equal(f.engine.status().afk.active,false);
});
test('declines an unverified or different target without pressing the binding',async()=>{
 const f=fixture();await f.engine.action('start');f.heartbeat('minecraft:stone');
 assert.equal(await f.engine.action('afk-start'),false);assert.deepEqual(f.calls,['start']);await f.engine.action('stop');
});
