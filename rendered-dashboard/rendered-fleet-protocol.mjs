import { request } from 'node:http';
import { isAbsolute, normalize } from 'node:path';

const RESPONSE_LIMIT = 512 * 1024;

function call(socketPath, method, path, payload) {
  if (typeof socketPath !== 'string' || !isAbsolute(socketPath) || normalize(socketPath) !== socketPath || socketPath.length >= 104) {
    return Promise.reject(new Error('Invalid fleet socket.'));
  }
  const body = payload === undefined ? undefined : JSON.stringify(payload);
  return new Promise((resolve, reject) => {
    const stream = request({
      socketPath, path, method: method || 'GET', timeout: 6000,
      headers: body === undefined ? undefined : { 'content-type': 'application/json', 'content-length': Buffer.byteLength(body) },
    }, response => {
      const chunks = []; let size = 0;
      response.on('data', chunk => {
        size += chunk.length;
        if (size > RESPONSE_LIMIT) { stream.destroy(new Error('Fleet response is too large.')); return; }
        chunks.push(chunk);
      });
      response.on('end', () => {
        let data;
        try { data = JSON.parse(Buffer.concat(chunks).toString('utf8')); }
        catch { reject(new Error('Fleet response was not JSON.')); return; }
        if (response.statusCode !== 200 || data?.error) reject(new Error(data?.error || 'Fleet request failed.'));
        else resolve(data);
      });
      response.on('error', reject);
    });
    stream.once('timeout', () => stream.destroy(new Error('Fleet request timed out.')));
    stream.once('error', reject);
    stream.end(body);
  });
}

export function createFleetClient(socketPath) {
  return {
    status: () => call(socketPath, 'GET', '/v1/fleet/status'),
    action: (slot, action) => call(socketPath, 'POST', '/v1/fleet/action', { slot, action }),
    telemetry: slot => call(socketPath, 'GET', `/v1/fleet/telemetry?slot=${encodeURIComponent(slot)}`),
    chat: (slot, data) => data === undefined
      ? call(socketPath, 'GET', `/v1/fleet/chat?slot=${encodeURIComponent(slot)}`)
      : call(socketPath, 'POST', '/v1/fleet/chat', { slot, ...data }),
    loginStart: () => call(socketPath, 'POST', '/v1/fleet/login', { action: 'start' }),
    loginStatus: () => call(socketPath, 'GET', '/v1/fleet/login'),
    loginCancel: () => call(socketPath, 'POST', '/v1/fleet/login', { action: 'cancel' }),
    remove: slot => call(socketPath, 'POST', '/v1/fleet/remove', { slot }),
    server: (slot, address) => call(socketPath, 'POST', '/v1/fleet/server', { slot, address }),
    joinAfk: (slot, enabled) => call(socketPath, 'POST', '/v1/fleet/join-afk', { slot, enabled }),
    proxy: (slot, value) => call(socketPath, 'POST', '/v1/fleet/proxy', { slot, proxy: value }),
  };
}
