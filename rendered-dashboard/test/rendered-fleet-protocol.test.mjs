import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { createFleetClient } from '../rendered-fleet-protocol.mjs';

test('fleet client routes typed requests over the owner socket and rejects error replies', { skip: process.platform === 'win32' }, async t => {
  const dir = await mkdtemp(join(tmpdir(), 'fleet-protocol-'));
  const socket = join(dir, 'fleet.sock');
  const seen = [];
  const server = createServer((request, response) => {
    const chunks = [];
    request.on('data', chunk => chunks.push(chunk));
    request.on('end', () => {
      const body = chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : null;
      seen.push([request.method, request.url, body]);
      response.setHeader('content-type', 'application/json');
      if (request.url === '/v1/fleet/remove') {
        response.statusCode = 409;
        response.end(JSON.stringify({ error: 'The primary slot cannot be removed.' }));
      } else {
        response.end(JSON.stringify({ ok: true }));
      }
    });
  });
  server.listen(socket);
  await once(server, 'listening');
  t.after(async () => { await new Promise(resolve => server.close(resolve)); await rm(dir, { recursive: true, force: true }); });
  const client = createFleetClient(socket);
  assert.deepEqual(await client.action('newacct', 'start-afk'), { ok: true });
  assert.deepEqual(await client.chat('newacct', { message: 'hello' }), { ok: true });
  assert.deepEqual(await client.proxy('newacct', 'socks5://127.0.0.1:1080'), { ok: true });
  await assert.rejects(client.remove('x3xa'), /primary slot cannot be removed/);
  assert.deepEqual(seen, [
    ['POST', '/v1/fleet/action', { slot: 'newacct', action: 'start-afk' }],
    ['POST', '/v1/fleet/chat', { slot: 'newacct', message: 'hello' }],
    ['POST', '/v1/fleet/proxy', { slot: 'newacct', proxy: 'socks5://127.0.0.1:1080' }],
    ['POST', '/v1/fleet/remove', { slot: 'x3xa' }],
  ]);
});
