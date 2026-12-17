'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');
const net = require('node:net');
const { randomBytes } = require('node:crypto');

test('authenticated script library isolates inert drafts and allows a private CRUD round-trip', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'mc-library-'));
  const instance = path.join(root, 'game');
  const appData = path.join(root, 'dashboard');
  const mods = path.join(instance, 'minescript');
  const drafts = path.join(appData, 'script-drafts');
  fs.mkdirSync(mods, { recursive: true });
  fs.mkdirSync(drafts, { recursive: true });
  fs.writeFileSync(path.join(mods, 'afk.py'), '# installed fixture\n');
  fs.writeFileSync(path.join(root, 'private.txt'), 'fixture outside library');
  fs.symlinkSync(path.join(root, 'private.txt'), path.join(mods, 'grinder.py'));
  fs.symlinkSync(path.join(root, 'private.txt'), path.join(drafts, 'linked.py'));
  fs.writeFileSync(path.join(mods, 'private_helper.py'), '# internal fixture');
  const sock = net.createServer();
  await new Promise(resolve => sock.listen(0, '127.0.0.1', resolve));
  const port = sock.address().port;
  await new Promise(resolve => sock.close(resolve));
  const origin = `http://127.0.0.1:${port}`;
  const env = { ...process.env, PORT: String(port), DASH_DATA: appData, HMC_HOME: root, MC_GDIR: instance, MC_LOGS: root, DASHBOARD_PASSWORD: '' };
  let child, cookie;
  const start = async () => {
    child = spawn(process.execPath, ['server.js'], { cwd: path.join(__dirname, '..'), env, stdio: 'ignore' });
    for (let i = 0; i < 100; i++) {
      try { if ((await fetch(origin + '/api/health')).ok) return; } catch {}
      await new Promise(resolve => setTimeout(resolve, 25));
    }
    assert.fail('dashboard did not start');
  };
  const stop = async () => {
    if (!child || child.exitCode !== null) return;
    await new Promise(resolve => { child.once('exit', resolve); child.kill(); });
  };
  const send = (route, method = 'GET', body, opts = {}) => fetch(origin + route, {
    method,
    headers: { ...(opts.noAuth || !cookie ? {} : { Cookie: cookie }), ...(!opts.noIntent ? { 'X-MC-Script-Library': '1' } : {}), Origin: opts.origin || origin, ...(body === undefined ? {} : { 'Content-Type': 'application/json' }) },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const base = '/api/script-library';
  const fixture = { name: 'note.py', source: '# </textarea><img src=x onerror=alert(1)>\nprint("fixture text, never executed")\n' };
  try {
    await start();
    assert.equal((await send(base)).status, 401);
    assert.equal((await send(base + '/drafts', 'POST', fixture)).status, 401);
    const password = randomBytes(18).toString('hex');
    assert.equal((await send('/api/setup', 'POST', { password })).status, 200);
    const login = await send('/api/login', 'POST', { password });
    assert.equal(login.status, 200);
    cookie = login.headers.get('set-cookie').split(';')[0];
    const list = await send(base);
    assert.equal(list.headers.get('cache-control'), 'no-store');
    assert.deepEqual(await list.json(), { installed: ['afk.py'], drafts: [] });
    assert.equal((await send(base + '/installed/grinder.py')).status, 404);
    assert.equal((await send(base + '/installed/private_helper.py')).status, 404);
    assert.equal((await send(base + '/drafts/linked.py')).status, 404);
    assert.equal((await send(base + '/drafts/linked.py', 'DELETE')).status, 404);
    assert.equal((await send(base + '/installed/%2e%2e%2fprivate.txt')).status, 404);
    const view = await send(base + '/installed/afk.py');
    const prior = await view.json();
    assert.equal(prior.source, '# installed fixture\n');
    assert.match(prior.revision, /^[a-f0-9]{64}$/);
    const edit = { source: '# edited while stopped\n', revision: prior.revision };
    assert.equal((await send(base + '/installed/afk.py', 'PUT', edit, { noIntent: true })).status, 403);
    assert.equal((await send(base + '/installed/afk.py', 'PUT', edit, { origin: 'https://cross-origin.invalid' })).status, 403);
    assert.equal((await send(base + '/installed/grinder.py', 'PUT', edit)).status, 404);
    assert.equal((await send(base + '/installed/afk.py', 'PUT', { ...edit, source: 'for syntax' })).status, 400);
    const replacement = await send(base + '/installed/afk.py', 'PUT', edit);
    assert.equal(replacement.status, 200);
    assert.equal((await replacement.json()).effective, 'next-start');
    assert.equal((await send(base + '/installed/afk.py', 'PUT', edit)).status, 409);
    assert.equal((await send(base + '/installed/afk.py', 'DELETE')).status, 404);
    for (const name of ['../evil.py', 'foo/bar.py', '.hidden.py', 'shell.sh', 'hello.PY', 'x.py\0']) {
      assert.equal((await send(base + '/drafts', 'POST', { ...fixture, name })).status, 400, name);
    }
    assert.equal((await send(base + '/drafts', 'POST', { ...fixture, name: 'afk.py' })).status, 409);
    assert.equal((await send(base + '/drafts', 'POST', { ...fixture, source: 'x'.repeat(32769) })).status, 413);
    assert.equal((await send(base + '/drafts', 'POST', { ...fixture, source: '\ud800' })).status, 400);
    assert.equal((await send(base + '/drafts', 'POST', fixture, { noIntent: true })).status, 403);
    assert.equal((await send(base + '/drafts', 'POST', fixture, { origin: 'https://cross-origin.invalid' })).status, 403);
    const create = await send(base + '/drafts', 'POST', fixture);
    assert.equal(create.status, 201);
    const first = await create.json();
    assert.equal((await send(base + '/drafts', 'POST', fixture)).status, 409);
    assert.equal((await send(base + '/drafts', 'POST', { ...fixture, name: 'linked.py' })).status, 409);
    assert.equal(fs.existsSync(path.join(mods, 'note.py')), false);
    assert.equal(fs.statSync(path.join(drafts, 'note.py')).mode & 0o777, 0o600);
    assert.equal((await (await send(base + '/drafts/note.py')).json()).source, fixture.source);
    const update = await send(base + '/drafts/note.py', 'PUT', { source: '# revised\n', revision: first.revision });
    assert.equal(update.status, 200);
    assert.equal((await send(base + '/drafts/note.py', 'PUT', { source: '# stale\n', revision: first.revision })).status, 409);
    await stop(); await start();
    assert.deepEqual(await (await send(base)).json(), { installed: ['afk.py'], drafts: ['note.py'] });
    assert.equal((await (await send(base + '/drafts/note.py')).json()).source, '# revised\n');
    assert.equal((await send(base + '/drafts/note.py', 'DELETE', undefined, { noAuth: true })).status, 401);
    assert.equal((await send(base + '/drafts/note.py', 'DELETE')).status, 204);
    assert.equal((await send(base + '/drafts/note.py')).status, 404);
    assert.equal(fs.readFileSync(path.join(mods, 'afk.py'), 'utf8'), edit.source);
    assert.equal(fs.readFileSync(path.join(root, 'private.txt'), 'utf8'), 'fixture outside library');
    assert.equal(fs.existsSync(path.join(mods, 'config.txt')), false);
    fs.renameSync(drafts, path.join(root, 'old-drafts'));
    fs.symlinkSync(mods, drafts);
    assert.equal((await send(base + '/drafts', 'POST', fixture)).status, 500);
    assert.equal(fs.existsSync(path.join(mods, 'note.py')), false);
  } finally {
    await stop();
    fs.rmSync(root, { recursive: true, force: true });
  }
});
