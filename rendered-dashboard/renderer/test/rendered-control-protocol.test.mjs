import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { request } from 'node:http';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { createRenderedControlServer, askRendered } from '../rendered-control-protocol.mjs';

const snapshot = { status:'Running', sampledAt:121, inWorld:true,cameraReady:true,afk:{active:true,ready:true} };
const listen = (server, ...args) => new Promise((resolve,reject)=>server.once('error',reject).listen(...args,resolve));
const close = server => new Promise(resolve=>server.close(resolve));

test('private socket speaks only fixed rendered operations and drops unknown fields from responses',async()=>{
  const d=await mkdtemp(join(tmpdir(),'r-control-test-')); const socketPath=join(d,'control.sock'); const calls=[];
  const server=createRenderedControlServer({status:()=>({...snapshot,account:'private fixture name'}),action:(action)=>calls.push(action)});
  await listen(server,socketPath);
  try {
    const state=await askRendered(socketPath); assert.equal(state.engine,'rendered'); assert.equal(state.afk.active,true); assert.equal(state.account,undefined);
    assert.deepEqual(await askRendered(socketPath,'afk-start'),{accepted:true}); assert.deepEqual(calls,['afk-start']);
    await assert.rejects(askRendered(socketPath,'shell'),/Invalid/);
    const bad=await new Promise((resolve,reject)=>{const r=request({socketPath,path:'/v1/session',method:'POST'},s=>{s.resume();resolve(s.statusCode)});r.on('error',reject);r.end(JSON.stringify({action:'start',profile:'unexpected'}));});
    assert.equal(bad,400); assert.deepEqual(calls,['afk-start']);
  } finally { await close(server); await rm(d,{force:true,recursive:true}); }
});

test('rejects requests on an accidentally exposed TCP listener',async()=>{
  const server=createRenderedControlServer({status:()=>snapshot,action:()=>{throw new Error('No TCP actions allowed');}});
  await listen(server,0,'127.0.0.1');
  try { const r=await fetch(`http://127.0.0.1:${server.address().port}/v1/session`);assert.equal(r.status,404); }
  finally { await close(server); }
});
