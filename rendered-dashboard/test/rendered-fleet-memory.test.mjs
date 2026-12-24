import assert from 'node:assert/strict';
import test from 'node:test';
import { admitSlot } from '../renderer/rendered-fleet-memory.mjs';

test('slot admission waits for host and fleet RAM but has no account cap', () => {
  assert.equal(admitSlot({ hostAvailableMiB: 10850, cgroupAvailableMiB: 9000, slotMemoryMaxMiB: 2450 }).ok, true);
  assert.match(admitSlot({ hostAvailableMiB: 3000, cgroupAvailableMiB: 9000, slotMemoryMaxMiB: 2450 }).reason, /host free/);
  assert.match(admitSlot({ hostAvailableMiB: 9000, cgroupAvailableMiB: 2000, slotMemoryMaxMiB: 2450 }).reason, /fleet RAM/);
  assert.equal(admitSlot({ hostAvailableMiB: NaN, cgroupAvailableMiB: 9000, slotMemoryMaxMiB: 2450 }).ok, false);
  assert.equal(admitSlot({ hostAvailableMiB: 3218, cgroupAvailableMiB: 2450, slotMemoryMaxMiB: 2450 }).ok, true);
});
