'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const net = require('node:net');
const { spawn, spawnSync } = require('node:child_process');
const { randomBytes } = require('node:crypto');

const repo = path.join(__dirname, '..');
function jar(id, env) {
  const fixture = spawnSync('python3', ['-I', '-c', `import io, json, sys, zipfile
b = io.BytesIO()
with zipfile.ZipFile(b, 'w', zipfile.ZIP_DEFLATED) as z:
    z.writestr('fabric.mod.json', json.dumps({'schemaVersion':1,'id':sys.argv[1],'version':'1.0.0','environment':sys.argv[2]}))
sys.stdout.buffer.write(b.getvalue())`, id, env || 'client']);
  assert.equal(fixture.status, 0, fixture.stderr.toString());
  return fixture.stdout;
}

test('private staging, exact reapproval, untouched live storage, and atomic separate imports', async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'mch-admin-'));
  const game = path.join(root, 'existing-game'), data = path.join(root, 'dash'), home = path.join(root, 'empty-home');
  const gameStub = path.join(root, 'empty-game'), logStub = path.join(root, 'empty-logs');
  for (const folder of [data, home, gameStub, logStub, path.join(game, 'mods'), path.join(game, 'config')]) fs.mkdirSync(folder, { recursive: true, mode: 0o700 });
  const options = path.join(game, 'options.txt'), config = path.join(game, 'config', 'example.json');
  fs.writeFileSync(options, 'maxFps:10\ngamma:0.5\n');
  fs.writeFileSync(config, '{"color":"white"}\n');
  const admin = path.join(data, 'admin');
  const basePath = path.join(admin, 'baselines', '26.3');
  fs.mkdirSync(admin, { mode: 0o700 });
  fs.mkdirSync(path.join(basePath, 'config'), { recursive: true, mode: 0o700 });
  fs.copyFileSync(options, path.join(basePath, 'options.txt'));
  const enrolled = path.join(basePath, 'config', 'example.json');
  const tomlFile = path.join(basePath, 'config', 'sample.toml');
  fs.copyFileSync(config, enrolled);
  fs.writeFileSync(tomlFile, 'enabled = true\n');
  fs.writeFileSync(path.join(basePath, 'config', 'unlisted.json'), '{}');
  const privateFile = path.join(game, 'accounts.json');
  fs.writeFileSync(privateFile, 'not a config');
  fs.symlinkSync(privateFile, path.join(basePath, 'config', 'blocked.json'));
  const sock = net.createServer();
  await new Promise(resolve => sock.listen(0, '127.0.0.1', resolve));
  const port = sock.address().port;
  await new Promise(resolve => sock.close(resolve));
  const host = `http://127.0.0.1:${port}`;
  const password = randomBytes(18).toString('hex');
  const env = { ...process.env, PORT: String(port), DASH_DATA: data, HMC_HOME: home, MC_GDIR: gameStub, MC_LOGS: logStub, DASHBOARD_PASSWORD: password, MC_GAME_VERSION: '26.3', DASH_BIND: '127.0.0.1', MC_ADMIN_WORKSPACE: 'staging', MC_ADMIN_ORIGIN: host, MC_ADMIN_CONFIG_ALLOWLIST: 'config/example.json;config/sample.toml;config/blocked.json' };
  const child = spawn(process.execPath, ['server.js'], { cwd: repo, env, stdio: 'ignore' });
  t.after(async () => {
    if (child.exitCode === null) await new Promise(resolve => { child.once('exit', resolve); child.kill(); });
    fs.rmSync(root, { recursive: true, force: true });
  });
  let ready;
  for (let n = 0; n < 120 && !ready; n++) {
    try { ready = (await fetch(host + '/api/health')).ok; } catch {}
    if (!ready) await new Promise(resolve => setTimeout(resolve, 25));
  }
  assert.ok(ready, 'dashboard up');
  let cookie;
  async function request(route, method = 'GET', body, { status = 200, intent = '1', origin = host, filename } = {}) {
    const response = await fetch(host + route, {
      method, headers: {
        ...(cookie ? { Cookie: cookie } : {}), Origin: origin, 'X-MC-Admin': intent,
        ...(filename ? { 'X-MC-Filename': filename, 'Content-Type': 'application/octet-stream' } : { 'Content-Type': 'application/json' }),
      }, body: filename ? body : body === undefined ? undefined : JSON.stringify(body),
    });
    const content = await response.json();
    assert.equal(response.status, status, route + ' ' + JSON.stringify(content));
    if (route.startsWith('/api/admin')) assert.equal(response.headers.get('cache-control'), 'no-store');
    return { ...content, cookie: response.headers.get('set-cookie')?.split(';')[0] };
  }
  const base = '/api/admin';
  await request(base, 'GET', undefined, { status: 401 });
  cookie = (await request('/api/login', 'POST', { password })).cookie;
  const init = await request(base);
  assert.equal(init.gameVersion, '26.3');
  await request('/api/session', 'GET', undefined, { status: 404 });
  await request('/api/connect', 'POST', { host: 'localhost' }, { status: 404 });
  assert.equal(fs.existsSync(path.join(home, '.mch-accounts')), false);
  assert.equal(init.selected, null);
  assert.ok(init.pinned.some(x => x.id === 'fabric-api'));
  const upload = (bytes, filename, status = 201) => request(base + '/mods', 'POST', bytes, { filename, status });
  await request(base + '/profiles', 'POST', { name: 'Off origin', mods: [] }, { status: 403, origin: 'https://example.invalid' });
  await request(base + '/profiles', 'POST', { name: 'No intent', mods: [] }, { status: 403, intent: '0' });
  await upload(Buffer.from('not an archive'), 'broken.jar', 422);
  await upload(jar('fabric-api'), 'override.jar', 409);
  await upload(jar('server_fixture', 'server'), 'server-only.jar', 422);
  const added = await upload(jar('fixture_mod'), 'local-lighting.jar');
  await upload(jar('fixture_mod'), 'other-name.jar', 409);
  assert.equal((await request(base)).selected, null);
  assert.deepEqual(fs.readdirSync(path.join(game, 'mods')), []);
  assert.equal(fs.statSync(path.join(data, 'admin', 'jars', `${added.hash}.jar`)).mode & 0o777, 0o600);
  const saved = await request(base + '/profiles', 'POST', { name: 'Offline QA', mods: [added.hash] }, { status: 201 });
  await request(base + '/selection', 'PUT', { id: saved.id, revision: saved.revision });
  await request(base + '/mods/' + added.hash, 'PUT', { archived: true }, { status: 409 });
  assert.equal(fs.existsSync(path.join(admin, 'releases')), false, 'selection publishes nothing');
  assert.deepEqual(fs.readdirSync(path.join(game, 'mods')), []);
  const empty = await request(base + '/profiles/' + saved.id, 'PUT', { name: 'Offline QA', mods: [], revision: saved.revision });
  await request(base + '/profiles/' + saved.id, 'PUT', { name: 'Stale', mods: [], revision: saved.revision }, { status: 409 });
  const selectedPreview = await request(base + '/bundle-preview');
  assert.equal(selectedPreview.manifest.archives[0].hash, added.hash, 'editing a saved profile does not silently change a selected snapshot');
  assert.notEqual(empty.revision, saved.revision);
  const diff = { revision: '', baseRevision: '', text: '' };
  const opening = await request(base + '/config/options.txt');
  const configUpdate = (file, view, text, status = 200) => request(base + '/config/' + encodeURIComponent(file), 'PUT', { ...diff, revision: view.revision, baseRevision: view.baseRevision, text }, { status });
  await configUpdate('options.txt', opening, 'maxFps:200\ngamma:0.8\n', 422);
  const staged = await configUpdate('options.txt', opening, 'maxFps:10\ngamma:0.8\n');
  assert.equal(fs.readFileSync(options, 'utf8'), 'maxFps:10\ngamma:0.5\n');
  await configUpdate('options.txt', opening, 'maxFps:10\ngamma:0.9\n', 409);
  const sample = 'config/example.json';
  const existing = await request(base + '/config/' + encodeURIComponent(sample));
  await configUpdate(sample, existing, '{bad}', 422);
  await configUpdate(sample, existing, '{"color":"grey"}\n');
  const preview = await request(base + '/bundle-preview');
  assert.equal(preview.manifest.configs.length, 2);
  assert.equal(preview.manifest.archives[0].hash, added.hash);
  assert.equal((await request(base)).approved, null);
  const approve = (fingerprint, supplied, status = 201) => request(base + '/approve', 'POST', { fingerprint, password: supplied }, { status });
  await approve(preview.fingerprint, 'not the dashboard password', 403);
  await approve(selectedPreview.fingerprint, password, 409);
  fs.writeFileSync(enrolled, '{"color":"black"}\n');
  await approve(preview.fingerprint, password, 409);
  assert.equal((await request(base)).approved, null);
  assert.equal(fs.existsSync(path.join(admin, 'releases')), false, 'stale second config does not publish even a partial generation');
  assert.equal(fs.readFileSync(config, 'utf8'), '{"color":"white"}\n');
  fs.copyFileSync(config, enrolled);
  const approved = await approve(preview.fingerprint, password);
  assert.equal(approved.fingerprint, preview.fingerprint);
  assert.equal((await approve(preview.fingerprint, password)).id, approved.id, 'same exact approval is idempotent');
  assert.deepEqual(fs.readdirSync(path.join(game, 'mods')), []);
  assert.equal(fs.readFileSync(options, 'utf8'), 'maxFps:10\ngamma:0.5\n');
  assert.equal(fs.readFileSync(config, 'utf8'), '{"color":"white"}\n');
  const runner = path.join(root, 'runner'), bundle = path.join(admin, 'releases', approved.id);
  fs.mkdirSync(runner, { mode: 0o700 });
  const isolatedBundle = path.join(root, 'approved-copy');
  fs.cpSync(bundle, isolatedBundle, { recursive: true });
  const importBundle = (where, target, gameVersion = '26.3') => spawnSync('python3', ['-I', 'mods/admin-import.py', '--overlay-only', '--bundle', where, '--runner-versions', target, '--id', approved.id, '--fingerprint', preview.fingerprint, '--game-version', gameVersion], { cwd: repo, encoding: 'utf8' });
  assert.equal(importBundle(isolatedBundle, runner, '1.21.11').status, 1);
  assert.deepEqual(fs.readdirSync(runner), []);
  const imported = importBundle(isolatedBundle, runner);
  assert.equal(imported.status, 0, imported.stderr);
  assert.equal(fs.readFileSync(path.join(runner, approved.id, 'options.txt'), 'utf8'), 'maxFps:10\ngamma:0.8\n');
  assert.equal(fs.readFileSync(path.join(runner, approved.id, 'config', 'example.json'), 'utf8'), '{"color":"grey"}\n');
  assert.deepEqual(fs.readdirSync(path.join(runner, approved.id, 'overlay-mods')), [added.hash + '.jar']);
  assert.equal(importBundle(isolatedBundle, runner).status, 1, 'an import never replaces a prepared game directory');
  const incomplete = path.join(root, 'incomplete');
  fs.mkdirSync(incomplete);
  const otherConfig = require('node:crypto').createHash('sha256').update('options.txt').digest('hex') + '.txt';
  fs.unlinkSync(path.join(isolatedBundle, 'configs', otherConfig));
  assert.equal(importBundle(isolatedBundle, incomplete).status, 1, 'an incomplete import fails');
  assert.deepEqual(fs.readdirSync(incomplete), [], 'failure cannot publish part of an isolated game folder');
  assert.equal(fs.readFileSync(path.join(runner, approved.id, 'options.txt'), 'utf8'), 'maxFps:10\ngamma:0.8\n');
  const applied = await request(base + '/config/options.txt');
  assert.equal(applied.approved, true);
  assert.equal(applied.revision, staged.revision);
  const restored = await request(base + '/config/options.txt/restore', 'POST', { revision: applied.revision, baseRevision: applied.baseRevision });
  assert.equal(restored.text, 'maxFps:10\ngamma:0.5\n');
  assert.equal(restored.approved, false);
  await request(base + '/config/options.txt/discard', 'POST', { revision: restored.revision, baseRevision: restored.baseRevision });
  assert.equal((await request(base + '/config/options.txt')).draft, false);
  assert.equal((await request(base)).approved.id, approved.id, 'restoring drafts does not rewrite approved generations');
  await request(base + '/selection', 'PUT', { id: empty.id, revision: empty.revision });
  await request(base + '/mods/' + added.hash, 'PUT', { archived: true });
  await request(base + '/mods/' + added.hash, 'PUT', { archived: false });
  await request(base + '/config/config%2Fblocked.json', 'GET', undefined, { status: 404 });
  await request(base + '/config/config%2Funlisted.json', 'GET', undefined, { status: 404 });
  await request(base + '/config/accounts.json', 'GET', undefined, { status: 404 });
  const toml = await request(base + '/config/config%2Fsample.toml');
  await configUpdate('config/sample.toml', toml, '[unclosed\n', 422);
  assert.equal(fs.readFileSync(privateFile, 'utf8'), 'not a config');
});

async function stageFixture(t, extraEnv = {}, nodeArgs = []) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'mch-boundary-'));
  const paths = Object.fromEntries(['DASH_DATA', 'HMC_HOME', 'MC_GDIR', 'MC_LOGS'].map(name => {
    const p = path.join(root, name); fs.mkdirSync(p, { mode: 0o700 }); return [name, p];
  }));
  const sock = net.createServer();
  await new Promise(resolve => sock.listen(0, '127.0.0.1', resolve));
  const port = sock.address().port;
  await new Promise(resolve => sock.close(resolve));
  const url = `http://127.0.0.1:${port}`;
  const password = randomBytes(18).toString('hex');
  const env = { ...process.env, ...paths, PORT: String(port), DASH_BIND: '127.0.0.1', MC_ADMIN_WORKSPACE: 'staging', MC_ADMIN_ORIGIN: url, MC_GAME_VERSION: '26.3', DASHBOARD_PASSWORD: password };
  const result = { root, paths, env, port, url, password };
  for (const key of Object.keys(extraEnv)) env[key] = typeof extraEnv[key] === 'function' ? extraEnv[key](result) : extraEnv[key];
  const options = nodeArgs.map(arg => typeof arg === 'function' ? arg(result) : arg);
  const child = spawn(process.execPath, [...options, 'server.js'], { cwd: repo, env, stdio: ['ignore', 'ignore', 'pipe'] });
  let errors = '';
  child.stderr.on('data', chunk => { errors += chunk; });
  t.after(async () => {
    if (child.exitCode === null) await new Promise(resolve => { child.once('exit', resolve); child.kill(); });
    fs.rmSync(root, { recursive: true, force: true });
  });
  await eventually(async () => {
    if (child.exitCode !== null) throw new Error(errors);
    try { return (await fetch(url + '/api/health')).ok; } catch { return false; }
  }, 'staging server ready');
  const login = await fetch(url + '/api/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ password }) });
  assert.equal(login.status, 200);
  return { ...result, cookie: login.headers.get('set-cookie').split(';')[0] };
}
async function eventually(fn, label, ms = 3000) {
  const deadline = Date.now() + ms;
  while (Date.now() < deadline) {
    if (await fn()) return;
    await new Promise(resolve => setTimeout(resolve, 25));
  }
  assert.fail(label);
}

test('ordinary entrypoint refuses staging and the standalone service never polls adjacent game media', async t => {
  const fixture = await stageFixture(t, {
    MC_LAUNCH_READY: ({ root }) => { const p = path.join(root, 'unrelated-ready'); fs.writeFileSync(p, 'benign adjacent fixture'); return p; },
    TEST_CAMERA_LOG: ({ root }) => path.join(root, 'camera.log'),
  }, ['--require', ({ root }) => {
    const script = path.join(root, 'watch-media.cjs');
    fs.writeFileSync(script, `const fs = require('node:fs');
const original = fs.existsSync;
fs.existsSync = p => { if (String(p) === process.env.MC_LAUNCH_READY) fs.appendFileSync(process.env.TEST_CAMERA_LOG, 'read marker\\n'); return original(p); };
const cp = require('node:child_process'), execute = cp.execFile;
cp.execFile = (...args) => { if ((args[1] || []).some(x => String(x).endsWith('camera-capture.py'))) fs.appendFileSync(process.env.TEST_CAMERA_LOG, 'ran camera\\n'); return execute.apply(cp,args); };
`);
    return script;
  }]);
  const { root, env, paths, url, cookie } = fixture;
  const entry = spawnSync('bash', ['entrypoint.sh'], { cwd: repo, env, encoding: 'utf8', timeout: 1000 });
  assert.equal(entry.status, 2, entry.stderr);
  assert.match(entry.stderr, /game entrypoint is disabled/);
  for (const route of ['/api/session', '/api/logs', '/api/camera']) assert.equal((await fetch(url + route, { headers: { Cookie: cookie } })).status, 404);
  const startWith = updates => spawnSync(process.execPath, ['server.js'], { cwd: repo, env: { ...env, ...updates, PORT: '39147' }, encoding: 'utf8', timeout: 1000 });
  assert.match(startWith({ DASH_BIND: '0.0.0.0' }).stderr, /explicit loopback/);
  assert.match(startWith({ MC_LOGS: '' }).stderr, /explicit private/);
  const legacy = path.join(root, 'legacy-dashboard'); fs.mkdirSync(legacy, { mode: 0o700 });
  const original = path.join(legacy, 'dashboard-sessions.json'); fs.writeFileSync(original, '{}', { mode: 0o600 });
  assert.match(startWith({ DASH_DATA: legacy }).stderr, /Refusing to adopt existing dashboard/);
  assert.deepEqual(fs.readdirSync(legacy), ['dashboard-sessions.json']);
  const fresh = path.join(root, 'no-password'); fs.mkdirSync(fresh, { mode: 0o700 });
  assert.match(startWith({ DASH_DATA: fresh, DASHBOARD_PASSWORD: '' }).stderr, /Seed a private dashboard password/);
  assert.equal(fs.existsSync(path.join(fresh, 'dashboard-password.hash')), false);
  const nonEmpty = path.join(root, 'with-existing-game'); fs.mkdirSync(nonEmpty, { mode: 0o700 });
  fs.writeFileSync(path.join(nonEmpty, 'options.txt'), 'fixture');
  assert.match(startWith({ MC_GDIR: nonEmpty }).stderr, /paths must be empty/);
  // Wait past the normal 5-second camera interval; a stage probe must not read its marker.
  await new Promise(resolve => setTimeout(resolve, 5200));
  assert.equal(fs.existsSync(env.TEST_CAMERA_LOG), false);
  for (const key of ['HMC_HOME', 'MC_LOGS', 'MC_GDIR']) assert.deepEqual(fs.readdirSync(paths[key]), []);
});

test('canceled uploads occupy both scratch slots until benign metadata inspection finishes', async t => {
  const fixture = await stageFixture(t, {
    PATH: ({ root }) => {
      const bin = path.join(root, 'bin'); fs.mkdirSync(bin);
      fs.writeFileSync(path.join(bin, 'python3'), `#!/usr/bin/python3
import os, pathlib, sys, time
root = pathlib.Path(os.environ['DASH_DATA']).parent
(root / ('scan-' + str(os.getpid()))).touch()
limit = time.monotonic() + 4.0
while not (root / 'finish-inspection').exists() and time.monotonic() < limit:
    time.sleep(0.025)
os.execv('/usr/bin/python3', ['/usr/bin/python3', *sys.argv[1:]])
`, { mode: 0o700 });
      return bin + path.delimiter + process.env.PATH;
    },
  });
  const { root, env, url, cookie } = fixture;
  const send = (id, signal) => fetch(url + '/api/admin/mods', {
    method: 'POST', signal,
    headers: { Cookie: cookie, Origin: url, 'X-MC-Admin': '1', 'X-MC-Filename': id + '.jar', 'Content-Type': 'application/octet-stream' },
    body: jar(id),
  });
  const first = new AbortController(), second = new AbortController();
  const uploads = [send('fixture_alpha', first.signal).catch(error => error.name), send('fixture_beta', second.signal).catch(error => error.name)];
  const running = () => fs.readdirSync(root).filter(name => name.startsWith('scan-'));
  await eventually(() => running().length === 2, 'both real workers started');
  const scratch = path.join(env.DASH_DATA, 'admin', 'jars');
  const occupied = () => fs.readdirSync(scratch).filter(name => name.startsWith('.inspection-')).length;
  assert.equal(occupied(), 2);
  first.abort(); second.abort();
  assert.deepEqual(await Promise.all(uploads), ['AbortError', 'AbortError']);
  const blocked = await send('fixture_gamma');
  assert.equal(blocked.status, 429);
  assert.equal(running().length, 2);
  assert.equal(occupied(), 2);
  fs.writeFileSync(path.join(root, 'finish-inspection'), 'done');
  await eventually(() => occupied() === 0, 'scratch cleared only after workers ended');
  const list = await fetch(url + '/api/admin', { headers: { Cookie: cookie } });
  assert.deepEqual((await list.json()).mods, [], 'canceled uploads were not added to the catalog');
  assert.equal((await send('fixture_delta')).status, 201);
  assert.equal(occupied(), 0);
});
