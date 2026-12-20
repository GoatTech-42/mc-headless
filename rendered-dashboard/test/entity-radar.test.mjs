import test from 'node:test';
import assert from 'node:assert/strict';
import { radarEntries, radarClusters } from '../public/entity-radar.js';

const origin = { x: 10, y: 64, z: 100 };
const entry = (id, kind, dx, dy, dz, name) => ({ id, kind, name, position: { x: origin.x + dx, y: origin.y + dy, z: origin.z + dz } });
const scan = (...entries) => ({ connected: true, origin, entries });

test('uses the heartbeat shape, preserves player names and applies the 3D 32-block cutoff', () => {
  const rows = radarEntries(scan(entry(1,'player',6,0,-8,'DemoScout'), entry(2,'animal',0,0,32,'not a player'),
    entry(3,'hostile',0,31,9), entry(4,'other',0,0,32.001), entry(5,'unrecognized',0,0,1),
    { id:6, kind:'other', position:{x:'10',y:64,z:100} }, entry(5,'other',3,2,1)));
  assert.deepEqual(rows.map(({id,kind,name,distance}) => [id,kind,name,distance]), [[5,'other','',1],[1,'player','DemoScout',10],[2,'animal','',32]]);
  assert.deepEqual(radarEntries({ ...scan(entry(1,'player',0,0,0)), connected: false }), []);
  assert.deepEqual(radarEntries({ ...scan(), origin: null }), []);
});

test('preserves the 64-contact cap and combines a dense pile on the X/Z plot', () => {
  const raw = Array.from({length: 80}, (_, i) => entry(i, ['player','hostile','animal','other'][i%4], 15, i%4, 3));
  const rows = radarEntries(scan(...raw));
  assert.equal(rows.length, 64);
  const groups = radarClusters(rows, 350);
  assert.equal(groups.length, 1);
  assert.equal(groups[0].entries.length, 64);
  assert.equal(groups[0].x, 15);
  assert.equal(groups[0].z, 3);
});

test('clusters overlapping marks at the current size and is independent of arrival order', () => {
  const rows = radarEntries(scan(entry(2,'hostile',5,0,0), entry(1,'other',0,0,0), entry(3,'player',0,0,-15)));
  const small = radarClusters(rows, 280);
  const large = radarClusters(rows, 650);
  assert.equal(small.length, 2);
  assert.equal(large.length, 3);
  assert.deepEqual(small, radarClusters([...rows].reverse(), 280));
});
