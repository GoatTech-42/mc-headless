import assert from 'node:assert/strict';
import test from 'node:test';
import { createRenderedSessionEngine } from '../rendered-session-engine.mjs';
const chat = text => `[10:10:00] [Render thread/INFO]: [System] [CHAT] ${text}`;
const wait = ms => new Promise(r => setTimeout(r, ms));
function fixture() {
  const typed = []; let io, screen = false;
  const radar = () => io.onLine(`[10:10:00] [Render thread/INFO]: [STDOUT]: HMC_RADAR_V1 ${JSON.stringify({ connected: true, origin: { x: 0, y: 64, z: 0 }, entries: [],
    inventory: { selected: 1, slots: Array(46).fill(null), open: false }, aim: { target: 'block', breaking: false, ...(screen ? { inputBlocker: 'screen' } : {}) }, hold: { attack: false, use: false } })}`);
  const driver = { legacyRunning: async () => false, start: async bridge => { io = bridge; return {
    exit: new Promise(() => {}), armAttack: async () => true, releaseAttack: async () => {}, stop: async () => {},
    openCommand: async () => { screen = true; radar(); return true; },
    typeCommand: async text => { typed.push(text); screen = false; radar(); return true; } }; } };
  const engine = createRenderedSessionEngine({ driver, joinDelayMs: 10, reAfk: { delayMs: 10, gapMs: 10, retryMs: 10, confirmMs: 40 } });
  return { engine, typed, radar, say: text => io.onLine(chat(text)) };
}
const join = async f => { await f.engine.action('start', { onJoinAfk: true, server: 'example.org' }); f.radar(); await wait(80); };
test('idle start types /afk once on join', async () => {
  const f = fixture(); await join(f);
  assert.deepEqual(f.typed, ['afk']); assert.equal(f.engine.status().afk.active, false);
  f.say("You're now AFK."); await wait(80); assert.deepEqual(f.typed, ['afk']);
});
for (const message of ["You moved, so you're no longer AFK.", "You're no longer AFK."]) {
  test(`"${message}" re-sends /afk until the server confirms`, async () => {
    const f = fixture(); await join(f); f.say("You're now AFK.");
    f.say(message); await wait(30); assert.equal(f.typed.length, 2);
    f.say("You're now AFK."); await wait(100); assert.equal(f.typed.length, 2);
  });
}
test('player chat cannot trigger it', async () => {
  const f = fixture(); await join(f); f.say("You're now AFK.");
  f.say("<Bob> You moved, so you're no longer AFK."); f.say("<Bob> You're no longer AFK."); await wait(60); assert.equal(f.typed.length, 1);
});
test('without the setting nothing is typed', async () => {
  const f = fixture(); await f.engine.action('start', { server: 'example.org' }); f.radar(); await wait(60);
  f.say("You're no longer AFK."); await wait(60); assert.deepEqual(f.typed, []);
});
