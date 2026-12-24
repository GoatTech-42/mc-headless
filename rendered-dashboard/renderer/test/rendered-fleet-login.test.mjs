import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtemp, mkdir, readFile, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawn } from 'node:child_process';
import { setTimeout as wait } from 'node:timers/promises';
import { createFleetClient } from '../../rendered-fleet-protocol.mjs';

async function until(read, timeout=4500) {
  const end = Date.now() + timeout;
  do {
    try { const value = await read(); if (value) return value; } catch {}
    await wait(35);
  } while (Date.now() < end);
  assert.fail('fixture did not reach its expected state');
}

test('fleet login survives a stale device prompt, provisions once, and gives an independently timed 15-minute wait',
  { skip: process.platform !== 'linux', timeout: 25_000 }, async t => {
    const root = await mkdtemp(join(tmpdir(), 'fleet-login-'));
    const p = name => join(root, name);
    const put = (name, value, mode=0o600) => writeFile(p(name), value, { mode });
    const duration = 15 * 60_000;
    for (const dir of ['fleet', 'run', 'template', 'template-data', 'template-game', 'assets', 'libraries', 'versions', 'primary']) await mkdir(p(dir));
    await put('clock', '0');
    await put('profile.json', '{}');
    // Only the synthetic broker observes a fake clock. Its 15-minute timers advance
    // against that clock; socket timeouts and process-exit waits remain real.
    await put('clock.mjs', `import { readFileSync } from 'node:fs';
const offset = () => Number(readFileSync(process.env.FIXTURE_ROOT + '/clock', 'utf8'));
const realNow = Date.now.bind(Date), realSet = setTimeout, realClear = clearTimeout;
Date.now = () => realNow() + offset();
globalThis.setTimeout = (fn, delay, ...args) => {
  if (delay !== ${duration}) return realSet(fn, delay, ...args);
  const end = Date.now() + delay;
  const timer = setInterval(() => { if (Date.now() >= end) { clearInterval(timer); fn(...args); } }, 20);
  return { fixtureTimer: timer, unref() { timer.unref(); } };
};
globalThis.clearTimeout = timer => timer?.fixtureTimer ? clearInterval(timer.fixtureTimer) : realClear(timer);
`);
    // This launcher never contacts Microsoft; the emitted code is a dummy string.
    await put('launcher', `#!/usr/bin/env node
const fs = require('node:fs'); const root = process.env.FIXTURE_ROOT;
if (process.argv.includes('select')) { fs.appendFileSync(root + '/selected', 'selected\\n'); process.exit(0); }
const prompt = 'https://www.microsoft.com/link?otc=FIXT-0001';
console.log(prompt);
const i = setInterval(() => {
  if (!fs.existsSync(root + '/approve')) return;
  clearInterval(i);
  console.log('Logged in to account FixtureAlt successfully!');
  setTimeout(() => console.error(prompt), 30);
  setTimeout(() => process.exit(0), 200);
}, 25);
`, 0o700);
    await put('controller.mjs', `import { createServer } from 'node:http';
import { readFileSync } from 'node:fs';
const cfg = JSON.parse(readFileSync(process.argv[2], 'utf8'));
const server = createServer((req, res) => res.end(JSON.stringify({ status:'Running', inWorld:true, sampledAt:Date.now(), afk:{active:true} })));
server.listen(cfg.socket); process.once('SIGTERM', () => server.close(() => process.exit(0)));
`);
    const config = { fleetDir:p('fleet'), runtimeDir:p('run'), socket:p('fleet.sock'), controller:p('controller.mjs'), launcher:p('launcher'),
      java:p('unused-java'), logConfig:p('unused-log'), cameraWorker:p('unused-camera'), modLock:p('unused-lock'), templateData:p('template-data'),
      templateGame:p('template-game'), templateRoot:p('template'), templateProfile:p('profile.json'), gameAssets:p('assets'), gameLibraries:p('libraries'),
      gameVersions:p('versions'), proxyShim:p('unused-proxy'), maxSlots:5, displayBase:120, slotMemoryMaxMiB:512, primaryMemoryMaxMiB:512,
      server:'fixture.invalid:25565', templateProfileName:'FixtureProfile',
      primary:{ username:'FixtureMain', display:119, socket:p('primary.sock'), stateDir:p('primary'), cgroup:p('primary') } };
    await put('config.json', JSON.stringify(config));
    const child = spawn(process.execPath, ['--import', p('clock.mjs'), new URL('../rendered-fleet-broker.mjs', import.meta.url).pathname, p('config.json')],
      { env:{ ...process.env, FIXTURE_ROOT:root }, stdio:['ignore','ignore','pipe'] });
    let errors = '';
    child.stderr.on('data', chunk => { errors += chunk; });
    t.after(async () => {
      if (child.exitCode === null && child.signalCode === null) { child.kill('SIGTERM'); await Promise.race([once(child, 'exit'), wait(3500)]); }
      if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
      await rm(root, { recursive:true, force:true });
      assert.doesNotMatch(errors, /FIXT-0001/);
    });
    const broker = createFleetClient(config.socket);
    await until(() => broker.status());
    await Promise.all([broker.loginStart(), broker.loginStart()]);
    const waiting = await until(async () => { const v = await broker.loginStatus(); return v.state === 'waiting' && v; });
    assert(waiting.remainingMs > duration - 2000 && waiting.remainingMs <= duration);
    assert.equal(waiting.link, 'https://www.microsoft.com/link');
    assert(!('output' in waiting));
    await put('clock', '301000');
    const stillOpen = await broker.loginStatus();
    assert.equal(stillOpen.state, 'waiting');
    assert.equal(stillOpen.expiresAt, waiting.expiresAt);
    assert(stillOpen.remainingMs > 0 && stillOpen.remainingMs < 600_000);
    await put('approve', '1');
    const provisioning = await until(async () => { const v = await broker.loginStatus(); return v.state === 'provisioning' && v; });
    assert.equal(provisioning.code, null);
    assert.equal(provisioning.expiresAt, null);
    assert.equal((await broker.loginCancel()).state, 'provisioning');
    await until(async () => (await broker.loginStatus()).slot === 'fixturealt');
    assert.equal((await readFile(p('selected'), 'utf8')).trim(), 'selected');
    await until(async () => (await broker.status()).slots.some(v => v.id === 'fixturealt' && v.status === 'Running'));
    await rm(p('approve'));
    await broker.loginStart();
    const second = await until(async () => { const v = await broker.loginStatus(); return v.state === 'waiting' && v; });
    assert(second.expiresAt > waiting.expiresAt);
    await put('clock', '601000');
    assert.equal((await broker.loginStatus()).state, 'waiting');
    await put('clock', String(301000 + duration + 2000));
    const expired = await until(async () => { const v = await broker.loginStatus(); return v.state === 'idle' && v; });
    assert.match(expired.message, /timed out waiting/);
    assert.equal(expired.slot, null);
    assert.equal(expired.code, null);
    assert.equal(expired.expiresAt, null);
    assert.equal((await broker.status()).slots.filter(v => v.id === 'fixturealt').length, 1);
  });
