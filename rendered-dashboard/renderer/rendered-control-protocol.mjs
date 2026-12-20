import { createServer, request } from 'node:http';
import { isAbsolute, normalize } from 'node:path';

export const RENDERED_ACTIONS = Object.freeze(['start', 'stop', 'start-afk', 'afk-start', 'afk-stop']);
const OPS = new Set(RENDERED_ACTIONS);
const FLOWS = new Set(['idle','waiting-for-world-and-target','already-starting','another-client-active','start-failed','session-unverified','session-changed','stopped-before-arming','already-active','attack-armed','arm-declined','saved-aim-or-world-unconfirmed','afk-start-failed','temporary-renderer-active','migration-unverified']);
const STATUSES = new Set(['Stopped', 'Starting', 'Running', 'Stopping', 'Error']);
const LIMIT = 1024;
const RESPONSE_LIMIT = 80 * 1024;

function reply(response, status, body) {
  response.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store' });
  response.end(JSON.stringify(body));
}

function tinyBody(request, limit) {
  return new Promise((resolve, reject) => {
    const pieces = []; let size = 0;
    request.on('data', chunk => {
      size += chunk.length;
      if (size <= limit) pieces.push(chunk);
    });
    request.on('end', () => size <= limit ? resolve(Buffer.concat(pieces).toString('utf8')) : reject(new Error('Invalid request size')));
    request.on('error', reject);
    request.on('aborted', () => reject(new Error('Aborted request')));
  });
}

export function renderStatus(raw) {
  if (!raw || !STATUSES.has(raw.status) || !Number.isSafeInteger(raw.sampledAt)) return null;
  const inWorld = raw.status === 'Running' && raw.inWorld === true;
  const active = inWorld && raw.afk?.active === true;
  return {
    engine: 'rendered', status: raw.status, sampledAt: raw.sampledAt, inWorld,
    cameraReady: inWorld && raw.cameraReady === true,
    afk: { active, ready: inWorld && raw.afk?.ready === true, ...(FLOWS.has(raw.afk?.flow) ? {flow:raw.afk.flow} : {}) },
  };
}

export function createRenderedControlServer(engine) {
  let busy = false;
  const server = createServer({ maxHeaderSize: 4096, requestTimeout: 2000, headersTimeout: 1500 }, async (incoming, response) => {
    // Listener must be a private AF_UNIX socket; TCP listeners are never accepted.
    if (incoming.socket.remoteAddress || !['/v1/session','/v1/telemetry'].includes(incoming.url)) return reply(response,404,{error:'Unknown local route.'});
    if (incoming.url === '/v1/telemetry') {
      if(incoming.method!=='GET') return reply(response,405,{error:'Unsupported method.'});
      try {
        const frame=await engine.status();
        return reply(response,200,{radar:frame.radar??null,donutBalance:frame.donutBalance??null});
      } catch { return reply(response,503,{error:'Rendered telemetry unavailable.'}); }
    }
    if (incoming.method === 'GET') {
      try {
        const state = renderStatus(await engine.status());
        return state ? reply(response,200,state) : reply(response,503,{error:'Renderer status unavailable.'});
      } catch { return reply(response,503,{error:'Renderer status unavailable.'}); }
    }
    if (incoming.method !== 'POST') return reply(response,405,{error:'Unsupported method.'});
    let data;
    try { data = JSON.parse(await tinyBody(incoming,LIMIT)); } catch { return reply(response,400,{error:'Invalid rendered action.'}); }
    if (!data || Array.isArray(data) || Object.keys(data).length !== 1 || !OPS.has(data.action)) return reply(response,400,{error:'Invalid rendered action.'});
    if (busy) return reply(response,409,{error:'A rendered operation is already pending.'});
    busy = true;
    try {
      // No profile names, file paths, free-form commands, or environment variables are passed through.
      const result = await engine.action(data.action);
      if (result === false) return reply(response,409,{error:'Rendered action not permitted in this state.'});
      return reply(response,200,{accepted:true});
    } catch { return reply(response,503,{error:'Rendered action failed.'}); }
    finally { busy = false; }
  });
  return server;
}

export async function askRendered(socketPath, action, telemetry = false) {
  if (typeof socketPath !== 'string' || !isAbsolute(socketPath) || normalize(socketPath) !== socketPath ||
      socketPath.length >= 104 || (action !== undefined && !OPS.has(action))) throw new Error('Invalid rendered control configuration.');
  return new Promise((resolve,reject) => {
    const outbound = action === undefined ? undefined : JSON.stringify({action});
    const connection = request({ socketPath, path:telemetry?'/v1/telemetry':'/v1/session', method:outbound ? 'POST' : 'GET', timeout:outbound?9000:2500,
      ...(outbound ? {headers:{'content-type':'application/json','content-length':Buffer.byteLength(outbound)}} : {}) }, async response => {
      let result;
      try { result=JSON.parse(await tinyBody(response,RESPONSE_LIMIT)); } catch { reject(new Error('Renderer response was invalid.')); return; }
      if (response.statusCode !== 200) return reject(new Error(result?.error || 'Renderer request failed.'));
      if (outbound) return result?.accepted === true ? resolve({accepted:true}) : reject(new Error('Renderer did not accept this action.'));
      if (telemetry) return resolve({radar:result?.radar??null,donutBalance:result?.donutBalance??null});
      const status=renderStatus(result);
      return status ? resolve(status) : reject(new Error('Renderer status was invalid.'));
    });
    connection.once('timeout',()=>connection.destroy(new Error('Renderer request timed out.')));
    connection.once('error',reject);
    connection.end(outbound);
  });
}
