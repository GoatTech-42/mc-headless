import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { createDashboard } from '../server.mjs';

test('Cosmos protects account and profile routes and blocks dashboard password sign-in', async t => {
  const reservation = createServer().listen(0, '127.0.0.1');
  await once(reservation, 'listening');
  const { port } = reservation.address();
  await new Promise(resolve => reservation.close(resolve));
  const root = await mkdtemp(join(tmpdir(), 'hmc-cosmos-check-'));
  const profiles = { profiles: [{ name: 'fixture', version: 'fabric 1.21.11 0.20.1' }], defaultServer: 'localhost' };
  const origin = new URL('https://fixture.example');
  const proof = 'test-only-route-proof';
  let called;
  const accounts = {
    stateFor(session) { return { status: session ? 'Ready' : 'Sign-in needed' }; },
    clients: [], startup() {}, close() {},
    clientOptions() { return profiles; },
    action(body, session) { called = { body, session }; },
  };
  const app = await createDashboard({ config: { bind: '127.0.0.1', port }, dataDir: root, accounts,
    cosmos: { origin, user: 'fixture-user', proof: Buffer.from(proof) } });
  await app.start();
  t.after(async () => { await app.close(); await rm(root, { recursive: true, force: true }); });
  const gateway = { 'x-cosmos-user': 'fixture-user', 'x-mch-cosmos-proof': proof };
  const base = `http://127.0.0.1:${port}`;
  const post = (route, value, headers) => fetch(base + route, { method: 'POST',
    headers: { 'content-type': 'application/json', origin: origin.origin, ...headers }, body: JSON.stringify(value) });
  assert.equal((await fetch(`${base}/api/client-options`)).status, 403);
  assert.equal((await fetch(`${base}/api/client-options`, { headers: gateway })).status, 401);
  const state = await fetch(`${base}/api/state`, { headers: gateway });
  assert.equal(state.status, 200);
  assert.equal((await state.json()).host.authMode, 'cosmos');
  const setCookie = state.headers.get('set-cookie');
  assert.match(setCookie, /^__Host-hmc_session=.*;.*HttpOnly; SameSite=Strict; Secure/);
  const headers = { ...gateway, cookie: setCookie.split(';')[0] };
  assert.deepEqual(await (await fetch(`${base}/api/client-options`, { headers })).json(), profiles);
  assert.equal((await post('/api/login', { password: 'ignored' }, headers)).status, 403);
  assert.equal((await post('/api/account', { action: 'login' }, { ...headers, origin: 'https://other.example' })).status, 403);
  assert.equal((await post('/api/account', { action: 'login' }, headers)).status, 200);
  assert.equal(called.body.action, 'login');
  assert.ok(called.session);
});
