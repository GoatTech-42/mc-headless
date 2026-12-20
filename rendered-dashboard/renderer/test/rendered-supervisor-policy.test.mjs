import test from 'node:test';
import assert from 'node:assert/strict';
import { nextRenderedAction } from '../rendered-supervisor-policy.mjs';
const live = { desired:'active', approvedResume:true };
test('restart only a classified local crash with bounded backoff, no automatic hold',()=>{
  assert.deepEqual(nextRenderedAction({...live,disposition:'known-local-crash'}),{action:'retry-local-start',alert:false,delayMs:15000,restoreHold:false});
  assert.equal(nextRenderedAction({...live,disposition:'segmentation-fault',restartCount:2}).delayMs,180000);
  assert.equal(nextRenderedAction({...live,disposition:'cgroup-oom',restartCount:3}).action,'await-owner');
  assert.equal(nextRenderedAction({...live,disposition:'cgroup-oom',approvedResume:false}).action,'await-owner');
});
test('operator stop, server outcomes, indeterminate failures and simultaneous account are fail-closed',()=>{
  assert.equal(nextRenderedAction({desired:'stopped', disposition:'known-local-crash'}).action,'leave-stopped');
  for(const d of ['kicked','disconnected','server-rejected','rate-limited','auth-required','exit-1','unknown'])
    assert.equal(nextRenderedAction({...live,disposition:d}).action,'await-owner');
  assert.equal(nextRenderedAction({...live,disposition:'known-local-crash',serverSignalSeen:true}).action,'await-owner');
  assert.equal(nextRenderedAction({...live,disposition:'known-local-crash',legacyRunning:true}).action,'await-owner');
});
