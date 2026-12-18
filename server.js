'use strict';
const fs = require('fs');
const path = require('path');
const express = require('express');
const { Accounts } = require('./accounts');

const staging = process.env.MC_ADMIN_WORKSPACE === 'staging';
const adminOrigin = process.env.MC_ADMIN_ORIGIN;
const adminGameVersion = process.env.MC_GAME_VERSION || '26.3';
const draftBridge = !staging && ['26.3', '1.21.11'].includes(adminGameVersion) && process.env.MC_ADMIN_SOCKET ? require('./admin-bridge') : null;
const integratedDrafts = !!draftBridge?.ownerOrigin(adminOrigin);
const DASH_BIND = process.env.DASH_BIND || '0.0.0.0';
function verifyStagingStartup() {
  let origin;
  try { origin = new URL(adminOrigin); } catch {}
  const loopback = ['127.0.0.1', 'localhost', '[::1]'];
  if (!['127.0.0.1', '::1'].includes(DASH_BIND) || !origin || origin.origin !== adminOrigin ||
      (origin.protocol !== 'https:' && !(origin.protocol === 'http:' && loopback.includes(origin.hostname))))
    throw new Error('Staging requires an explicit loopback DASH_BIND and an exact HTTPS or loopback MC_ADMIN_ORIGIN');
  const uid = process.geteuid?.();
  if (!uid) throw new Error('Run staging as a dedicated non-root user');
  const roots = ['DASH_DATA', 'HMC_HOME', 'MC_GDIR', 'MC_LOGS'].map(name => {
    const dir = process.env[name];
    if (!dir || !path.isAbsolute(dir) || fs.realpathSync(dir) !== dir ||
        ['/data', '/data/.minecraft', '/data/logs', '/app/data'].includes(dir))
      throw new Error('Staging requires explicit private real directories');
    const info = fs.lstatSync(dir);
    if (!info.isDirectory() || info.uid !== uid || info.mode & 0o077) throw new Error('Staging directories must be private and owned by the staging user');
    return dir;
  });
  if (roots.some((r, i) => roots.some((other, j) => i !== j && (r === other || r.startsWith(other + path.sep))))) throw new Error('Staging roots must be separate');
  for (const root of roots.slice(1)) if (fs.readdirSync(root).length) throw new Error('Staging game, log and launcher paths must be empty');
  const [data] = roots;
  const marker = path.join(data, '.mch-staging');
  const stamp = 'mc-headless-staging-v1\n';
  let fd;
  try {
    fd = fs.openSync(marker, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK);
    const file = fs.fstatSync(fd);
    if (!file.isFile() || file.nlink !== 1 || file.uid !== uid || file.mode & 0o077 || file.size !== Buffer.byteLength(stamp) || fs.readFileSync(fd, 'utf8') !== stamp)
      throw new Error('Dashboard storage is not a dedicated staging workspace');
  } catch (e) {
    if (e.code !== 'ENOENT') throw e;
    if (fs.readdirSync(data).some(name => name !== 'admin')) throw new Error('Refusing to adopt existing dashboard account or session storage');
    fs.writeFileSync(marker, stamp, { mode: 0o600, flag: 'wx' });
  } finally { if (fd !== undefined) fs.closeSync(fd); }
}
if (staging) verifyStagingStartup();

const PORT = Number(process.env.PORT) || 3000;
const HMC_HOME = process.env.HMC_HOME || '/data';
const LOGS = process.env.MC_LOGS || '/data/logs';
const GDIR = process.env.MC_GDIR || '/data/.minecraft';
// Version evidence: entrypoint.sh writes the launcher version it resolved to this file
// just before launching. The dashboard never hardcodes a version. The file records what
// was *requested* at launch time; it can be stale (e.g. left from an earlier boot), so
// it is reported as evidence with its timestamp, not as proof the game is running.
const VERSION_FILE = path.join(HMC_HOME, 'launch-version');
function readVersionEvidence() {
  try {
    const v = fs.readFileSync(VERSION_FILE, 'utf8').trim();
    if (!v) return { version: 'unknown', source: 'none', note: 'version file empty' };
    const at = fs.statSync(VERSION_FILE).mtime.toISOString();
    return { version: v, source: 'entrypoint-launch-file', writtenAt: at,
      note: 'launcher version requested at last boot; may be stale, not proof the game is running' };
  } catch (e) {
    if (e && e.code !== 'ENOENT') return { version: 'unknown', source: 'none', note: 'launch-version file unreadable' };
    return { version: 'unknown', source: 'none', note: 'no launch-version file (dashboard standalone or game not launched)' };
  }
}
const SERVER_TARGET = path.join(HMC_HOME, 'server.target');
const HMC_CMD = path.join(HMC_HOME, 'hmc-cmd.log');

const DATA_DIR = process.env.DASH_DATA || '/app/data';
const TOKEN_FILE = path.join(DATA_DIR, 'dashboard-token');
function loadDashToken() {
  try {
    fs.mkdirSync(DATA_DIR, { recursive: true });
    if (fs.existsSync(TOKEN_FILE)) {
      const t = fs.readFileSync(TOKEN_FILE, 'utf8').trim();
      if (t.length >= 16) return t;
    }
    const t = require('crypto').randomBytes(24).toString('hex');
    fs.writeFileSync(TOKEN_FILE, t + '\n', { mode: 0o600 });
    console.log('dashboard token generated at ' + TOKEN_FILE);
    return t;
  } catch (e) { console.error('token load failed', e); return ''; }
}
const DASH_TOKEN = loadDashToken();

const app = express();

// Static frontend (dir may not exist yet).
const pub = path.join(__dirname, 'public');
if (staging || integratedDrafts) app.get('/', (_req, res) => res.set('Cache-Control', 'no-store').sendFile(path.join(pub, 'admin-dashboard.html')));
app.get('/admin-dashboard.html', (_req, res) => res.sendStatus(404));
if (fs.existsSync(pub)) app.use((req,res,next)=>{ if(req.path==='/'||req.path.endsWith('.html')) res.setHeader('Cache-Control','no-store'); next(); }, express.static(pub));

// Password login with brute-force protection. Public: health, status,
// auth-check, login/logout. Everything else under /api needs a
// session cookie. DASH_TOKEN survives ONLY as the shared secret on the
// pulse revival endpoints (service-to-service) - it no longer logs anyone in.
const PASSWORD_HASH_FILE = path.join(DATA_DIR, 'dashboard-password.hash');
const SESSIONS_FILE = path.join(DATA_DIR, 'dashboard-sessions.json');
const LOGIN_GUARD_FILE = path.join(DATA_DIR, 'dashboard-login-guard.json');
const SESSION_TTL_MS = 30 * 24 * 3600 * 1000;
const MAX_LOGIN_FAILS = 5;
const LOGIN_LOCKOUT_MS = 15 * 60 * 1000;

function hashDashboardPassword(pw) {
  const salt = require('crypto').randomBytes(16).toString('hex');
  return `${salt}$${require('crypto').scryptSync(pw, salt, 32).toString('hex')}`;
}
function loadPasswordHash() {
  try {
    const t = fs.readFileSync(PASSWORD_HASH_FILE, 'utf8').trim();
    if (/^[0-9a-f]{32}\$[0-9a-f]{64}$/.test(t)) return t;
  } catch {}
  // One-time seed from env (set it, restart, unset it). Never logged.
  const pw = process.env.DASHBOARD_PASSWORD || '';
  if (pw.length >= (staging ? 12 : 8)) {
    const h = hashDashboardPassword(pw);
    try {
      fs.mkdirSync(DATA_DIR, { recursive: true });
      fs.writeFileSync(PASSWORD_HASH_FILE, h + '\n', { mode: 0o600 });
      console.log('dashboard password hash seeded at ' + PASSWORD_HASH_FILE);
      return h;
    } catch (e) { console.error('password seed failed', e); }
  }
  console.error('dashboard password NOT set - set DASHBOARD_PASSWORD once or write ' + PASSWORD_HASH_FILE);
  return '';
}
function verifyDashboardPassword(pw, stored) {
  const parts = (stored || '').split('$');
  if (parts.length !== 2 || !pw) return false;
  const cand = require('crypto').scryptSync(pw, parts[0], 32);
  const want = Buffer.from(parts[1], 'hex');
  return cand.length === want.length && require('crypto').timingSafeEqual(cand, want);
}
let DASH_PASSWORD_HASH = loadPasswordHash();
if (staging && !DASH_PASSWORD_HASH) throw new Error('Seed a private dashboard password of at least 12 characters before starting staging');

function readJsonFile(p, dflt) { try { return JSON.parse(fs.readFileSync(p, 'utf8')); } catch { return dflt; } }
function writeJsonFile(p, v) { try { fs.writeFileSync(p, JSON.stringify(v), { mode: 0o600 }); } catch (e) { console.error(e); } }
function clientIp(req) {
  // Behind Cloudflare: CF-Connecting-IP is set by the edge; otherwise use the LAST xff hop
  // (the one our own proxy appended), never the client-controlled first entry.
  const cf = (req.headers['cf-connecting-ip'] || '').trim();
  if (cf) return cf;
  const hops = (req.headers['x-forwarded-for'] || '').split(',').map((x) => x.trim()).filter(Boolean);
  return hops[hops.length - 1] || req.socket.remoteAddress || 'unknown';
}
function sessionTokenFrom(req) {
  const m = /(?:^|;\s*)mch_session=([0-9a-f]{64})/.exec(req.headers.cookie || '');
  if (!m) return null;
  const sessions = readJsonFile(SESSIONS_FILE, {});
  const exp = sessions[m[1]];
  if (!exp) return null;
  if (Date.now() > exp) { delete sessions[m[1]]; writeJsonFile(SESSIONS_FILE, sessions); return null; }
  return m[1];
}

function safeEq(a, b) { const x = Buffer.from(a), y = Buffer.from(b); return x.length === y.length && require('crypto').timingSafeEqual(x, y); }
const PUBLIC_API = new Set(['/api/health', '/api/status', '/api/auth-check']);

const adminConfigs = (process.env.MC_ADMIN_CONFIG_ALLOWLIST || '').split(';').map(x => x.trim()).filter(Boolean);
if (staging) {
  const { adminStore, adminRouter } = require('./mod-admin');
  app.use('/api/admin', adminRouter(express, adminStore({ dataDir: DATA_DIR, gameDir: GDIR, gameVersion: adminGameVersion, allowlistedConfigs: adminConfigs }), sessionTokenFrom,
    password => !!DASH_PASSWORD_HASH && verifyDashboardPassword(password, DASH_PASSWORD_HASH), adminOrigin));
} else if (integratedDrafts) {
  app.use('/api/admin', draftBridge.proxyDrafts(process.env.MC_ADMIN_SOCKET, adminOrigin, adminGameVersion, sessionTokenFrom));
} else if (draftBridge) console.error('Private draft worker disabled: configure the exact owner origin');
app.use('/api/admin', (_req, res) => res.set('Cache-Control', 'no-store').status(404).json({ error: 'Admin tools are not configured for this Minecraft version' }));
app.use(express.json());

app.post('/api/login', async (req, res) => {
  const ip = clientIp(req);
  const now = Date.now();
  const guard = readJsonFile(LOGIN_GUARD_FILE, {});
  for (const [k, v] of Object.entries(guard)) if (!v || (v.locked_until || 0) < now - LOGIN_LOCKOUT_MS) { if (!v || !v.fails) delete guard[k]; }
  const g = guard[ip] || { fails: 0, locked_until: 0 };
  if (g.locked_until && now < g.locked_until) {
    return res.status(429).json({ error: 'locked out', retry_after_sec: Math.ceil((g.locked_until - now) / 1000) });
  }
  // Reserve the attempt BEFORE verifying (no await between read and write), so parallel
  // guesses cannot all pass the lock check. Success clears it.
  g.fails = (g.fails || 0) + 1;
  if (g.fails >= MAX_LOGIN_FAILS) { g.locked_until = now + LOGIN_LOCKOUT_MS; g.fails = 0; console.warn(`dashboard login: ${ip} LOCKED OUT for 15m`); }
  guard[ip] = g;
  const keys = Object.keys(guard);
  if (keys.length > 500) for (const k of keys.slice(0, keys.length - 500)) delete guard[k];
  writeJsonFile(LOGIN_GUARD_FILE, guard);
  const pw = typeof req.body?.password === 'string' ? req.body.password : '';
  const okPw = !!DASH_PASSWORD_HASH && verifyDashboardPassword(pw, DASH_PASSWORD_HASH);
  if (!okPw) {
    await new Promise((r) => setTimeout(r, 800 + Math.floor(Math.random() * 700)));
    return bad(res, 401, 'wrong password');
  }
  const g2 = readJsonFile(LOGIN_GUARD_FILE, {});
  delete g2[ip];
  writeJsonFile(LOGIN_GUARD_FILE, g2);
  const token = require('crypto').randomBytes(32).toString('hex');
  const sessions = readJsonFile(SESSIONS_FILE, {});
  for (const [t, exp] of Object.entries(sessions)) if (now > exp) delete sessions[t];
  sessions[token] = now + SESSION_TTL_MS;
  writeJsonFile(SESSIONS_FILE, sessions);
  const secure = (req.headers['x-forwarded-proto'] || '').includes('https') ? '; Secure' : '';
  res.setHeader('Set-Cookie', `mch_session=${token}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${Math.floor(SESSION_TTL_MS / 1000)}${secure}`);
  console.log(`dashboard login: ${ip} logged in`);
  res.json({ ok: true });
});

app.post('/api/logout', (req, res) => {
  const tok = sessionTokenFrom(req);
  if (tok) { const s = readJsonFile(SESSIONS_FILE, {}); delete s[tok]; writeJsonFile(SESSIONS_FILE, s); }
  res.setHeader('Set-Cookie', 'mch_session=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0');
  res.json({ ok: true });
});

// First-run setup only. Keep a fresh instance private until it is configured.
app.post('/api/setup', (req, res) => {
  if (DASH_PASSWORD_HASH || fs.existsSync(PASSWORD_HASH_FILE))
    return bad(res, 403, 'already configured');
  const pw = typeof req.body?.password === 'string' ? req.body.password : '';
  if (pw.length < 12 || pw.length > 256)
    return bad(res, 400, 'Use a password between 12 and 256 characters');
  try {
    fs.mkdirSync(DATA_DIR, { recursive: true });
    const hash = hashDashboardPassword(pw);
    fs.writeFileSync(PASSWORD_HASH_FILE, hash + '\n', { mode: 0o600, flag: 'wx' });
    DASH_PASSWORD_HASH = hash;
    console.log('dashboard password configured');
    res.json({ ok: true });
  } catch (e) {
    if (e.code === 'EEXIST') return bad(res, 403, 'already configured');
    console.error('dashboard setup failed', e.code);
    bad(res, 500, 'Could not save password');
  }
});

app.get('/api/auth-check', (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  res.json({ authed: !!sessionTokenFrom(req), configured: !!DASH_PASSWORD_HASH, ...(staging ? { workspace: 'staging' } : integratedDrafts ? { workspace: 'drafts', gameVersion: adminGameVersion } : {}) });
});

app.use((req, res, next) => {
  if (!req.path.startsWith('/api/')) return next();
  if (req.method === 'GET' && PUBLIC_API.has(req.path)) return next();
  if (req.path === '/api/login' || req.path === '/api/logout') return next();
  if (staging) return bad(res, 404, 'Game and account controls are not available in staging');
  if (sessionTokenFrom(req)) return next();
  // service-to-service only: pulse's revival trigger uses the shared token
  if (req.path === '/api/revive-key' && DASH_TOKEN && safeEq(req.headers.authorization || '', `Bearer ${DASH_TOKEN}`)) return next();
  bad(res, 401, 'auth required');
});

// --- helpers ---
function tail(file, lines = 200) {
  try {
    const d = fs.readFileSync(file, 'utf8');
    return d.split('\n').filter(Boolean).slice(-lines).join('\n');
  } catch (e) {
    if (e.code === 'ENOENT') return '';
    throw e;
  }
}

// Detect HeadlessMC/Minecraft process via /proc (graceful off-Linux).
function isRunning() {
  try {
    for (const pid of fs.readdirSync('/proc')) {
      if (!/^\d+$/.test(pid)) continue;
      try {
        const cmd = fs.readFileSync(`/proc/${pid}/cmdline`, 'utf8').replace(/\0/g, ' ');
        if (cmd.includes('headlessmc') || cmd.includes('.minecraft')) return true;
      } catch {}
    }
  } catch {}
  return false;
}

function appendCmd(line) {
  fs.mkdirSync(LOGS, { recursive: true });
  fs.appendFileSync(path.join(LOGS, 'dashboard-commands.log'), line + '\n');
}

// Best-effort live command into the running game (HMC reads hmc-cmd.log via stdin).
function hmc(line) {
  const connecting = line.startsWith('connect ');
  if (connecting && connectIssue()) return false;
  try {
    fs.appendFileSync(HMC_CMD, line + '\n');
    if (connecting) connectGuardUntil = Date.now() + 30_000;
    return true;
  } catch { return false; }
}

function bad(res, status, error) {
  res.status(status).json({ error });
}

// Parse host:port from server.target; fall back to default server.
function readTarget() {
  try {
    const raw = fs.readFileSync(SERVER_TARGET, 'utf8').trim();
    const m = raw.match(/^([A-Za-z0-9.-]+):(\d+)$/);
    if (m) return { host: m[1], port: Number(m[2]), target: raw };
  } catch {}
  return { host: 'donutsmp.net', port: 25565, target: 'donutsmp.net:25565' };
}

// --- routes ---
app.get('/api/health', (_req, res) => {
  const ev = staging ? { version: adminGameVersion, source: 'workspace-config', note: 'isolated staging; no game running here' } : readVersionEvidence();
  res.json({ status: 'ok', mc: ev.version, mcSource: ev.source, mcWrittenAt: ev.writtenAt || null, mcNote: ev.note, port: PORT });
});

app.get('/api/status', (_req, res) => {
  if (staging) return res.json({ running: false, loginPending: false, version: adminGameVersion, versionSource: 'workspace-config', workspace: 'staging' });
  const ev = readVersionEvidence();
  const loginPending = !accounts.active;
  res.json({
    running: isRunning(),
    loginPending,
    version: ev.version,
    versionSource: ev.source,
    versionWrittenAt: ev.writtenAt || null,
    versionNote: ev.note,
  });
});

// Timestamp boundary for this dashboard process; join boundaries come from the game log.
const transitionAt = Date.now();
// What the game is observably doing. A stopped process always wins over old log lines.
// The WHOLE latest.log is scanned (a join marker can scroll out of any tail window) and the
// result is cached by mtime+size. joinIdx = line index of the last join marker: telemetry and
// script heartbeats only count when they appear AFTER it, which binds them to the current
// join/world even across a spontaneous Disconnecting -> Joined (no reuse of an old world's data).
// Lifecycle log records only: a line must carry the logger prefix "[HH:MM:SS] [Thread/LEVEL]: " and the
// lifecycle text must START the message. Chat ("[CHAT] <name> ..."), and our own TELEMETRY/SCRIPTBEAT
// payload lines, never count, so player text or an inventory item name cannot fake a join/disconnect.
// Evidence (public decompiled client source, 1.21.11; NOT verified for the launched 26.3): "Connecting to {host}, {port}" (ConnectScreen) and "Stopping!" (Minecraft.stop) are client-grounded.
// UNGROUNDED / BLOCKED: the join patterns ("Joined", "logged in with entity id", "Loaded N advancements") and "Disconnecting"/"Stopping worker threads" are not evidenced as client log lines; kept as in 6d6a874, no new config required.
const LOG_PREFIX = /^\[[^\]]*\] \[[^\]]*\/(?:INFO|WARN|ERROR)\](?: \[(?!CHAT\])[^\]]*\])?: /;
function lifecycleMessage(l) {
  const p = LOG_PREFIX.exec(l);
  if (!p) return null;
  const m = l.slice(p[0].length);
  if (m.startsWith('[CHAT]') || m.startsWith('TELEMETRY ') || m.startsWith('SCRIPTBEAT ')) return null;
  return m;
}
let gameCache = { key: '', info: null };
function gameInfo() {
  if (!isRunning()) return { game: 'stopped', lines: [], joinIdx: -1 };
  const file = path.join(GDIR, 'logs', 'latest.log');
  let st;
  try { st = fs.statSync(file); } catch { return { game: 'menu', lines: [], joinIdx: -1 }; }
  const key = `${st.dev}:${st.ino}:${st.mtimeMs}:${st.size}`;
  if (gameCache.key === key && gameCache.info) return gameCache.info;
  let lines = [];
  try { lines = fs.readFileSync(file, 'utf8').split('\n'); } catch {}
  let game = 'menu', joinIdx = -1;
  lines.forEach((l, i) => {
    const m = lifecycleMessage(l);
    if (m === null) return;
    if (/^(?:[\w.]+(?:\[[^\]]*\])? logged in with entity id|Joined\b|Loaded \d+ advancements)/.test(m)) { game = 'in-world'; joinIdx = i; }
    else if (/^Connecting to /.test(m)) { game = 'connecting'; joinIdx = -1; }
    else if (/^(?:Disconnecting|Stopping worker threads|Stopping!)/.test(m)) { game = 'menu'; joinIdx = -1; }
  });
  gameCache = { key, info: { game, lines, joinIdx } };
  return gameCache.info;
}
function observedGame() { return gameInfo().game; }
// Last JSON payload for `marker` that appears after the current join boundary.
// null = none after the join, undefined = present but not parseable.
function currentJoinJson(info, marker, accept) {
  for (let i = info.lines.length - 1; i > info.joinIdx; i--) {
    const l = info.lines[i];
    const at = l.indexOf(marker + ' ');
    if (at < 0) continue;
    let o; try { o = JSON.parse(l.slice(at + marker.length + 1).trim()); } catch { return undefined; }
    if (accept && !accept(o)) continue;
    return o;
  }
  return null;
}

app.get('/api/login-code', (_req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  const code = accounts.flow.state === 'waiting' ? accounts.flow.code : null;
  if (!code) return bad(res, 404, 'No pending login code');
  res.json(code);
});

app.post('/api/chat', (req, res) => {
  const msg = typeof req.body?.msg === 'string' ? req.body.msg.trim() : '';
  if (!msg) return bad(res, 400, 'msg required');
  if (msg.length > 256) return bad(res, 400, 'msg max 256 chars');
  if (/[\r\n\0]/.test(msg)) return bad(res, 400, 'msg must be one line');
  appendCmd(`msg ${msg}`);
  hmc(`msg ${msg}`);
  res.json({ ok: true });
});

const SCRIPT_ALLOW = new Set(['afk', 'grinder', 'telemetry']);
const AFK_GROUP = ['afk', 'grinder']; // only one AFK-style script autoruns at a time
app.post('/api/script', (req, res) => {
  const name = typeof req.body?.name === 'string' ? req.body.name.trim() : '';
  const action = req.body?.action === undefined ? 'start' : req.body.action;
  if (action !== 'start' && action !== 'stop')
    return bad(res, 400, 'action must be start|stop');
  if (!SCRIPT_ALLOW.has(name)) return bad(res, 400, 'script not allowed');

  const cfgPath = path.join(GDIR, 'minescript', 'config.txt');
  const autorunLine = `autorun[*]=\\${name}`;
  const legacyLine = `autorun[*]=${name}`;

  if (action === 'start') {
    if (!fs.existsSync(path.join(GDIR, 'minescript', `${name}.py`)))
      return bad(res, 404, 'script not installed');

    // Autorun: jobs end on disconnect, so re-fire on every join via minescript config.
    try {
      if (fs.existsSync(cfgPath)) {
        const txt = fs.readFileSync(cfgPath, 'utf8');
        if (!txt.split('\n').includes(autorunLine)) {
          const sep = txt && !txt.endsWith('\n') ? '\n' : '';
          fs.appendFileSync(cfgPath, sep + autorunLine + '\n');
        }
      } else {
        fs.writeFileSync(cfgPath, `python="/usr/bin/python3"\n${autorunLine}\n`);
      }
    } catch (e) {
      console.error(e);
      return bad(res, 500, 'Failed to write minescript config');
    }

    // AFK-style scripts are mutually exclusive: drop the others' autorun lines.
    if (AFK_GROUP.includes(name)) {
      try {
        const cur = fs.readFileSync(cfgPath, 'utf8').split('\n');
        const keep = cur.filter((l) => !AFK_GROUP.some((o) => o !== name && (l === `autorun[*]=\\${o}` || l === `autorun[*]=${o}`)));
        fs.writeFileSync(cfgPath, keep.join('\n'));
      } catch (e) { console.error(e); }
    }
    appendCmd(`run ${name}`);
    hmc('msg \\' + name);

    // Rejoin only toward an EXPLICIT server.target (never the donutsmp.net default), one pending timer.
    let explicit = null;
    try { const m = fs.readFileSync(SERVER_TARGET, 'utf8').trim().match(/^([A-Za-z0-9.-]+):(\d+)$/); if (m) explicit = { host: m[1], port: Number(m[2]), target: m[0] }; } catch {}
    if (!explicit) return res.json({ ok: true, script: name, action: 'start', rejoin: false, note: 'No server chosen yet; the script runs on your next join.' });
    hmc('disconnect');
    if (global.__rejoinTimer) clearTimeout(global.__rejoinTimer);
    const selected = accounts.active, plan = connectionPlan;
    global.__rejoinTimer = setTimeout(() => {
      global.__rejoinTimer = null;
      if (accounts.active === selected && connectionPlan === plan) hmc(`connect ${explicit.host} ${explicit.port}`);
    }, 8000);
    return res.json({ ok: true, script: name, action: 'start', target: explicit.target });
  }

  // stop: drop the autorun line, then disconnect so the running job dies.
  try {
    if (fs.existsSync(cfgPath)) {
      const txt = fs.readFileSync(cfgPath, 'utf8');
      const lines = txt.split('\n').filter((l) => l !== autorunLine && l !== legacyLine);
      fs.writeFileSync(cfgPath, lines.join('\n'));
    }
  } catch (e) {
    console.error(e);
    return bad(res, 500, 'Failed to write minescript config');
  }
  hmc('disconnect');
  return res.json({ ok: true, script: name, action: 'stop' });
});

const MOVE_ALLOW = new Set(['forward', 'back', 'left', 'right', 'jump', 'sneak', 'stop']);
const MOVE_KEY = {
  forward: 'key w --duration 600',
  back: 'key s --duration 600',
  left: 'key a --duration 600',
  right: 'key d --duration 600',
  jump: 'key space --duration 400',
  sneak: 'key shift --duration 800',
  stop: ['key -release w', 'key -release a', 'key -release s', 'key -release d', 'key -release space', 'key -release shift'],
};
app.post('/api/move', (req, res) => {
  const { dir, yaw, pitch } = req.body || {};
  if (typeof dir === 'string' && dir.trim()) {
    const d = dir.trim();
    if (!MOVE_ALLOW.has(d))
      return bad(res, 400, 'dir must be forward|back|left|right|jump|sneak|stop');
    appendCmd(`move ${d}`);
    const k = MOVE_KEY[d];
    if (Array.isArray(k)) k.forEach((l) => hmc(l));
    else hmc(k);
    return res.json({ ok: true, dir: d });
  }
  if (Number.isFinite(Number(yaw)) && Number.isFinite(Number(pitch))) {
    appendCmd(`orient ${Number(yaw)} ${Number(pitch)}`);
    // No hmc mapping for look: yaw/pitch needs a running supervisor script to stream turns.
    return res.json({ ok: true, yaw: Number(yaw), pitch: Number(pitch) });
  }
  return bad(res, 400, 'Provide dir (forward|back|left|right|jump|sneak|stop) or yaw+pitch');
});

const PRESS_ALLOW = new Set(['sneak', 'attack', 'use']);
// NOTE: mouse0/mouse1 names are unverified against hmc-specifics 2.4.0 — the game console
// will show a rejection if the names are wrong.
const PRESS_KEY = {
  sneak: 'key shift --duration 800',
  attack: 'key mouse0 --duration 500',
  use: 'key mouse1 --duration 500',
};
app.post('/api/press', (req, res) => {
  const key = typeof req.body?.key === 'string' ? req.body.key.trim() : '';
  if (!PRESS_ALLOW.has(key)) return bad(res, 400, 'key must be sneak|attack|use');
  appendCmd(`press ${key}`);
  hmc(PRESS_KEY[key]);
  res.json({ ok: true });
});

// Current Minecraft launch only. The worker publishes its private ready marker
// after the game starts, and Mojang opens a newly created latest.log each launch.
const GAME_LOG = path.join(GDIR, 'logs', 'latest.log');
const DASH_STARTED = Date.now();
const READY_FILE = process.env.MC_LAUNCH_READY || '/run/mcheadless/ready';
function gameLaunchStatus() { return { phase: fs.existsSync(READY_FILE) && isRunning() ? 'running' : 'held' }; }
function currentMinecraftLog() {
  const readyStat = fs.statSync(READY_FILE);
  const ready = fs.readFileSync(READY_FILE, 'utf8').trim();
  const info = fs.statSync(GAME_LOG);
  if (!/^[a-f0-9]{32}$/.test(ready) || !info.isFile() || info.birthtimeMs < Math.max(DASH_STARTED, Math.floor(readyStat.mtimeMs))) return null;
  return { id: `${ready}:${info.dev}:${info.ino}`, dev: info.dev, ino: info.ino };
}
function currentLog() { try { return currentMinecraftLog(); } catch { return null; } }
function latestMinecraftLines(log) {
  const fd = fs.openSync(GAME_LOG, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
  try {
    const st = fs.fstatSync(fd);
    if (!st.isFile() || st.dev !== log.dev || st.ino !== log.ino) return '';
    const start = Math.max(0, st.size - 256 * 1024);
    const buffer = Buffer.alloc(st.size - start);
    const got = fs.readSync(fd, buffer, 0, buffer.length, start);
    const text = buffer.subarray(0, got).toString('utf8');
    const lines = text.split(/\r?\n/);
    if (start) lines.shift(); // avoid displaying the truncated first line
    if (lines.at(-1) === '') lines.pop();
    return lines.slice(-20).join('\n');
  } finally { fs.closeSync(fd); }
}
app.get('/api/logs', async (_req, res) => {
  res.set('Cache-Control', 'private, no-store');
  try {
    const state = gameLaunchStatus();
    const log = state.phase === 'running' && currentLog();
    const game = log ? latestMinecraftLines(log) : '';
    if (log && currentLog()?.id === log.id) return res.json({ game, state: 'running' });
    res.json({ game: '', state: state.phase === 'held' ? 'parked' : 'waiting' });
  } catch { res.status(503).json({ error: 'Minecraft logs unavailable' }); }
});

const CAMERA_PERIOD = 60_000;
const CAPTURE_PATH = path.join(__dirname, 'camera-capture.py');
const CAMERA_STATUSES = { parked: 'parked', waiting: 'waiting', unavailable: 'unavailable', live: 'live' };
let camera = null; // sole snapshot, in memory, never written to disk
let cameraAttempt = 0;
let cameraScope = '';
let cameraBusy = false;
function captureCameraPng() {
  return new Promise((resolve, reject) => require('child_process').execFile(
    'python3', [CAPTURE_PATH, ':99'], { timeout: 5000, maxBuffer: 1024 * 1024, encoding: 'buffer' },
    (error, png) => error || !png.subarray(0, 8).equals(Buffer.from([137,80,78,71,13,10,26,10]))
      ? reject(new Error('Minecraft frame unavailable')) : resolve(png)));
}
async function cameraContext() {
  const state = gameLaunchStatus();
  if (state.phase === 'held') return { status: CAMERA_STATUSES.parked };
  const log = state.phase === 'running' && currentLog();
  const game = log && gameInfo();
  if (!game || game.game !== 'in-world' || game.joinIdx < 0) return { status: CAMERA_STATUSES.waiting };
  return { status: CAMERA_STATUSES.live, id: `${log.id}:${game.joinIdx}:${game.lines[game.joinIdx]}` };
}
async function captureCamera() {
  if (cameraBusy) return;
  cameraBusy = true;
  try {
    const pre = await cameraContext();
    if (pre.status !== CAMERA_STATUSES.live) { camera = null; cameraScope = ''; return; }
    if (pre.id !== cameraScope) { cameraScope = pre.id; camera = null; cameraAttempt = 0; }
    if (Date.now() - cameraAttempt < CAMERA_PERIOD) return;
    cameraAttempt = Date.now();
    const png = await captureCameraPng();
    const post = await cameraContext();
    if (post.id === pre.id) camera = { scope: pre.id, png, at: Date.now() };
  } catch { camera = null; }
  finally { cameraBusy = false; }
}
if (!staging) setInterval(captureCamera, 5000).unref();
async function getCamera() {
  const context = await cameraContext();
  if (context.status !== CAMERA_STATUSES.live) return { status: context.status, frame: null };
  const frame = camera?.scope === context.id && Date.now() - camera.at <= CAMERA_PERIOD + 12_000 ? camera : null;
  return { status: frame ? CAMERA_STATUSES.live : cameraScope === context.id && cameraAttempt && !cameraBusy ? CAMERA_STATUSES.unavailable : CAMERA_STATUSES.waiting, frame };
}
app.get('/api/camera', async (_req, res) => {
  res.set('Cache-Control', 'private, no-store');
  try {
    const result = await getCamera();
    res.json({ status: result.status, capturedAt: result.frame?.at || null });
  } catch { res.status(503).json({ status: CAMERA_STATUSES.unavailable }); }
});
app.get('/api/camera/frame', async (req, res) => {
  res.set('Cache-Control', 'private, no-store');
  try {
    const { frame } = await getCamera();
    if (!frame || String(frame.at) !== String(req.query.v)) return res.sendStatus(404);
    res.type('png').send(frame.png);
  } catch { res.sendStatus(503); }
});

app.post('/api/connect', (req, res) => {
  const host = typeof req.body?.host === 'string' ? req.body.host.trim() : '';
  const rawPort = req.body?.port;
  const port = rawPort === undefined || rawPort === '' ? 25565 : Number(rawPort);
  if (!/^[A-Za-z0-9]([A-Za-z0-9.-]{0,251}[A-Za-z0-9])?$/.test(host) || host.length > 253)
    return bad(res, 400, 'invalid host');
  if (!Number.isInteger(port) || port < 1 || port > 65535)
    return bad(res, 400, 'invalid port');
  const issue = connectIssue();
  if (issue) return bad(res, 409, issue);
  const target = `${host}:${port}`;
  try {
    fs.writeFileSync(SERVER_TARGET, target);
  } catch (e) {
    console.error(e);
    return bad(res, 500, 'Failed to write server.target');
  }
  if (!hmc(`connect ${host} ${port}`)) return bad(res, 503, 'Could not send the join command');
  res.json({ ok: true, target });
});

app.post('/api/disconnect', (_req, res) => {
  // Explicit parking cancels delayed joins. A graceful quit returns to a fresh
  // menu even if this game version does not log a multiplayer disconnect.
  connectionPlan++;
  if (global.__rejoinTimer) clearTimeout(global.__rejoinTimer);
  global.__rejoinTimer = null;
  if (currentLaunch() && !hmc('quit')) return bad(res, 503, 'Could not send the disconnect command');
  res.json({ ok: true });
});

// Telemetry contract v2 (scripts/telemetry.py): one JSON object per ~2s with
// {v:2, ts (epoch s), session, seq, x,y,z,yaw,pitch,health (number|null), inventory (array|null)}.
// Unknown values are null, never invented. The reader returns an explicit status:
// live | stale | unavailable (+ reason), so old/previous-session samples never look current.
const TELEMETRY_FRESH_SEC = 10;
const isNumOrNull = (v) => v === null || (typeof v === 'number' && Number.isFinite(v));
function safeDonutBalance(value) {
  return typeof value === 'string' && value.length <= 28 && /^\$(?:[0-9]{1,3}(?:,[0-9]{3})+|[0-9]+)(?:\.[0-9]+)?[KMBT]?$/.test(value) ? value : null;
}
function validTelemetry(o) {
  if (!o || typeof o !== 'object' || Array.isArray(o)) return false;
  if (o.v !== 2 || typeof o.ts !== 'number' || !Number.isFinite(o.ts) || typeof o.session !== 'string' || !o.session) return false;
  for (const k of ['x', 'y', 'z', 'yaw', 'pitch', 'health']) if (!isNumOrNull(o[k])) return false;
  if (o.inventory !== null) {
    if (!Array.isArray(o.inventory) || o.inventory.length > 64) return false;
    for (const i of o.inventory) if (!i || typeof i.name !== 'string' || typeof i.count !== 'number' || !Number.isFinite(i.count)) return false;
  }
  return true;
}
app.get('/api/telemetry', (_req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  const none = (reason, extra) => res.json({ status: 'unavailable', reason, ...(extra || {}) });
  const info = gameInfo();
  if (info.game !== 'in-world') return none('not-joined', { game: info.game });
  const o = currentJoinJson(info, 'TELEMETRY');
  if (o === null) return none('no-sample-since-join');
  if (o === undefined || !validTelemetry(o)) return none('invalid-sample');
  const age = Date.now() / 1000 - o.ts;
  if (age < -2) return none('future-timestamp');
  if (o.ts * 1000 < transitionAt) return none('previous-session', { ageSec: Math.round(age) });
  const body = { status: age > TELEMETRY_FRESH_SEC ? 'stale' : 'live', ageSec: Math.max(0, Math.round(age)), session: o.session, ts: o.ts };
  if (body.status === 'live') {
    for (const k of ['x', 'y', 'z', 'yaw', 'pitch', 'health']) body[k] = o[k];
    body.inventory = o.inventory === null ? null : o.inventory.slice(0, 12);
    const target = readTarget();
    body.donut_balance = target && /^donutsmp\.net\.?$/i.test(target.host) && target.port === 25565 ? safeDonutBalance(o.donut_balance) : null;
    body.missing = ['x', 'y', 'z', 'yaw', 'pitch', 'health', 'inventory'].filter((k) => body[k] === null);
    if (['x', 'y', 'z'].every((k) => body[k] === null)) { body.status = 'unavailable'; body.reason = 'no-player-data'; }
  } else {
    body.reason = 'sample-too-old';
  }
  res.json(body);
});


// --- DonutSMP API key revival (pulse self-heal loop) ---
const REVIVE_STATE_FILE = path.join(DATA_DIR, 'revive-state.json');
const MS_DIR = path.join(GDIR, 'minescript');
const APIKEY_REQ = path.join(MS_DIR, 'apikey_request.json');
const APIKEY_RES = path.join(MS_DIR, 'apikey_result.json');
const APIKEY_AUTORUN = 'autorun[*]=\\apikey';
const REVIVE_COOLDOWN_OK_MS = 4 * 3600 * 1000;   // after a successful capture
const REVIVE_COOLDOWN_FAIL_MS = 30 * 60 * 1000;  // after a failed attempt
const REVIVE_TIMEOUT_MS = 20 * 60 * 1000;

function readJsonSafe(p, dflt) {
  try { return JSON.parse(fs.readFileSync(p, 'utf8')); } catch { return dflt; }
}
function writeReviveState(s) {
  try { fs.mkdirSync(DATA_DIR, { recursive: true }); fs.writeFileSync(REVIVE_STATE_FILE, JSON.stringify(s)); } catch (e) { console.error(e); }
}
function reviveState() { return readJsonSafe(REVIVE_STATE_FILE, { in_progress: false }); }

function ensureApikeyAutorun(on) {
  const cfgPath = path.join(MS_DIR, 'config.txt');
  let txt = '';
  try { txt = fs.readFileSync(cfgPath, 'utf8'); } catch {}
  const has = txt.split('\n').includes(APIKEY_AUTORUN);
  if (on && !has) {
    const sep = txt && !txt.endsWith('\n') ? '\n' : '';
    fs.writeFileSync(cfgPath, txt + sep + APIKEY_AUTORUN + '\n');
  } else if (!on && has) {
    fs.writeFileSync(cfgPath, txt.split('\n').filter((l) => l !== APIKEY_AUTORUN).join('\n'));
  }
}

function postCallback(url, payload, attempt) {
  const body = JSON.stringify(payload);
  const u = new URL(url);
  const mod = u.protocol === 'https:' ? require('https') : require('http');
  const creq = mod.request({
    method: 'POST', hostname: u.hostname, port: u.port, path: u.pathname + u.search,
    headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body), 'Authorization': `Bearer ${DASH_TOKEN}` },
    timeout: 10000,
  }, (cres) => {
    console.log(`revive callback -> ${cres.statusCode} (attempt ${attempt})`);
    cres.resume();
    if (cres.statusCode >= 400 && attempt < 4) setTimeout(() => postCallback(url, payload, attempt + 1), 15000 * attempt);
  });
  creq.on('error', (e) => {
    console.error('revive callback error', e.message);
    if (attempt < 4) setTimeout(() => postCallback(url, payload, attempt + 1), 15000 * attempt);
  });
  creq.on('timeout', () => creq.destroy(new Error('timeout')));
  creq.write(body);
  creq.end();
}

let revivePoller = null;
function watchReviveResult(id, callbackUrl, startedAt) {
  if (revivePoller) clearInterval(revivePoller);
  revivePoller = setInterval(() => {
    const st = reviveState();
    if (!st.in_progress || st.id !== id) { clearInterval(revivePoller); revivePoller = null; return; }
    if (Date.now() - startedAt > REVIVE_TIMEOUT_MS) {
      clearInterval(revivePoller); revivePoller = null;
      ensureApikeyAutorun(false);
      writeReviveState({ ...st, in_progress: false, finished_at: Date.now(), last_result: { status: 'error', error: 'timeout waiting for in-game capture' } });
      postCallback(callbackUrl, { status: 'error', error: 'timeout waiting for in-game capture' }, 1);
      return;
    }
    const out = readJsonSafe(APIKEY_RES, null);
    if (!out || out.id !== id) return;
    clearInterval(revivePoller); revivePoller = null;
    ensureApikeyAutorun(false);
    try { fs.unlinkSync(APIKEY_RES); } catch {}
    writeReviveState({ ...st, in_progress: false, finished_at: Date.now(), last_result: { status: out.status, error: out.error || null, chat_tail: (out.chat || []).slice(-8) } });
    postCallback(callbackUrl, { status: out.status, key: out.key || null, error: out.error || null }, 1);
  }, 5000);
}

app.get('/api/revive-key', (_req, res) => {
  const st = reviveState();
  res.json({
    in_progress: !!st.in_progress,
    id: st.id || null,
    requested_at: st.requested_at || null,
    last_attempt_at: st.last_attempt_at || null,
    last_result: st.last_result || null,
    cooldown_ok_ms: REVIVE_COOLDOWN_OK_MS,
    cooldown_fail_ms: REVIVE_COOLDOWN_FAIL_MS,
  });
});

app.post('/api/revive-key', (req, res) => {
  const callbackUrl = typeof req.body?.callback_url === 'string' ? req.body.callback_url.trim() : '';
  let u;
  try { u = new URL(callbackUrl); } catch { return bad(res, 400, 'callback_url required'); }
  if (u.protocol !== 'http:' || !/^(172\.17\.0\.1|127\.0\.0\.1|localhost)$/.test(u.hostname))
    return bad(res, 400, 'callback_url must be internal');
  const st = reviveState();
  if (st.in_progress) return res.status(409).json({ error: 'revival already in progress', id: st.id });
  const now = Date.now();
  const cooldown = st.last_result && st.last_result.status === 'ok' ? REVIVE_COOLDOWN_OK_MS : REVIVE_COOLDOWN_FAIL_MS;
  if (st.last_attempt_at && now - st.last_attempt_at < cooldown)
    return res.status(429).json({ error: 'cooldown', retry_after_sec: Math.ceil((cooldown - (now - st.last_attempt_at)) / 1000) });
  if (!fs.existsSync(path.join(MS_DIR, 'apikey.py')))
    return bad(res, 500, 'apikey.py not installed');

  const id = require('crypto').randomBytes(8).toString('hex');
  try { fs.unlinkSync(APIKEY_RES); } catch {}
  try {
    fs.writeFileSync(APIKEY_REQ, JSON.stringify({ id, requested_at: Math.floor(now / 1000) }));
  } catch (e) { console.error(e); return bad(res, 500, 'failed to write request file'); }
  ensureApikeyAutorun(true);
  writeReviveState({ in_progress: true, id, requested_at: now, last_attempt_at: now, callback_url: callbackUrl });

  // Human-plausible reconnect: wait a bit like a person coming back, then rejoin.
  const { host, port, target } = readTarget();
  const selected = accounts.active, plan = connectionPlan;
  const preDelay = 20000 + Math.floor(Math.random() * 70000);
  appendCmd(`revive-key ${id} -> reconnect ${target} in ${Math.round(preDelay / 1000)}s`);
  setTimeout(() => {
    if (accounts.active !== selected || connectionPlan !== plan) return;
    hmc('disconnect');
    setTimeout(() => {
      if (accounts.active === selected && connectionPlan === plan) hmc(`connect ${host} ${port}`);
    }, 8000 + Math.floor(Math.random() * 7000));
  }, preDelay);

  watchReviveResult(id, callbackUrl, now);
  res.status(202).json({ ok: true, id, target, eta_sec: Math.round(preDelay / 1000) + 300 });
});


// --- Microsoft account control. Launches always start at the main menu. ---
const LAUNCH_IDENTITY = path.join(HMC_HOME, '.game-launch-session');
let connectGuardUntil = 0;
let connectionPlan = 0;
let quitAttempt = { key: '', at: 0 };

function currentLaunch() {
  try {
    const [pid, inode, started] = fs.readFileSync(LAUNCH_IDENTITY, 'utf8').trim().split(' ');
    if (!/^\d+$/.test(pid) || !/^\d+$/.test(inode) || !/^\d+$/.test(started)) return null;
    const cmd = fs.readFileSync(`/proc/${pid}/cmdline`, 'utf8').split('\0');
    if (!cmd.includes('launch') || !cmd.includes('--command') ||
        !cmd.some(part => /(?:^|\/)headlessmc-launcher-wrapper[^/]*\.jar$/.test(part))) return null;
    return { inode, started: Number(started), key: `${pid}:${started}` };
  } catch { return null; }
}
function currentGameLog(launch) {
  try {
    return fs.statSync(path.join(GDIR, 'logs', 'latest.log')).mtimeMs >= launch.started;
  } catch { return false; }
}
function parkedForAccounts() {
  const launch = currentLaunch();
  return !launch || (Date.now() >= connectGuardUntil && currentGameLog(launch) && observedGame() === 'menu');
}
function selectedInode() {
  try { return fs.statSync(accounts.launchStore, { bigint: true }).ino.toString(); }
  catch { return null; }
}
function requestAccountReload() {
  const launch = currentLaunch();
  if (!launch || launch.inode === selectedInode() || !parkedForAccounts() ||
      (quitAttempt.key === launch.key && Date.now() - quitAttempt.at < 60_000)) return;
  if (hmc('quit')) quitAttempt = { key: launch.key, at: Date.now() };
}
const accounts = new Accounts({ home: HMC_HOME, parked: parkedForAccounts, reload: requestAccountReload });
if (!staging) {
  try { accounts.initialize(); } catch { console.error('Microsoft account store could not be initialized; legacy data was not replaced with an empty store'); }
  setInterval(() => {
    try { requestAccountReload(); } catch { /* launcher may be stopped */ }
    accounts.tick().catch(() => console.error('Microsoft account refresh could not complete'));
  }, 60_000).unref();
}

function connectIssue() {
  try { return checkJoinSession(); } catch { return 'Microsoft account storage is unavailable'; }
}
function checkJoinSession() {
  if (!accounts.ready || !accounts.active) return 'Select a Microsoft account before joining';
  if (accounts.health(accounts.active).reason === 'reauth') return 'Sign in to the active Microsoft account again before joining';
  if (accounts.busy || accounts.isExpired(accounts.active)) return 'Wait for the Microsoft account to refresh';
  const launch = currentLaunch();
  if (!launch || launch.inode !== selectedInode() || !currentGameLog(launch)) return 'Wait for the client to start with the selected account';
  return null;
}

app.get('/api/session', (_req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  try {
    const status = accounts.status();
    const issue = connectIssue();
    res.json({ ...status, parked: parkedForAccounts(), canJoin: !issue, starting: !!status.active && !status.invalid &&
      !status.busy && !status.refreshDelayed && !!issue });
  } catch { bad(res, 503, 'Microsoft account storage is unavailable'); }
});
function accountAction(req, res, go) {
  res.setHeader('Cache-Control', 'no-store');
  if (!req.is('application/json')) return bad(res, 415, 'Expected a JSON request');
  try { res.json({ ok: true, ...go() }); }
  catch (e) { bad(res, e.status || 500, e.status ? e.message : 'Microsoft account operation failed'); }
}
app.post('/api/relogin', (req, res) => accountAction(req, res, () => ({ state: accounts.start(false) })));
app.post('/api/relogin/cancel', (req, res) => accountAction(req, res, () => accounts.cancel()));
app.post('/api/accounts/add', (req, res) => accountAction(req, res, () => ({ state: accounts.start(true) })));
app.post('/api/accounts/switch', (req, res) => accountAction(req, res, () => accounts.switch(req.body?.id)));
app.post('/api/accounts/remove', (req, res) => accountAction(req, res, () => accounts.remove(req.body?.id)));

// --- AFK scripts: list with installed/active state ---
const SCRIPT_META = {
  afk: { title: 'DonutSMP AFK', desc: 'Looks straight up, sneaks, holds attack and use. Keeps the axe mining while you are away.' },
  grinder: { title: 'Mob grinder AFK', desc: 'Stands at an XP grinder and swings the sword only when the cooldown is full. Eats from the offhand when hungry.' },
};
// desired = configured to autorun on join. observed = running only with a fresh SCRIPTBEAT
// (with a session) logged after the current join; anything else is unknown, never "not running".
const SCRIPT_BEAT_FRESH_SEC = 25;
// Only 'running' is a positive observation. Everything else is unknown (no evidence either way).
function scriptObserved(name, info) {
  if (info.game !== 'in-world') return { observed: 'unknown', observedReason: info.game === 'stopped' ? 'game-stopped' : 'not-joined' };
  const o = currentJoinJson(info, 'SCRIPTBEAT', (x) => x && x.name === name);
  if (o === null) return { observed: 'unknown', observedReason: 'no-heartbeat-since-join' };
  if (o === undefined || typeof o.session !== 'string' || !o.session || typeof o.ts !== 'number' || !Number.isFinite(o.ts)) return { observed: 'unknown', observedReason: 'invalid-heartbeat' };
  const age = Date.now() / 1000 - o.ts;
  if (age > SCRIPT_BEAT_FRESH_SEC || age < -2 || o.ts * 1000 < transitionAt) return { observed: 'unknown', observedReason: 'stale-heartbeat' };
  return { observed: 'running', observedReason: null, ageSec: Math.max(0, Math.round(age)) };
}
app.get('/api/scripts', (_req, res) => {
  let cfg = '';
  try { cfg = fs.readFileSync(path.join(GDIR, 'minescript', 'config.txt'), 'utf8'); } catch {}
  const lines = cfg.split('\n').map((l) => l.trim());
  const info = gameInfo();
  res.json({
    game: info.game,
    scripts: Object.keys(SCRIPT_META).map((name) => {
      const installed = fs.existsSync(path.join(GDIR, 'minescript', `${name}.py`));
      const desired = installed && (lines.includes(`autorun[*]=\\${name}`) || lines.includes(`autorun[*]=${name}`));
      const ob = scriptObserved(name, info);
      return { name, ...SCRIPT_META[name], installed, desired, ...ob, active: ob.observed === 'running' };
    }),
  });
});

// Script library: dashboard files are inert drafts, never in Minescript's search path.
const LIBRARY_LIMIT = 32 * 1024;
const LIBRARY_FILES = 40;
const LIBRARY_NAME = /^[a-z][a-z0-9_]{0,39}\.py$/;
function libraryRoot(kind, create = false) {
  const parent = fs.realpathSync(kind === 'drafts' ? DATA_DIR : GDIR);
  const dir = path.join(parent, kind === 'drafts' ? 'script-drafts' : 'minescript');
  if (kind === 'drafts') {
    let gameRoot;
    try { gameRoot = fs.realpathSync(GDIR); }
    catch (e) { if (e.code !== 'ENOENT') throw e; gameRoot = path.resolve(GDIR); }
    const discovered = path.join(gameRoot, 'minescript');
    if (dir === discovered || dir.startsWith(discovered + path.sep)) throw new Error('Drafts overlap the installed-script folder');
  }
  if (create) {
    try { fs.mkdirSync(dir, { mode: 0o700 }); } catch (e) { if (e.code !== 'EEXIST') throw e; }
  }
  const st = fs.lstatSync(dir);
  if (!st.isDirectory() || st.isSymbolicLink() || fs.realpathSync(dir) !== dir) throw new Error('Unsafe library directory');
  return dir;
}
function libraryFilename(kind, name) {
  return typeof name === 'string' && LIBRARY_NAME.test(name) && (
    kind === 'drafts' || (kind === 'installed' && SCRIPT_ALLOW.has(name.slice(0, -3)))
  );
}
function libraryFiles(kind) {
  let dir;
  try { dir = libraryRoot(kind); } catch (e) { if (e.code === 'ENOENT') return []; throw e; }
  return fs.readdirSync(dir, { withFileTypes: true })
    .filter((entry) => entry.isFile() && libraryFilename(kind, entry.name))
    .map((entry) => entry.name).sort();
}
function libraryWriteAllowed(req) {
  if (req.get('X-MC-Script-Library') !== '1') return false;
  // The custom header requires a preflight off-origin; this API offers no CORS.
  const site = req.get('Sec-Fetch-Site');
  if (site && site !== 'same-origin') return false;
  const origin = req.get('Origin');
  if (!origin) return true;
  try { const url = new URL(origin); return ['http:', 'https:'].includes(url.protocol) && url.host === req.get('Host'); }
  catch { return false; }
}
function draftText(source) {
  return typeof source === 'string' && !!source.trim() && !source.includes('\0') && !/[\uD800-\uDFFF]/u.test(source);
}
function draftRevision(source) { return require('crypto').createHash('sha256').update(source).digest('hex'); }
function libraryError(e, res) {
  if (['ENOENT', 'ELOOP'].includes(e.code)) return bad(res, 404, 'Script not found');
  if (e.code === 'EEXIST') return bad(res, 409, 'Draft already exists; choose a new name');
  console.error('script library storage unavailable', e.code || 'unsafe-directory');
  return bad(res, 500, 'Script library unavailable');
}
app.use('/api/script-library', (_req, res, next) => {
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  next();
});
app.get('/api/script-library', (_req, res) => {
  try { res.json({ installed: libraryFiles('installed'), drafts: libraryFiles('drafts') }); }
  catch (e) { libraryError(e, res); }
});
app.get('/api/script-library/:kind/:name', (req, res) => {
  const { kind, name } = req.params;
  if (!libraryFilename(kind, name)) return bad(res, 404, 'Script not found');
  let fd;
  try {
    const file = path.join(libraryRoot(kind), name);
    fd = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK);
    const st = fs.fstatSync(fd);
    if (!st.isFile() || st.nlink !== 1) return bad(res, 404, 'Script not found');
    if (st.size > LIBRARY_LIMIT) return bad(res, 413, 'Script is too large to show');
    const bytes = Buffer.alloc(LIBRARY_LIMIT + 1);
    const n = fs.readSync(fd, bytes, 0, bytes.length, 0);
    if (n > LIBRARY_LIMIT) return bad(res, 413, 'Script is too large to show');
    const source = new TextDecoder('utf-8', { fatal: true }).decode(bytes.subarray(0, n));
    return res.json({ name, source, revision: kind === 'drafts' ? draftRevision(source) : null });
  } catch (e) { return libraryError(e, res); }
  finally { if (fd !== undefined) fs.closeSync(fd); }
});
app.post('/api/script-library/drafts', (req, res) => {
  if (!libraryWriteAllowed(req) || !req.is('application/json')) return bad(res, 403, 'Draft writes need the dashboard');
  const { name, source } = req.body || {};
  if (!libraryFilename('drafts', name)) return bad(res, 400, 'Use a lowercase .py filename, with letters, digits, or underscores');
  if (SCRIPT_ALLOW.has(name.slice(0, -3))) return bad(res, 409, 'This name is reserved for an installed script');
  if (!draftText(source)) return bad(res, 400, 'Paste non-empty UTF-8 script text');
  if (Buffer.byteLength(source) > LIBRARY_LIMIT) return bad(res, 413, 'Drafts must be 32 KiB or less');
  try {
    const dir = libraryRoot('drafts', true);
    if (libraryFiles('drafts').length >= LIBRARY_FILES) return bad(res, 409, 'Draft library is full');
    fs.writeFileSync(path.join(dir, name), source, { flag: 'wx', mode: 0o600, encoding: 'utf8' });
    return res.status(201).json({ name, draft: true, revision: draftRevision(source) });
  } catch (e) { return libraryError(e, res); }
});
app.put('/api/script-library/drafts/:name', (req, res) => {
  if (!libraryWriteAllowed(req) || !req.is('application/json')) return bad(res, 403, 'Draft writes need the dashboard');
  const { name } = req.params;
  const { source, revision } = req.body || {};
  if (!libraryFilename('drafts', name)) return bad(res, 404, 'Draft not found');
  if (!draftText(source) || typeof revision !== 'string' || !/^[a-f0-9]{64}$/.test(revision)) return bad(res, 400, 'Draft text and a valid revision are required');
  if (Buffer.byteLength(source) > LIBRARY_LIMIT) return bad(res, 413, 'Drafts must be 32 KiB or less');
  let temp;
  try {
    const dir = libraryRoot('drafts');
    const target = path.join(dir, name);
    const fd = fs.openSync(target, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK);
    try {
      const st = fs.fstatSync(fd);
      if (!st.isFile() || st.nlink !== 1 || st.size > LIBRARY_LIMIT) return bad(res, 404, 'Draft not found');
      const bytes = Buffer.alloc(LIBRARY_LIMIT + 1);
      const n = fs.readSync(fd, bytes, 0, bytes.length, 0);
      if (n > LIBRARY_LIMIT || draftRevision(bytes.subarray(0, n)) !== revision) return bad(res, 409, 'Draft changed; reopen it before saving');
    } finally { fs.closeSync(fd); }
    const candidate = path.join(dir, '.save-' + require('crypto').randomBytes(16).toString('hex'));
    const out = fs.openSync(candidate, 'wx', 0o600);
    temp = candidate;
    try { fs.writeFileSync(out, source, 'utf8'); fs.fsyncSync(out); } finally { fs.closeSync(out); }
    fs.renameSync(temp, target);
    temp = undefined;
    return res.json({ name, revision: draftRevision(source) });
  } catch (e) { return libraryError(e, res); }
  finally { if (temp) try { fs.unlinkSync(temp); } catch {} }
});
app.delete('/api/script-library/drafts/:name', (req, res) => {
  if (!libraryWriteAllowed(req)) return bad(res, 403, 'Draft writes need the dashboard');
  const { name } = req.params;
  if (!libraryFilename('drafts', name)) return bad(res, 404, 'Draft not found');
  try {
    const filename = path.join(libraryRoot('drafts'), name);
    const st = fs.lstatSync(filename);
    if (!st.isFile() || st.isSymbolicLink() || st.nlink !== 1) return bad(res, 404, 'Draft not found');
    fs.unlinkSync(filename);
    return res.status(204).end();
  } catch (e) { return libraryError(e, res); }
});

// 404 + error handler
app.use((_req, res) => bad(res, 404, 'Not found'));
app.use((err, _req, res, _next) => {
  if (err && err.type === 'entity.parse.failed') return bad(res, 400, 'Invalid JSON');
  console.error(err);
  bad(res, 500, 'Internal error');
});

app.listen(PORT, DASH_BIND, () => console.log(`dashboard listening on :${PORT}`));

