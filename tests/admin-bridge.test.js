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

async function ready(fn, label) {
  for (let n = 0; n < 100; n++) {
    try { if (await fn()) return; } catch {}
    await new Promise(resolve => setTimeout(resolve, 25));
  }
  assert.fail(label);
}
function fixtureJar(id, requirement) {
  const item = { schemaVersion: 1, id, name: 'Local fixture', version: '1.0.0', environment: 'client', depends: { minecraft: requirement } };
  const output = spawnSync('python3', ['-I', '-c', `import io, sys, zipfile
f = io.BytesIO()
with zipfile.ZipFile(f, 'w') as z: z.writestr('fabric.mod.json', sys.argv[1])
sys.stdout.buffer.write(f.getvalue())`, JSON.stringify(item)]);
  assert.equal(output.status, 0);
  return output.stdout;
}

test('one signed-in dashboard uses the isolated drafts worker, independently for both supported runtimes', async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'mch-bridge-')), children = [];
  t.after(async () => {
    for (const cp of children.reverse()) if (cp.exitCode === null) await new Promise(resolve => { cp.once('exit', resolve); cp.kill(); });
    fs.rmSync(root, { recursive: true, force: true });
  });
  const workerData = path.join(root, 'worker'), socketDir = path.join(root, 'socket');
  fs.mkdirSync(workerData, { mode: 0o700 }); fs.mkdirSync(socketDir, { mode: 0o750 });
  const socketFile = path.join(socketDir, 'drafts.sock');
  const start = (name, env) => {
    const cp = spawn(process.execPath, [name], { cwd: repo, env, stdio: 'ignore' });
    children.push(cp); return cp;
  };
  start('admin-worker.js', { ...process.env, MC_ADMIN_DATA: workerData, MC_ADMIN_SOCKET: socketFile, MC_ADMIN_CONFIG_ALLOWLIST_26_3: 'config/lighting.json', MC_ADMIN_CONFIG_ALLOWLIST_1_21_11: 'config/old-hud.toml' });
  await ready(() => (fs.lstatSync(socketFile).mode & 0o777) === 0o660, 'worker socket ready');
  async function dashboard(version, suffix = version) {
    const home = path.join(root, 'home-' + suffix), game = path.join(root, 'game-' + suffix), data = path.join(root, 'dash-' + suffix), log = path.join(root, 'log-' + suffix);
    for (const dir of [home, game, data, log, path.join(game,'minescript')]) fs.mkdirSync(dir);
    const script = path.join(game, 'minescript', 'private-synthetic.py');
    const note = '# synthetic fixture, never run\n';
    fs.writeFileSync(script, note);
    const existing = path.join(game, 'mods'); fs.mkdirSync(existing);
    const legacyJar = fixtureJar('preserve_existing', version);
    fs.writeFileSync(path.join(existing, 'my-old-mod.jar'), legacyJar);
    const mineConfig = path.join(game, 'minescript', 'config.txt');
    fs.writeFileSync(mineConfig, '# old fixture options\n');

    fs.writeFileSync(path.join(home, 'launch-version'), 'fabric:' + version);
    const sock = net.createServer();
    await new Promise(resolve => sock.listen(0, '127.0.0.1', resolve));
    const port = sock.address().port;
    await new Promise(resolve => sock.close(resolve));
    const origin = `http://127.0.0.1:${port}`, password = randomBytes(18).toString('hex');
    start('server.js', { ...process.env, MC_ADMIN_WORKSPACE: '', MC_GAME_VERSION: version, MC_ADMIN_SOCKET: socketFile, MC_ADMIN_ORIGIN: origin, PORT: String(port), DASH_BIND: '127.0.0.1', HMC_HOME: home, MC_GDIR: game, MC_LOGS: log, DASH_DATA: data, DASHBOARD_PASSWORD: password });
    await ready(async () => (await fetch(origin + '/api/health')).ok, 'dashboard ready');
    const front = (suffix, options) => fetch(origin + suffix, options);
    const frontHtml = await (await front('/')).text();
    assert.equal((await front('/admin-dashboard.html')).status, 404);
    assert.equal((await front('/api/admin')).status, version === 'other' ? 404 : 401);
    const login = await front('/api/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ password }) });
    assert.equal(login.status, 200);
    const cookie = login.headers.get('set-cookie').split(';')[0];
    const auth = await (await front('/api/auth-check', { headers: { Cookie: cookie } })).json();
    assert.equal(auth.workspace, version === 'other' ? undefined : 'drafts');
    const send = (suffix, method = 'GET', body, opts = {}) => {
      const headers = { Cookie: cookie, Origin: opts.origin ?? origin, 'X-MC-Admin': opts.intent ?? '1' };
      if (opts.file) { headers['Content-Type'] = 'application/octet-stream'; headers['X-MC-Filename'] = opts.file; }
      else if (body !== undefined) headers['Content-Type'] = 'application/json';
      if (opts.version) headers['X-MC-Version'] = opts.version;
      return front('/api/admin' + suffix, { method, headers, body: opts.file ? body : body === undefined ? undefined : JSON.stringify(body) });
    };
    assert.ok((await front('/api/session', { headers: { Cookie: cookie } })).ok, 'the existing game dashboard API still works');
    return { frontHtml, send, front, cookie, script, note, legacyJar, existing, mineConfig };
  }
  const modern = await dashboard('26.3'), old = await dashboard('1.21.11'), disabled = await dashboard('other');
  assert.match(modern.frontHtml, /Mods &amp; profiles/);
  assert.equal(modern.frontHtml, old.frontHtml, 'both versions use the same dashboard');
  assert.equal(disabled.frontHtml, fs.readFileSync(path.join(repo, 'public/index.html'), 'utf8'), 'unsupported/no integration uses the untouched legacy page');
  const mods = '/mods', draftName = 'config%2Flighting.json';
  const a = await (await modern.send('', 'GET', undefined, { version: '1.21.11' })).json();
  assert.equal(a.gameVersion, '26.3', 'browser-provided version is not trusted');
  assert.ok(a.pinned.some(row => row.id === 'minescript' && row.file === 'minescript-fabric-26.3-5.1.jar'));
  const b = await (await old.send('')).json();
  assert.equal(b.gameVersion, '1.21.11');
  assert.deepEqual(b.legacyProfile, { id: 'legacy-1.21.11', name: '1.21.11 AFK', gameVersion: '1.21.11', readOnly: true });
  assert.equal(a.legacyProfile, null);
  assert.deepEqual((await (await modern.send('/1.21.11')).json()).legacyProfile, b.legacyProfile);
  assert.equal((await (await modern.front('/api/status')).json()).version, 'fabric:26.3', 'editing another version never changes the launcher request');
  assert.equal((await modern.send('/selection', 'PUT', { id: b.legacyProfile.id })).status, 404);

  assert.ok(b.pinned.some(row => row.id === 'minescript' && row.file === 'minescript-fabric-1.21.11-5.1.jar'));
  assert.equal((await modern.send('/approve', 'POST', { fingerprint: 'none' })).status, 404);
  assert.equal((await modern.send('/bundle-preview')).status, 404);
  assert.equal((await modern.send(mods, 'POST', fixtureJar('local_test', '26.3'), { file: 'local-test.jar', origin: 'https://elsewhere.invalid' })).status, 403);
  assert.equal((await modern.send(mods, 'POST', fixtureJar('local_test', '26.3'), { file: 'local-test.jar', intent: '' })).status, 403);
  assert.equal((await modern.send(mods, 'POST', fixtureJar('local_test', '1.21.11'), { file: 'local-test.jar' })).status, 422);
  assert.equal((await modern.send(mods, 'POST', fixtureJar('local_test', '>=26.3 <26.4'), { file: 'local-test.jar' })).status, 201);
  assert.equal((await old.send(mods, 'POST', fixtureJar('local_test', '26.3'), { file: 'local-test.jar' })).status, 422);
  assert.equal((await old.send(mods, 'POST', fixtureJar('local_test', ['26.3', '1.21.x']), { file: 'local-test.jar' })).status, 201);
  const modernArchive = (await (await modern.send('')).json()).mods[0];
  const oldArchive = (await (await old.send('')).json()).mods[0];
  assert.notEqual(modernArchive.hash, oldArchive.hash);
  assert.equal((await old.send('/profiles', 'POST', { name: 'Profiles cannot mix', mods: [modernArchive.hash] })).status, 409);
  const profileResponse = await modern.send('/profiles', 'POST', { name: 'Offline fixture', mods: [modernArchive.hash] });
  assert.equal(profileResponse.status, 201);
  const profile = await profileResponse.json();
  assert.equal((await modern.send('/selection', 'PUT', { id: profile.id, revision: profile.revision })).status, 200);
  assert.deepEqual((await (await old.send('')).json()).profiles, []);
  assert.equal((await old.send('/profiles', 'POST', { name: b.legacyProfile.name, mods: [] })).status, 409);
  const localOld = await (await old.send('/profiles', 'POST', { name: 'Spare draft', mods: [oldArchive.hash] })).json();
  assert.equal((await old.send('/selection', 'PUT', { id: localOld.id, revision: localOld.revision })).status, 200);
  assert.equal((await modern.send('/1.21.11/selection', 'PUT', { id: b.legacyProfile.id })).status, 200);
  const oldState = await (await old.send('')).json();
  assert.equal(oldState.selected, null, 'existing setup is a built-in reference, not a copied or activated profile');
  assert.equal(oldState.profiles[0].name, 'Spare draft');
  const scriptApi = '/scripts/' + localOld.id;
  assert.equal((await old.send('/scripts/legacy-1.21.11')).status, 404);
  assert.equal((await modern.send(scriptApi)).status, 404);
  assert.equal((await old.send(scriptApi, 'POST', { name: 'afk.py', text: '# reserved' })).status, 422);
  const firstScriptResponse = await old.send(scriptApi, 'POST', { name: 'local_note.py', text: '# draft fixture only\n' });
  assert.equal(firstScriptResponse.status, 201);
  const firstScript = await firstScriptResponse.json();
  const scriptPath = scriptApi + '/local_note.py';
  assert.equal((await modern.send('/1.21.11' + scriptPath)).status, 200);
  assert.equal((await modern.send(scriptPath)).status, 404);
  assert.equal((await old.send('/profiles/' + localOld.id, 'DELETE', { revision: localOld.revision })).status, 409);
  assert.equal((await old.send(scriptPath, 'PUT', { revision: 'stale', text: '# wrong revision' })).status, 409);
  const secondScript = await (await old.send(scriptPath, 'PUT', { revision: firstScript.revision, text: '# edited text' })).json();
  const restored = await (await old.send(scriptPath + '/restore', 'POST', { revision: secondScript.revision, restoreRevision: firstScript.revision })).json();
  assert.equal(restored.text, '# draft fixture only\n');
  assert.notEqual(restored.revision, firstScript.revision);
  assert.equal((await old.send(scriptPath + '/execute', 'POST', { revision: restored.revision })).status, 404);
  const versionDraftSnapshot = path.join(workerData, '1.21.11', 'admin', 'script-versions', localOld.id, 'local_note.py.json');
  assert.equal(fs.statSync(versionDraftSnapshot).mode & 0o777, 0o600);
  assert.deepEqual(fs.readdirSync(path.dirname(old.script)).sort(), ['config.txt','private-synthetic.py']);

  assert.deepEqual(oldState.legacyProfile, b.legacyProfile);

  const file = await (await modern.send('/config/' + draftName)).json();
  const saved = await modern.send('/config/' + draftName, 'PUT', { text: '{"enabled":true}', revision: file.revision, baseRevision: file.baseRevision });
  assert.equal(saved.status, 200);
  assert.equal((await (await modern.send('/config/' + draftName)).json()).text, '{"enabled":true}');
  assert.equal((await old.send('/config/' + draftName)).status, 404);
  assert.equal((await modern.send('/config/config%2Fold-hud.toml')).status, 404);
  for (const name of ['26.3', '1.21.11']) {
    const base = path.join(workerData, name, 'admin');
    assert.ok(fs.existsSync(path.join(base, 'catalog.json')));
    assert.equal(fs.existsSync(path.join(base, 'releases')), false);
  }
  assert.deepEqual(fs.readdirSync(workerData).sort(), ['.mch-drafts', '1.21.11', '26.3']);
  assert.equal(fs.readFileSync(modern.script, 'utf8'), modern.note);
  assert.equal(fs.readFileSync(old.script, 'utf8'), old.note);
  assert.deepEqual(fs.readdirSync(old.existing), ['my-old-mod.jar']);
  assert.deepEqual(fs.readFileSync(path.join(old.existing, 'my-old-mod.jar')), old.legacyJar);
  assert.equal(fs.readFileSync(old.mineConfig, 'utf8'), '# old fixture options\n');
  fs.chmodSync(socketFile, 0o666);
  assert.equal((await modern.send('')).status, 503, 'refuse an unsafe socket mode');
  assert.equal((await modern.front('/api/session', { headers: { Cookie: modern.cookie } })).status, 200);
  fs.chmodSync(socketFile, 0o660);
});
