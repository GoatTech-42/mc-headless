import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { Accounts } from '../account.mjs';

const hour = 60 * 60_000;
const marker = 'HMC_DONUT_BALANCE_V1 ';
const posix = process.platform !== 'win32';

async function until(predicate) {
  for (let attempt = 0; attempt < 200; attempt++) {
    if (await predicate()) return;
    await delay(25);
  }
  assert.fail('Timed out waiting for the account or client fixture');
}

async function fixture(t, clientServer, firstAccount) {
  const dir = await mkdtemp(join(tmpdir(), 'hmc-account-'));
  const data = join(dir, 'headless-client');
  const save = join(data, 'dashboard.json');
  const launcher = join(dir, 'launcher');
  const java = join(dir, 'java-fixture', 'bin', 'java');
  const binary = `#!${process.execPath}\n${await readFile(new URL('linux-account-fixture.txt', import.meta.url), 'utf8')}`;
  await mkdir(dirname(java), { recursive: true });
  await mkdir(data, { mode: 0o700 });
  await Promise.all([launcher, java].map(file => writeFile(file, binary, { mode: 0o700 })));
  const config = { launcher: { path: launcher }, java: { path: java, sha256: createHash('sha256').update(binary).digest('hex') },
    clientProfiles: ['test-profile'], clientServer };
  let time = Date.now();
  const set = (key, value) => writeFile(join(data, key), value);
  const read = key => readFile(join(data, key), 'utf8').catch(error => error.code === 'ENOENT' ? '' : Promise.reject(error));
  const setTime = async advance => {
    time += advance;
    await set('fixture-time', String(time));
  };
  const nativeStore = 'home/data/.auth/default/.accounts.json';
  await mkdir(join(data, 'home', 'data', 'profiles'), { recursive: true });
  await mkdir(join(data, 'home', 'mc', 'versions', 'fixture'), { recursive: true });
  await set('home/mc/versions/fixture/fixture.json', '{}');
  await set('home/data/profiles/test-profile.json', JSON.stringify({ side: 'CLIENT',
    path: { source: 'minecraft', path: 'fixture-world' },
    target: { name: 'version', data: { version: { platform: 'fabric', version: '1.21.11', build: '0.20.1' },
      currentTarget: { source: 'minecraft', path: 'versions/fixture/fixture.json' } } },
  }));
  if (firstAccount) {
    await set('dashboard.json', JSON.stringify({ username: firstAccount, lastRefresh: new Date(time - hour).toISOString(), clients: [] }));
    await mkdir(dirname(join(data, nativeStore)), { recursive: true });
    await set(nativeStore, JSON.stringify({ version: 0, accounts: {
      [firstAccount]: { minecraftToken: { _saveVersion: 1, expireTimeMs: time + 23 * hour, token: 'fixture-secret-never-export' } },
    } }));
  }
  const make = () => new Accounts({ config, dataDir: dir, verifyLauncher: async () => launcher, now: () => time, accountPollMs: 100 });
  let accounts = make();
  t.after(async () => { await accounts.close(); await rm(dir, { recursive: true, force: true }); });
  await accounts.startup();
  return { get accounts() { return accounts; }, config, read, set, setTime, get time() { return time; }, nativeStore, save,
    async reopen() { await accounts.close(); accounts = make(); await accounts.startup(); return accounts; } };
}

test('legacy account migrates, a second device sign-in stays private, and selection survives reopen', { skip: !posix }, async t => {
  const env = await fixture(t, 'donutsmp.net', 'FirstPlayer');
  let accounts = env.accounts;
  assert.deepEqual(accounts.state.accounts.map(account => account.username), ['FirstPlayer']);
  assert.equal(accounts.state.username, 'FirstPlayer');
  await env.set('login-as', 'SecondPlayer');
  await accounts.action({ action: 'login' }, 'session-a');
  await until(() => accounts.stateFor('session-a').device);
  assert.equal(accounts.stateFor('session-b').device, undefined);
  await until(() => !accounts.state.busy);
  assert.deepEqual(accounts.state.accounts.map(account => account.username), ['FirstPlayer', 'SecondPlayer']);
  assert.equal(accounts.state.username, 'FirstPlayer');
  await assert.rejects(accounts.action({ action: 'select', username: 'UnknownPlayer' }, 'session-a'), { status: 400 });
  await assert.rejects(accounts.action({ action: 'select', username: 'SecondPlayer' }), { status: 401 });
  await accounts.action({ action: 'select', username: 'SecondPlayer' }, 'session-a');
  assert.equal(await env.read('last-native-account'), 'SecondPlayer');
  assert.equal(accounts.state.username, 'SecondPlayer');
  assert.doesNotMatch(await readFile(env.save, 'utf8'), /fixture-secret|FIXTURE-1234/);
  accounts = await env.reopen();
  assert.equal(accounts.state.username, 'SecondPlayer');
  assert.equal(accounts.state.accounts.length, 2);
  assert.doesNotMatch(JSON.stringify(accounts.state), /fixture-secret|FIXTURE-1234/);
  assert.equal(await env.read('attempts'), ''); // recent credentials do not force a fresh login call on every restart
});

test('automatically refreshes each idle account, backs off transient failure, and marks rejection for re-sign-in', { skip: !posix }, async t => {
  const env = await fixture(t, 'donutsmp.net', 'FirstPlayer');
  const accounts = env.accounts;
  await env.set('login-as', 'SecondPlayer');
  await accounts.action({ action: 'login' }, 'session-a');
  await until(() => !accounts.state.busy);
  await env.set('fail-FirstPlayer', 'network');
  await env.set('fail-SecondPlayer', 'revoked');
  await env.setTime(20 * hour);
  await until(async () => (await env.read('attempts')).trim().split('\n').length === 2 && !accounts.state.busy);
  assert.deepEqual((await env.read('attempts')).trim().split('\n').sort(), ['FirstPlayer', 'SecondPlayer']);
  assert.equal(accounts.state.accounts[1].needsSignIn, true);
  await delay(220);
  assert.equal((await env.read('attempts')).trim().split('\n').length, 2);
  await env.set('fail-FirstPlayer', '');
  await env.setTime(16 * 60_000);
  await until(async () => (await env.read('attempts')).trim().split('\n').length === 3 && !accounts.state.busy);
  assert.equal(accounts.state.lastRefresh, new Date(env.time).toISOString());
  assert.equal(accounts.state.accounts[1].needsSignIn, true);
  assert.doesNotMatch(JSON.stringify(accounts.state), /fixture-secret/);
});

test('client world status distinguishes fresh join/leave from missing or stale telemetry', { skip: !posix }, async t => {
  const env = await fixture(t, 'localhost:25565', 'FirstPlayer');
  const { accounts } = env;
  const client = await accounts.client({ action: 'create', name: 'One', profile: 'test-profile' });
  const other = await accounts.client({ action: 'create', name: 'Two', profile: 'test-profile' });
  const stateFor = id => accounts.clients.find(entry => entry.id === id);
  // Despite the fixture filename, its contents are copied verbatim to launcher stdout.
  const emit = sample => env.set('balance-output', `HMC_RADAR_V1 ${JSON.stringify(sample)}`);
  assert.equal(stateFor(client.id).inWorld, null);
  await accounts.client({ action: 'start', id: client.id });
  await until(() => stateFor(client.id).status === 'Running');
  assert.equal(stateFor(client.id).inWorld, null);
  await emit({ connected: false });
  await until(() => stateFor(client.id).inWorld === false);
  await emit({ connected: true, origin: { x: 1, y: 64, z: 3 }, entries: [] });
  await until(() => stateFor(client.id).inWorld === true);
  assert.equal(stateFor(other.id).inWorld, null);
  const staleTime = Date.now() + 7000;
  const clock = t.mock.method(Date, 'now', () => staleTime);
  try {
    assert.equal(stateFor(client.id).status, 'Running');
    assert.equal(stateFor(client.id).inWorld, null);
    assert.equal(accounts.telemetry(client.id).radar, null);
  } finally { clock.mock.restore(); }
  await emit({ connected: false });
  await until(() => stateFor(client.id).inWorld === false);
  await accounts.client({ action: 'stop', id: client.id });
  await until(() => stateFor(client.id).status === 'Stopped');
  assert.equal(stateFor(client.id).inWorld, null);
});

test('client dropdown pin controls native launch; balance is passive, scoped, validated, and cleared on disconnect', { skip: !posix }, async t => {
  const env = await fixture(t, 'DonutSMP.net:25565', 'FirstPlayer');
  const accounts = env.accounts;
  await env.set('login-as', 'SecondPlayer');
  await accounts.action({ action: 'login' }, 'session-a');
  await until(() => !accounts.state.busy);
  await assert.rejects(accounts.client({ action: 'create', name: 'Invalid', profile: 'test-profile', account: 'UnknownPlayer' }), { status: 400 });
  const options = await accounts.clientOptions();
  assert.deepEqual(options.profiles, [{ name: 'test-profile', version: 'fabric 1.21.11 0.20.1' }]);
  await assert.rejects(accounts.client({ action: 'create', name: 'Missing', profile: 'not-installed',
    account: 'SecondPlayer', server: 'donutsmp.net' }), { status: 400, message: /installed/ });
  await assert.rejects(accounts.client({ action: 'create', name: 'Malformed', profile: 'test-profile',
    account: 'SecondPlayer', server: 'https://donutsmp.net/' }), { status: 400, message: /hostname/ });
  env.config.clientServer = 'unused.example.org:25564';
  const client = await accounts.client({ action: 'create', name: 'Pinned', profile: 'test-profile', account: 'SecondPlayer', server: 'DonutSMP.net:25565' });
  await accounts.client({ action: 'start', id: client.id });
  await until(async () => (await env.read('launch-proof')).length);
  const launch = JSON.parse(await env.read('launch-proof'));
  assert.equal(await env.read('home/mc/fixture-world/options.txt'), 'onboardAccessibility:false\n');
  assert.equal(launch.username, 'SecondPlayer');
  assert.ok(launch.args.includes('--server=DonutSMP.net:25565'));
  assert.equal(accounts.telemetry(client.id).host, 'DonutSMP.net:25565');
  assert.ok(launch.args.includes('-Dhmc.account.refresh.interval=72000'));
  assert.equal(accounts.state.username, 'FirstPlayer');
  await assert.rejects(accounts.action({ action: 'select', username: 'SecondPlayer' }, 'session-a'), { status: 409 });
  await env.setTime(20 * hour);
  await delay(240);
  assert.equal(await env.read('attempts'), 'SecondPlayer\n'); // no competing native writes while the game is active
  const store = JSON.parse(await env.read(env.nativeStore));
  store.accounts.SecondPlayer.minecraftToken.expireTimeMs = env.time + 24 * hour;
  await env.set(env.nativeStore, JSON.stringify(store));
  await until(() => accounts.state.accounts.find(account => account.username === 'SecondPlayer')?.lastRefresh
    === new Date(env.time).toISOString());
  assert.equal(accounts.clients[0].status, 'Running');
  assert.equal(await env.read('attempts'), 'SecondPlayer\n');

  await env.set('balance-output', `[Render thread/INFO]: [CHAT] ${marker}{"connected":true,"amount":"$99"}\n${marker}{"connected":true,"amount":"bad"}`);
  await delay(130);
  assert.equal(accounts.telemetry(client.id).donutBalance, null);
  await env.set('balance-output', `${marker}{"connected":true,"amount":null}`);
  await until(() => accounts.telemetry(client.id).donutBalance);
  assert.deepEqual(accounts.telemetry(client.id).donutBalance.history, []);
  await env.set('balance-output', `${marker}{"connected":true,"amount":"$1,032.50"}\n${marker}{"connected":true,"amount":"$2.5M"}`);
  await until(() => accounts.telemetry(client.id).donutBalance?.history.length === 2);
  assert.deepEqual(accounts.telemetry(client.id).donutBalance.history.map(entry => entry.amount), ['$2.5M', '$1,032.50']);
  await env.set('balance-output', `${marker}{"connected":false,"amount":null}`);
  await until(() => !accounts.telemetry(client.id).donutBalance);
  await accounts.client({ action: 'stop', id: client.id });
  await until(() => accounts.clients[0].status === 'Stopped');

  env.config.clientServer = 'donutsmp.net.example.org';
  await until(() => !accounts.state.busy);
  await env.set('balance-output', `${marker}{"connected":true,"amount":"$8M"}`);
  const other = await accounts.client({ action: 'create', name: 'Other', profile: 'test-profile' });
  await accounts.client({ action: 'start', id: other.id });
  await delay(180);
  assert.equal(accounts.telemetry(other.id).donutBalance, null);
});

test('QuickPlay clears only first-run onboarding for an approved managed 1.21.11 profile', { skip: !posix }, async t => {
  const env = await fixture(t, 'example.org:25565', 'FirstPlayer');
  const options = 'home/mc/fixture-world/options.txt';
  const optionsDir = dirname(join(env.save, '..', options));
  await mkdir(optionsDir, { recursive: true });
  await env.set(options, 'onboardAccessibility:true\r\nskipMultiplayerWarning:false\r\nnarrator:0\r\n');
  const client = await env.accounts.client({ action: 'create', name: 'Managed', profile: 'test-profile' });
  await env.accounts.client({ action: 'start', id: client.id });
  await until(async () => (await env.read('launch-proof')).length);
  assert.equal(await env.read(options), 'onboardAccessibility:false\r\nskipMultiplayerWarning:false\r\nnarrator:0\r\n');
});
