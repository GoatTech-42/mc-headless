'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const net = require('net');
const { spawn } = require('child_process');
const { randomBytes } = require('crypto');

const delay = (ms) => new Promise(resolve => setTimeout(resolve, ms));
const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aA0sAAAAASUVORK5CYII=', 'base64');
test('media is authenticated and belongs to the current Minecraft launch', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'session-media-'));
  const fixtureCode = path.join(root, 'app');
  const game = path.join(root, 'game');
  const ready = path.join(root, 'ready');
  const log = path.join(game, 'logs', 'latest.log');
  const repo = path.join(__dirname, '..');
  fs.mkdirSync(path.dirname(log), { recursive: true });
  fs.mkdirSync(fixtureCode);
  fs.copyFileSync(path.join(repo, 'server.js'), path.join(fixtureCode, 'server.js'));
  fs.copyFileSync(path.join(repo, 'accounts.js'), path.join(fixtureCode, 'accounts.js'));
  fs.symlinkSync(path.join(repo, 'node_modules'), path.join(fixtureCode, 'node_modules'));
  fs.writeFileSync(path.join(fixtureCode, 'camera-capture.py'), `import sys, base64\nsys.stdout.buffer.write(base64.b64decode(${JSON.stringify(png.toString('base64'))}))\n`);
  fs.writeFileSync(log, 'Previous launch, must disappear\n');
  const socket = net.createServer();
  await new Promise(resolve => socket.listen(0, '127.0.0.1', resolve));
  const port = socket.address().port;
  await new Promise(resolve => socket.close(resolve));
  const password = randomBytes(18).toString('hex');
  const dashboard = spawn(process.execPath, ['server.js'], { cwd: fixtureCode, env: {
    ...process.env, PORT: String(port), HMC_HOME: root, DASH_DATA: path.join(root, 'private'),
    MC_GDIR: game, MC_LOGS: root, MC_LAUNCH_READY: ready, DASHBOARD_PASSWORD: password,
  }, stdio: 'ignore' });
  let worker, cookie;
  const url = `http://127.0.0.1:${port}`;
  const fetchPath = (p, opts = {}) => fetch(url + p, { ...opts, headers: { ...opts.headers, ...(cookie ? { Cookie: cookie } : {}) } });
  const eventually = async (fn, tries = 80) => {
    for (let i = 0; i < tries; i++) {
      try { const result = await fn(); if (result) return result; } catch {}
      await delay(100);
    }
    assert.fail('Timed out');
  };
  try {
    await eventually(async () => (await fetchPath('/api/health')).ok);
    assert.equal((await fetchPath('/api/logs')).status, 401);
    assert.equal((await fetchPath('/api/camera')).status, 401);
    assert.equal((await fetchPath('/api/camera/frame?v=1')).status, 401);
    const login = await fetchPath('/api/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ password }) });
    assert.equal(login.status, 200);
    cookie = login.headers.get('set-cookie').split(';')[0];
    assert.equal((await (await fetchPath('/api/camera')).json()).status, 'parked');
    fs.writeFileSync(ready, 'a'.repeat(32));
    worker = spawn('bash', ['-c', 'exec -a test-fixture/.minecraft sleep 30'], { stdio: 'ignore' });
    await delay(100);
    assert.equal((await (await fetchPath('/api/logs')).json()).game, '');
    fs.unlinkSync(log);
    const lines = Array.from({ length: 28 }, (_, n) => `line ${n}`);
    fs.writeFileSync(log, '[00:00:01] [Render thread/INFO]: Joined fixture\n' + lines.join('\n') + '\n');
    const tail = await fetchPath('/api/logs?lines=1000');
    assert.equal(tail.headers.get('cache-control'), 'private, no-store');
    assert.deepEqual((await tail.json()).game.split('\n'), lines.slice(-20));
    const frame = await eventually(async () => {
      const d = await (await fetchPath('/api/camera')).json();
      return d.status === 'live' && d;
    });
    const uri = `/api/camera/frame?v=${frame.capturedAt}`;
    assert.equal((await fetchPath(`/api/camera/frame?v=${frame.capturedAt - 1}`)).status, 404);
    const result = await fetchPath(uri);
    assert.equal(result.headers.get('content-type'), 'image/png');
    assert.equal(result.headers.get('cache-control'), 'private, no-store');
    assert.deepEqual(Buffer.from(await result.arrayBuffer()), png);
    fs.unlinkSync(ready);
    assert.equal((await fetchPath(uri)).status, 404);
    assert.equal((await (await fetchPath('/api/logs')).json()).game, '');
  } finally {
    for (const child of [worker, dashboard]) {
      if (child && child.exitCode === null) await new Promise(resolve => { child.once('exit', resolve); child.kill(); });
    }
    fs.rmSync(root, { recursive: true, force: true });
  }
});
