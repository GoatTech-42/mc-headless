'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { Accounts } = require('../accounts');

const A = '51a5ac2a-1356-4b73-9c93-26478cd2b2a6';
const B = '708adc50-61b0-4cfa-b389-e280b6fed60e';
const HOUR = 3_600_000;
const NOW = Date.UTC(2030, 0, 1);
const marker = 'not-a-real-credential';
const mockAccount = (id = A, name = 'TestMain', expireTimeMs = NOW + 24 * HOUR, token = marker) => ({
  xuid: '123', session: { mcProfile: { id, name, mcToken: { accessToken: token, expireTimeMs },
    msaToken: { refreshToken: `refresh-${token}` } } },
});
function fixture(t, initial = [], run, { initialize = true } = {}) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'account-fixture-'));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  let now = NOW, parked = true, reloads = 0;
  const args = { home, parked: () => parked, reload: () => reloads++, now: () => now, run };
  const make = () => new Accounts(args);
  const accounts = make();
  fs.mkdirSync(path.dirname(accounts.launchStore), { recursive: true });
  fs.writeFileSync(accounts.launchStore, JSON.stringify({ accounts: initial }), { mode: 0o600 });
  if (initialize) accounts.initialize();
  return { accounts, home, make, advance: ms => now += ms, park: value => { parked = value; }, reloads: () => reloads };
}
const selected = a => JSON.parse(fs.readFileSync(a.launchStore, 'utf8')).accounts[0];
const complete = async (a) => {
  for (let i = 0; i < 50; i++) {
    if (!a.busy) return;
    await new Promise(resolve => setTimeout(resolve, 5));
  }
  throw new Error('fixture operation did not settle');
};

test('legacy profile import preserves the active account and isolates both stores across restarts', t => {
  const main = mockAccount(), alt = mockAccount(B, 'TestAlt');
  const f = fixture(t, [main, alt]), a = f.accounts;
  const first = a.active, second = a.status().profiles.find(p => p.name === 'TestAlt').id;
  assert.deepEqual(selected(a), main);
  assert.equal(fs.lstatSync(a.launchStore).isSymbolicLink(), true);
  assert.notEqual(a.file(first), a.file(second));
  assert.equal(fs.statSync(a.file(first)).mode & 0o777, 0o600);
  assert.equal(fs.statSync(a.root).mode & 0o777, 0o700);
  assert.ok(!JSON.stringify(a.status()).includes(marker));
  assert.ok(!JSON.stringify(a.status()).includes(A));
  assert.throws(() => a.remove(first), /Switch to another account/);
  assert.throws(() => a.switch('../other'), /not found/);
  assert.throws(() => a.switch([second]), /not found/);
  f.park(false);
  assert.throws(() => a.switch(second), /Disconnect/);
  f.park(true);
  a.switch(second);
  assert.deepEqual(selected(a), alt);
  assert.equal(f.reloads(), 1);
  a.remove(first);
  assert.equal(fs.existsSync(a.file(first)), false);
  const restarted = f.make(); restarted.initialize();
  assert.equal(restarted.active, second);
  assert.equal(restarted.status().profiles.length, 1);
  restarted.remove(second);
  assert.equal(restarted.active, null);
  assert.equal(selected(restarted), undefined);
});

test('unknown/corrupt legacy store fails without replacing its bytes', t => {
  const { accounts: a } = fixture(t, [], undefined, { initialize: false });
  const malformed = JSON.stringify({ accounts: [{ secret: marker }] });
  fs.writeFileSync(a.launchStore, malformed);
  assert.throws(() => a.initialize(), /Unsupported/);
  assert.equal(fs.readFileSync(a.launchStore, 'utf8'), malformed);
  assert.equal(a.status().ready, false);
});

test('device sign-in validates a human code, supports add and preserves active credentials on wrong-account/cancel', async t => {
  let login = mockAccount(B, 'TestAlt'), wait = false;
  const f = fixture(t, [mockAccount()], ({ mode, file, signal, onUrl }) => {
    assert.equal(mode, 'device');
    onUrl('https://untrusted.invalid/link?otc=BADCODE7');
    onUrl('https://www.microsoft.com/link?otc=FAKE-0123');
    if (wait) return new Promise(resolve => signal.addEventListener('abort', () => resolve(12), { once: true }));
    fs.writeFileSync(file, JSON.stringify(login));
    return Promise.resolve(0);
  });
  const a = f.accounts;
  const first = a.active;
  assert.equal(a.start(true), 'waiting');
  assert.equal(a.status().code.code, 'FAKE-0123');
  await complete(a);
  assert.equal(a.status().relogin.state, 'done');
  assert.equal(a.status().code, null);
  assert.equal(a.status().profiles.length, 2);
  assert.equal(a.active, first);
  assert.equal(f.reloads(), 0);
  a.start(true); await complete(a);
  assert.match(a.status().relogin.error, /already saved/);
  a.start(false); await complete(a);
  assert.match(a.status().relogin.error, /different account/);
  assert.deepEqual(selected(a), mockAccount());
  wait = true;
  a.start(false);
  a.cancel();
  assert.equal(a.status().code, null);
  assert.equal(a.status().relogin.state, 'cancelling');
  await complete(a);
  assert.equal(a.status().relogin.state, 'idle');
  assert.deepEqual(selected(a), mockAccount());
  assert.equal(fs.readdirSync(a.root).filter(d => d.startsWith('.work-')).length, 0);
  wait = false; login = mockAccount(A, 'TestMain', NOW + 24 * HOUR, 'new-session-fixture');
  a.start(false); await complete(a);
  assert.deepEqual(selected(a), login);
  assert.equal(f.reloads(), 1);
});

test('parked refresh rotates a session, retries temporary errors, and persists revoked status until relogin', async t => {
  let code = 0, calls = 0, seen;
  const f = fixture(t, [mockAccount()], async ({ mode, file }) => {
    assert.equal(mode, 'refresh');
    assert.equal(fs.statSync(file).mode & 0o777, 0o600);
    seen = JSON.parse(fs.readFileSync(file)); calls++;
    if (code === 0) fs.writeFileSync(file, JSON.stringify(mockAccount(A, 'TestMain', NOW + 48 * HOUR, 'rotated-fixture')));
    return code;
  });
  const a = f.accounts;
  await a.tick(); assert.equal(calls, 0);
  f.advance(18 * HOUR); f.park(false);
  await a.tick(); assert.equal(calls, 0);
  f.park(true); code = 12;
  await a.tick(); assert.equal(calls, 1);
  assert.equal(a.status().refreshDelayed, true);
  assert.equal(a.status().invalid, false);
  assert.deepEqual(selected(a), mockAccount());
  await a.tick(); assert.equal(calls, 1);
  f.advance(6 * 60_000); code = 0;
  await a.tick(); assert.equal(calls, 2);
  assert.deepEqual(seen, mockAccount());
  const rotated = selected(a);
  assert.equal(rotated.session.mcProfile.mcToken.accessToken, 'rotated-fixture');
  assert.equal(a.status().refreshDelayed, false);
  assert.equal(f.reloads(), 1);
  f.advance(18 * HOUR); code = 10;
  await a.tick(); assert.equal(a.status().invalid, true);
  assert.deepEqual(selected(a), rotated);
  await a.tick(); assert.equal(calls, 3);
  const restarted = f.make(); restarted.initialize();
  assert.equal(restarted.status().invalid, true);
});

test('refresh cannot overwrite another profile or allow a concurrent switch', async t => {
  let release;
  const f = fixture(t, [mockAccount(A, 'TestMain', NOW), mockAccount(B, 'TestAlt')], ({ file }) => new Promise(resolve => {
    release = () => { fs.writeFileSync(file, JSON.stringify(mockAccount(B, 'TestAlt'))); resolve(0); };
  }));
  const a = f.accounts, other = a.status().profiles.find(p => p.name === 'TestAlt').id;
  const pending = a.tick();
  assert.throws(() => a.switch(other), /current Microsoft account operation/);
  release(); await pending;
  assert.equal(a.status().refreshDelayed, true);
  assert.deepEqual(selected(a), mockAccount(A, 'TestMain', NOW));
  assert.deepEqual(a.account(other), mockAccount(B, 'TestAlt'));
  assert.equal(f.reloads(), 0);
});
