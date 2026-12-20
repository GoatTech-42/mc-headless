import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { createDashboard } from '../server.mjs';

test('ordinary dashboard buttons route to the rendered client while preventing simultaneous legacy use', async t=>{
  const reservation=createServer().listen(0,'127.0.0.1');await once(reservation,'listening'); const {port}=reservation.address(); await new Promise(r=>reservation.close(r));
  const data=await mkdtemp(join(tmpdir(),'rendered-control-gate-'));const now=Date.now();
  const clients=[{id:'legacy',name:'Legacy',status:'Stopped'}]; const events=[]; let status='Stopped';
  const origin=new URL('https://fixture.example'), user='fixture-user', proof='synthetic-only-route-proof';
  const app=await createDashboard({config:{bind:'127.0.0.1',port},dataDir:data,
    accounts:{state:{status:'Ready'},clients,startup(){},close(){},client(){events.push('legacy');return {ok:true};}},
    rendered:{status:async()=>({status,sampledAt:now,inWorld:status==='Running'}),action(op){events.push(op);status=op==='stop'?'Stopped':'Running';return {ok:true};},telemetry:async()=>({radar:null,donutBalance:null})},
    now:()=>now,cosmos:{origin,user,proof:Buffer.from(proof)}});
  await app.start();t.after(async()=>{await app.close();await rm(data,{force:true,recursive:true});});
  const base=`http://127.0.0.1:${port}`,gate={'x-cosmos-user':user,'x-mch-cosmos-proof':proof};
  let res=await fetch(base+'/api/state',{headers:gate});const cookie=res.headers.get('set-cookie').split(';')[0];
  const headers={...gate,cookie,origin:origin.origin,'content-type':'application/json'};
  const rq=(path,payload)=>fetch(base+path,{method:'POST',headers,body:JSON.stringify(payload)});
  const display=await res.json();assert.equal(display.clients[0].engine,'rendered');assert.equal(display.clients[1].id,'legacy');
  clients[0].status='Running';
  assert.equal((await rq('/api/client-input',{id:'rendered-primary',action:'rendered-start-afk'})).status,409);
  clients[0].status='Stopped';
  assert.equal((await rq('/api/client-input',{id:'rendered-primary',action:'rendered-start-afk'})).status,200);
  assert.equal((await rq('/api/client',{id:'legacy',action:'start'})).status,409);
  assert.equal((await rq('/api/client-input',{id:'rendered-primary',action:'rendered-afk-start',command:'arbitrary'})).status,400);
  assert.equal((await rq('/api/client',{id:'rendered-primary',action:'stop'})).status,200);
  assert.equal((await rq('/api/client',{id:'legacy',action:'start'})).status,200);
  assert.deepEqual(events,['start-afk','stop','legacy']);
});
