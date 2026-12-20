import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, stat, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { openAfkBalance } from '../rendered-afk-balance.mjs';

test('records only from actual AFK start, computes observed $/hr, and survives stop and restart',async()=>{
 const d=await mkdtemp('/tmp/mch-ledger-test-');const path=join(d,'balance.json');
 try {
  const book=await openAfkBalance(path);
  const first=1_000_000;
  assert.equal(book.observe({time:first-1,amount:'$45M'}),false);
  book.start(first);
  assert.equal(book.snapshot().active,true);
  assert.equal(book.observe({time:first-1,amount:'$52M'}),false);
  assert.equal(book.observe({time:first+2000,amount:'$56.5M'}),true);
  assert.equal(book.observe({time:first+2100,amount:'$5M'}),false);
  assert.equal(book.observe({time:first+40000,amount:'$56.6M'}),true);
  assert.equal(book.snapshot().perHour,null);
  assert.equal(book.observe({time:first+602000,amount:'$58.2M'}),true);
  assert.equal(book.snapshot().perHour,10_200_000);
  assert.equal(book.snapshot().history.length,3);
  book.stop(first+610000);await book.flush();
  assert.equal((await stat(path)).mode&0o777,0o600);
  assert.equal(book.snapshot().active,false);
  assert.equal(book.observe({time:first+620000,amount:'$99M'}),false);
  const reopen=await openAfkBalance(path);
  assert.deepEqual(reopen.snapshot(),book.snapshot());
  reopen.start(first+630000);assert.deepEqual(reopen.snapshot().history,[]);
  reopen.stop(first+632000);assert.deepEqual(reopen.snapshot(),book.snapshot());
  await reopen.flush();
 } finally{await rm(d,{recursive:true,force:true});}
});
