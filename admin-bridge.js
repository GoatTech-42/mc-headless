'use strict';
const fs = require('node:fs');
const path = require('node:path');
const http = require('node:http');

const ADMIN_VERSIONS = Object.freeze(['26.3', '1.21.11']);
const INTERNAL_ORIGIN = 'http://mch-admin.local';
const ALLOW = {
  GET: /^\/(?:config\/[^/?#]+|scripts\/[a-f0-9-]{36}(?:\/[a-z0-9_]+\.py)?)?$/,
  POST: /^\/(?:mods|profiles|scripts\/[a-f0-9-]{36}(?:\/[a-z0-9_]+\.py\/restore)?|config\/[^/?#]+\/(?:restore|discard))$/,
  PUT: /^\/(?:mods\/[a-f0-9]{64}|profiles\/[a-f0-9-]{36}|selection|scripts\/[a-f0-9-]{36}\/[a-z0-9_]+\.py|config\/[^/?#]+)$/,
  DELETE: /^\/(?:profiles\/[a-f0-9-]{36}|scripts\/[a-f0-9-]{36}\/[a-z0-9_]+\.py)$/,
};
function ownerOrigin(value) {
  try {
    const url = new URL(value);
    return value === url.origin && (url.protocol === 'https:' || (url.protocol === 'http:' && ['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname)));
  } catch { return false; }
}
function socketPlace(file) {
  if (typeof file !== 'string' || !path.isAbsolute(file) || path.normalize(file) !== file || !file.endsWith('.sock')) throw new Error('Invalid draft worker socket path');
  const dir = path.dirname(file);
  if (fs.realpathSync(dir) !== dir) throw new Error('Draft worker socket directory must be a real path');
  const st = fs.lstatSync(dir);
  if (!st.isDirectory() || st.mode & 0o027) throw new Error('Draft worker socket directory can only be writable by its owner');
  return st;
}
function socketIsReady(file) {
  try {
    const dir = socketPlace(file), st = fs.lstatSync(file);
    return dir.uid !== 0 && st.isSocket() && st.uid === dir.uid && st.gid === dir.gid && (st.mode & 0o777) === 0o660;
  } catch { return false; }
}
function proxyDrafts(file, origin, version, sessionTokenFrom) {
  if (!ADMIN_VERSIONS.includes(version) || !ownerOrigin(origin)) throw new Error('Use an exact HTTPS or loopback MC_ADMIN_ORIGIN');
  return (req, res) => {
    res.set({ 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', 'Cross-Origin-Resource-Policy': 'same-origin' });
    const fail = (status, error) => res.status(status).json({ error });
    if (!sessionTokenFrom(req)) return fail(401, 'Log in first');
    const requested = /^\/(26\.3|1\.21\.11)(\/.*)?$/.exec(req.path);
    const targetVersion = requested?.[1] || version;
    const operation = requested ? requested[2] || '/' : req.path;
    if (req.url !== req.path || !ALLOW[req.method]?.test(operation)) return fail(404, 'Draft route not found');
    if (req.method !== 'GET' && (req.get('X-MC-Admin') !== '1' || req.get('Origin') !== origin ||
         (req.get('Sec-Fetch-Site') && req.get('Sec-Fetch-Site') !== 'same-origin'))) return fail(403, 'Use the admin dashboard to make changes');
    if ((req.get('Content-Encoding') || 'identity').toLowerCase() !== 'identity') return fail(415, 'Compressed request bodies are not supported');
    if (!socketIsReady(file)) return fail(503, 'The private draft worker is unavailable');
    // Forward the declared draft operation only. Never pass cookies, authorization,
    // cross-origin headers, game/account data, or the client's request target host.
    const headers = { Origin: INTERNAL_ORIGIN, 'X-MC-Admin': '1' };
    for (const key of ['content-type', 'content-length', 'x-mc-filename']) {
      const value = req.headers[key];
      if (typeof value === 'string') headers[key] = value;
    }
    const peer = http.request({ socketPath: file, method: req.method, path: '/v/' + targetVersion + '/api/admin' + operation, headers, agent: false }, upstream => {
      if (upstream.statusCode >= 200 && upstream.statusCode <= 599 && (upstream.headers['content-type'] || '').startsWith('application/json')) {
        res.status(upstream.statusCode).type('application/json');
        upstream.on('error', () => res.destroy());
        upstream.pipe(res);
      } else {
        upstream.resume();
        if (!res.headersSent && !res.destroyed) fail(502, 'Invalid response from the private draft worker');
      }
    });
    peer.setTimeout(35_000, () => peer.destroy());
    peer.on('error', () => {
      if (res.destroyed) return;
      if (res.headersSent) res.destroy();
      else fail(503, 'The private draft worker is unavailable');
    });
    req.on('aborted', () => peer.destroy());
    res.on('close', () => { if (!res.writableFinished) peer.destroy(); });
    req.pipe(peer);
  };
}
module.exports = { ADMIN_VERSIONS, INTERNAL_ORIGIN, ownerOrigin, proxyDrafts, socketPlace };
