import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtemp, rm, mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { tryAcquireGameSession } from '../rendered-session-lock.mjs';

test('atomic active renderer vs legacy lease, releases only the owning generation',async()=>{
 const root=await mkdtemp(join(tmpdir(),'mch-session-lock-')); const dir=join(root,'session.lock');
 try {
  const [a,b]=await Promise.all([tryAcquireGameSession(dir,'rendered'),tryAcquireGameSession(dir,'legacy')]);
  assert.equal(Number(Boolean(a))+Number(Boolean(b)),1);
  assert.equal(await tryAcquireGameSession(dir,'legacy'),null);
  await (a||b).release(); const next=await tryAcquireGameSession(dir,'legacy');assert.ok(next);await next.release();
  await mkdir(dir,{mode:0o700}); await writeFile(join(dir,'owner.json'),'{"corrupt":true}',{mode:0o600});
  assert.equal(await tryAcquireGameSession(dir,'rendered'),null);
 }finally{await rm(root,{force:true,recursive:true});}
});
