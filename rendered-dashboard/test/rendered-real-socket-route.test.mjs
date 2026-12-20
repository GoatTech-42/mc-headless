import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { createServer } from 'node:net';
import { join } from 'node:path';
import test from 'node:test';
import { createDashboard } from '../server.mjs';
import { createRenderedControlServer } from '../rendered-control-protocol.mjs';

test('owner dashboard controls the real Unix transport and retains the last AFK result', async()=>{
  const data=await mkdtemp('/tmp/mch-dash-broker-');
  const reservation=createServer().listen(0,'127.0.0.1');await once(reservation,'listening');const {port}=reservation.address();await new Promise(r=>reservation.close(r));
  const sock=join(data,'bridge.sock'), trace=[];
  let running=true;
  const ledger={mode:'afk',active:true,startedAt:1720000000000,history:[{amount:'$23.4M',time:1720000060000}],perHour:1234000};
  const bridge=createRenderedControlServer({status:async()=>({status:running?'Running':'Stopped',sampledAt:Date.now(),inWorld:false,donutBalance:{...ledger,active:running}}),action:op=>{trace.push(op);running=op!=='stop';return true;}}).listen(sock);
  await once(bridge,'listening');
  const origin=new URL('https://fixture.example'), user='fixture-user', proof='synthetic-only-route-proof';
  const dashboard=await createDashboard({config:{bind:'127.0.0.1',port,renderedControlSocket:sock,renderedSessionLock:join(data,'lock')},dataDir:data,
    accounts:{state:{status:'Ready'},clients:[],startup(){},close(){}},cosmos:{origin,user,proof:Buffer.from(proof)}});
  await dashboard.start();
  try{
    const base=`http://127.0.0.1:${port}`,gate={'x-cosmos-user':user,'x-mch-cosmos-proof':proof};
    const req=await fetch(base+'/api/state',{headers:gate});assert.equal(req.status,200);
    assert.equal((await req.json()).clients[0].status,'Running');
    const cookie=req.headers.get('set-cookie').split(';')[0];const headers={...gate,cookie,origin:origin.origin,'content-type':'application/json'};
    const mutate=(url,payload)=>fetch(base+url,{headers,method:'POST',body:JSON.stringify(payload)});
    assert.equal((await mutate('/api/client',{id:'rendered-primary',action:'stop'})).status,200);
    const output=await (await fetch(base+'/api/client-telemetry?client=rendered-primary',{headers})).json();
    assert.equal(output.donutBalance.active,false);assert.equal(output.donutBalance.history[0].amount,'$23.4M');
    assert.equal((await mutate('/api/client-input',{id:'rendered-primary',action:'rendered-start-afk'})).status,200);
    assert.deepEqual(trace,['stop','start-afk']);
  }finally{await dashboard.close();await new Promise(r=>bridge.close(r));await rm(data,{recursive:true,force:true});}
});
