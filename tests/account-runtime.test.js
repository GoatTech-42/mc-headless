'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const net = require('node:net');
const { spawn } = require('node:child_process');

// No Java, Minecraft, Microsoft, or network outside loopback. The dummy launcher
// only has the expected argv shape; it never reads or executes queued commands.
test('account switch parks the old launcher, refuses a stale launch, then accepts an explicit join on the new selection', async t => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'account-runtime-'));
  const cleanup = [];
  t.after(async () => {
    for (const child of cleanup.reverse()) {
      if (child.exitCode !== null || child.signalCode) continue;
      const exited = new Promise(resolve => child.once('exit', resolve));
      child.kill(); await exited;
    }
    fs.rmSync(home, { recursive: true, force: true });
  });
  const dummy = path.join(home, 'headlessmc-launcher-wrapper-fixture.jar');
  fs.writeFileSync(dummy, 'setInterval(() => {}, 60000);');
  const fixture = spawn(process.execPath, [dummy, '--command', 'launch'], { stdio: 'ignore' }); cleanup.push(fixture);
  await new Promise((resolve, reject) => fixture.once('spawn', resolve).once('error', reject));
  const homeStore = path.join(home, 'HeadlessMC', 'auth', '.accounts.json');
  const gdir = path.join(home, '.minecraft');
  const latest = path.join(gdir, 'logs', 'latest.log');
  fs.mkdirSync(path.dirname(homeStore), { recursive: true });
  fs.mkdirSync(path.dirname(latest), { recursive: true });
  const raw = (name, id) => ({ session: { mcProfile: { id, name, mcToken: { accessToken: 'synthetic-only', expireTimeMs: Date.now() + 86_400_000 } } } });
  fs.writeFileSync(homeStore, JSON.stringify({ accounts: [
    raw('FixtureOne', '51a5ac2a-1356-4b73-9c93-26478cd2b2a6'),
    raw('FixtureTwo', '708adc50-61b0-4cfa-b389-e280b6fed60e'),
  ] }));
  const socket = net.createServer();
  await new Promise(resolve => socket.listen(0, '127.0.0.1', resolve));
  const port = socket.address().port;
  await new Promise(resolve => socket.close(resolve));
  const password = 'synthetic-dashboard-password';
  const dashboard = spawn(process.execPath, ['server.js'], { cwd: path.join(__dirname, '..'), stdio: 'ignore',
    env: { ...process.env, PORT: String(port), DASH_DATA: home, HMC_HOME: home, MC_LOGS: path.join(home, 'logs'), MC_GDIR: gdir, DASHBOARD_PASSWORD: password } });
  cleanup.push(dashboard);
  let cookie;
  const http = (route, body) => fetch(`http://127.0.0.1:${port}/api/${route}`, body === undefined ?
    { headers: cookie ? { Cookie: cookie } : {} } :
    { method: 'POST', headers: { 'Content-Type': 'application/json', ...(cookie ? { Cookie: cookie } : {}) }, body: JSON.stringify(body) });
  for (let tries = 0; ; tries++) {
    if (tries >= 100) throw new Error('fixture dashboard never started');
    try { if ((await http('health')).ok) break; } catch {}
    await new Promise(resolve => setTimeout(resolve, 25));
  }
  const login = await http('login', { password });
  assert.equal(login.status, 200);
  cookie = login.headers.get('set-cookie').split(';')[0];
  const identity = path.join(home, '.game-launch-session');
  const log = data => fs.writeFileSync(latest, `[00:00:00] [Render thread/INFO]: ${data}\n`);
  const stamp = () => { fs.writeFileSync(identity, `${fixture.pid} ${fs.statSync(homeStore).ino} ${Date.now() - 1000}`); };
  stamp(); log('Connecting to example.invalid, 25565');
  const state = await (await http('session')).json();
  const second = state.profiles.find(p => p.name === 'FixtureTwo');
  assert.equal(state.parked, false);
  assert.equal((await http('accounts/switch', { id: second.id })).status, 409);
  log('Fixture menu log');
  assert.equal((await http('accounts/switch', { id: second.id })).status, 200);
  const commands = path.join(home, 'hmc-cmd.log');
  assert.equal(fs.readFileSync(commands, 'utf8'), 'quit\n');
  assert.equal((await http('connect', { host: 'example.invalid' })).status, 409);
  assert.equal(fs.readFileSync(commands, 'utf8'), 'quit\n');
  stamp(); log('Fixture menu of new launch');
  assert.equal((await (await http('session')).json()).canJoin, true);
  assert.equal(fs.readFileSync(commands, 'utf8'), 'quit\n');
  assert.equal((await http('connect', { host: 'example.invalid' })).status, 200);
  assert.equal(fs.readFileSync(commands, 'utf8'), 'quit\nconnect example.invalid 25565\n');
  assert.equal((await http('disconnect', {})).status, 200);
  assert.equal(fs.readFileSync(commands, 'utf8'), 'quit\nconnect example.invalid 25565\nquit\n');
});
