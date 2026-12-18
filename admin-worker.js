'use strict';
const fs = require('node:fs');
const path = require('node:path');
const express = require('express');
const { adminStore, adminRouter } = require('./mod-admin');
const { ADMIN_VERSIONS, INTERNAL_ORIGIN, socketPlace } = require('./admin-bridge');

const uid = process.geteuid?.();
if (!uid) throw new Error('Run the draft worker as a dedicated non-root user');
const data = process.env.MC_ADMIN_DATA;
if (!data || !path.isAbsolute(data) || fs.realpathSync(data) !== data || ['/data', '/app/data', '/data/.minecraft'].includes(data))
  throw new Error('Use a dedicated private draft data directory');
const dir = fs.lstatSync(data);
if (!dir.isDirectory() || dir.uid !== uid || dir.mode & 0o077) throw new Error('Draft data must be private and worker-owned');
const socket = process.env.MC_ADMIN_SOCKET;
const socketDir = socketPlace(socket);
if (socketDir.uid !== uid || socketDir.gid !== process.getegid() || socket === data || socket.startsWith(data + '/') || data.startsWith(path.dirname(socket) + '/'))
  throw new Error('Use a worker-owned socket directory separate from private draft data');
const seal = path.join(data, '.mch-drafts');
try {
  const fd = fs.openSync(seal, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK);
  try {
    const st = fs.fstatSync(fd);
    if (!st.isFile() || st.nlink !== 1 || st.uid !== uid || st.mode & 0o077 || st.size !== 1 || fs.readFileSync(fd, 'utf8') !== '1')
      throw new Error('Not a dedicated draft worker data directory');
  } finally { fs.closeSync(fd); }
} catch (e) {
  if (e.code !== 'ENOENT') throw e;
  if (fs.readdirSync(data).some(name => name !== 'admin')) throw new Error('Refusing to adopt the game or dashboard account data directory');
  fs.writeFileSync(seal, '1', { flag: 'wx', mode: 0o600 });
}
// The socket filesystem permissions are the access boundary. No network listener,
// game path, account modules, dashboard password or session storage are present here.
process.umask(0o077);
const app = express();
app.disable('x-powered-by');
for (const version of ADMIN_VERSIONS) {
  const area = path.join(data, version);
  try { fs.mkdirSync(area, { mode: 0o700 }); } catch (e) { if (e.code !== 'EEXIST') throw e; }
  const areaStat = fs.lstatSync(area);
  if (!areaStat.isDirectory() || areaStat.uid !== uid || areaStat.mode & 0o077) throw new Error('Draft version storage must be private and worker-owned');
  const key = 'MC_ADMIN_CONFIG_ALLOWLIST_' + version.replace(/\./g, '_');
  const allowed = (process.env[key] || '').split(';').map(x => x.trim()).filter(Boolean);
  app.use('/v/' + version + '/api/admin', adminRouter(express, adminStore({ dataDir: area, gameVersion: version, allowlistedConfigs: allowed, referenceLegacy: true }), () => true, null, INTERNAL_ORIGIN, true));
}
app.use((_req, res) => res.status(404).json({ error: 'Draft route not found' }));
const server = app.listen(socket, () => {
  fs.chmodSync(socket, 0o660);
  console.log('Private draft worker listening');
});
function stop() { server.close(() => process.exit(0)); }
process.on('SIGINT', stop);
process.on('SIGTERM', stop);
