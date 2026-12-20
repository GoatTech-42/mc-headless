import test from 'node:test';
import assert from 'node:assert/strict';
import { chmod, mkdtemp, mkdir, writeFile, symlink, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { decodeCameraEnvelope, readOwnerCamera } from '../rendered-camera.mjs';
const jpeg = Buffer.from([0xff,0xd8,0x00,0xff,0xd9]);
const now = 1977000000000;
const envelope = extra => JSON.stringify({inWorld:true,sampledAt:now-1000,heartbeatAt:now-1500,jpeg:jpeg.toString('base64'),...extra});
test('accepts only fresh in-world private JPEGs', () => {
  assert.deepEqual(decodeCameraEnvelope(envelope(),now).bytes,jpeg);
  for(const change of [{inWorld:false},{sampledAt:now+1},{sampledAt:now-12000},{heartbeatAt:now-7001},{jpeg:'abc!'},{jpeg:'aGVsbG8='}])
    assert.equal(decodeCameraEnvelope(envelope(change),now),null);
});
test('frame owner permission and symlink refusal',async()=>{
  const d=await mkdtemp(join(tmpdir(),'camera-test-'));
  try {
    const file=join(d,'latest.json');
    await writeFile(file,envelope(),{mode:0o600});
    assert.deepEqual((await readOwnerCamera(d,now)).bytes,jpeg);
    await chmod(file,0o644); assert.equal(await readOwnerCamera(d,now),null);
    await rm(file); await symlink('/etc/passwd',file); assert.equal(await readOwnerCamera(d,now),null);
    await mkdir(join(d,'outside'),{mode:0o755}); assert.equal(await readOwnerCamera(join(d,'outside'),now),null);
  } finally { await rm(d,{force:true,recursive:true}); }
});
