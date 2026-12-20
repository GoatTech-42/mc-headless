import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { createDashboard } from '../server.mjs';

test('camera requires Cosmos authority plus a fresh signed-in session, then refuses stale data', async t => {
  const reservation=createServer().listen(0,'127.0.0.1');await once(reservation,'listening'); const {port}=reservation.address(); await new Promise(r=>reservation.close(r));
  const data=await mkdtemp(join(tmpdir(),'camera-gate-')); const camera=join(data,'fixture-camera');await mkdir(camera,{mode:0o700});
  const jpeg=Buffer.from([255,216,99,255,217]); let now=Date.now();
  const envelope=JSON.stringify({inWorld:true,sampledAt:now-10,heartbeatAt:now-20,jpeg:jpeg.toString('base64')});
  await writeFile(join(camera,'latest.json'),envelope,{mode:0o600});
  const origin=new URL('https://fixture.example'), user='fixture-user', proof='synthetic-only-route-proof';
  const app=await createDashboard({config:{bind:'127.0.0.1',port,renderedCameraDir:camera},dataDir:data,
    accounts:{state:{status:'Ready'},clients:[],startup(){},close(){}},now:()=>now,cosmos:{origin,user,proof:Buffer.from(proof)}});
  await app.start(); t.after(async()=>{await app.close();await rm(data,{force:true,recursive:true});});
  const base=`http://127.0.0.1:${port}`;
  const get=(path,headers)=>fetch(base+path,{headers});
  const gate={'x-cosmos-user':user,'x-mch-cosmos-proof':proof};
  assert.equal((await get('/api/rendered-camera')).status,403);
  assert.equal((await get('/api/rendered-camera',gate)).status,401);
  const state=await get('/api/state',gate);const cookie=state.headers.get('set-cookie').split(';')[0];
  const headers={...gate,cookie};
  assert.equal((await get('/api/rendered-camera', {cookie})).status,403);
  assert.equal((await get('/api/rendered-camera', {...headers, origin:'https://wrong.example'})).status,403);
  const frame=await get('/api/rendered-camera',headers);
  assert.equal(frame.status,200);assert.equal(frame.headers.get('content-type'),'image/jpeg');
  assert.equal(frame.headers.get('cache-control'),'no-store');assert.equal(frame.headers.get('cross-origin-resource-policy'),'same-origin');
  assert.deepEqual(Buffer.from(await frame.arrayBuffer()),jpeg);
  now+=12000; assert.equal((await get('/api/rendered-camera',headers)).status,404);
});
