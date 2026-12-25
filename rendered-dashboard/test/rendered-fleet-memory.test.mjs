import assert from 'node:assert/strict';
import test from 'node:test';
import { admitSlot } from '../renderer/rendered-fleet-memory.mjs';

test('slot admission waits for host and fleet RAM but has no account cap', () => {
  assert.equal(admitSlot({ hostAvailableMiB: 10850, cgroupAvailableMiB: 9000, slotMemoryMaxMiB: 1400 }).ok, true);
  assert.match(admitSlot({ hostAvailableMiB: 1800, cgroupAvailableMiB: 9000, slotMemoryMaxMiB: 1400 }).reason, /host free/);
  assert.match(admitSlot({ hostAvailableMiB: 9000, cgroupAvailableMiB: 1000, slotMemoryMaxMiB: 1400 }).reason, /fleet RAM/);
  assert.equal(admitSlot({ hostAvailableMiB: NaN, cgroupAvailableMiB: 9000, slotMemoryMaxMiB: 1400 }).ok, false);
  assert.equal(admitSlot({ hostAvailableMiB: 2168, cgroupAvailableMiB: 1400, slotMemoryMaxMiB: 1400 }).ok, true);
});
