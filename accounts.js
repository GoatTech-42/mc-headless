'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { spawn } = require('node:child_process');

const REFRESH_AGE = 18 * 60 * 60 * 1000;
const EXPIRY_MARGIN = 15 * 60 * 1000;
const RETRY = 5 * 60 * 1000;
const ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const CODE = /^https:\/\/(?:www\.)?microsoft\.com\/link\?otc=([A-Z0-9-]{6,16})$/;

function readJson(file, fallback) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); }
  catch (e) { if (e.code === 'ENOENT') return fallback; throw new Error('Microsoft account data could not be read'); }
}

function atomic(file, value, link = false) {
  const temp = path.join(path.dirname(file), `.${randomUUID()}.tmp`);
  try {
    if (link) fs.symlinkSync(value, temp);
    else {
      const fd = fs.openSync(temp, 'wx', 0o600);
      try { fs.writeFileSync(fd, JSON.stringify(value)); fs.fsyncSync(fd); }
      finally { fs.closeSync(fd); }
    }
    fs.renameSync(temp, file);
    const dir = fs.openSync(path.dirname(file), 'r');
    try { fs.fsyncSync(dir); } finally { fs.closeSync(dir); }
  } finally { fs.rmSync(temp, { force: true }); }
}

function inspect(account) {
  const profile = account?.session?.mcProfile;
  const ms = profile?.mcToken?.expireTimeMs;
  if (!ID.test(profile?.id) || !/^[A-Za-z0-9_]{1,16}$/.test(profile?.name) ||
      !Number.isSafeInteger(ms) || typeof profile.mcToken.accessToken !== 'string') {
    throw new Error('Unsupported HeadlessMC account store');
  }
  return { identity: profile.id, name: profile.name, expiresAt: ms };
}

// The helper speaks only exit status and an allowlisted human verification code.
// Tokens stay in 0600 scratch files under the private data directory.
function provider({ mode, file, onUrl, signal }) {
  const jar = '/app/auth/headlessmc-launcher.jar';
  const classes = '/app/auth/classes';
  if (!fs.existsSync(jar) || !fs.existsSync(path.join(classes, 'MicrosoftSession.class'))) return Promise.resolve(12);
  const env = { ...process.env };
  for (const option of ['JAVA_TOOL_OPTIONS', '_JAVA_OPTIONS', 'JDK_JAVA_OPTIONS', 'CLASSPATH']) delete env[option];
  return new Promise(resolve => {
    const child = spawn('java', ['-Xmx128m', '-cp', `${classes}${path.delimiter}${jar}`, 'MicrosoftSession', mode, file], {
      cwd: path.dirname(file), env, signal, stdio: ['ignore', 'pipe', 'ignore'],
    });
    let pending = '';
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', chunk => {
      pending += chunk;
      while (pending.includes('\n')) {
        const nl = pending.indexOf('\n');
        const line = pending.slice(0, nl).trim();
        pending = pending.slice(nl + 1);
        if (mode === 'device' && CODE.test(line)) onUrl(line);
      }
      if (pending.length > 512) pending = '';
    });
    // Wait for actual closure, including after SIGTERM/AbortError, before deleting scratch.
    child.on('error', () => {});
    child.on('close', code => resolve(code ?? 12));
  });
}

class Accounts {
  constructor({ home, parked, reload, run = provider, now = Date.now }) {
    home = path.resolve(home);
    this.root = path.join(home, '.mch-accounts');
    this.launchStore = path.join(home, 'HeadlessMC', 'auth', '.accounts.json');
    this.empty = path.join(this.root, 'empty.json');
    this.parked = parked;
    this.reload = reload;
    this.run = run;
    this.now = now;
    this.flow = { state: 'idle', code: null, error: null };
    this.refreshing = false;
    this.ready = false;
  }

  initialize() {
    fs.mkdirSync(this.root, { recursive: true, mode: 0o700 });
    fs.chmodSync(this.root, 0o700);
    const authDir = path.dirname(this.launchStore);
    fs.mkdirSync(authDir, { recursive: true, mode: 0o700 });
    fs.chmodSync(authDir, 0o700);
    for (const ent of fs.readdirSync(this.root)) {
      if (ent.startsWith('.work-')) fs.rmSync(path.join(this.root, ent), { recursive: true, force: true });
    }
    if (!fs.existsSync(this.empty)) atomic(this.empty, { accounts: [] });
    let stat;
    try { stat = fs.lstatSync(this.launchStore); } catch (e) { if (e.code !== 'ENOENT') throw e; }
    if (stat?.isSymbolicLink()) {
      // Already migrated; ensure it is one of our own files.
      const target = fs.readlinkSync(this.launchStore);
      const active = this.active;
      if (target !== this.empty && (!active || !this.account(active))) throw new Error('Invalid account selection');
    } else {
      if (stat && !stat.isFile()) throw new Error('Unsupported HeadlessMC account store');
      const old = stat?.size ? readJson(this.launchStore) : { accounts: [] };
      if (!Array.isArray(old?.accounts)) throw new Error('Unsupported HeadlessMC account store');
      // Validate everything before touching the legacy file. Original order picks the same
      // primary account that the wrapper used. An interrupted import is safe to re-run.
      old.accounts.forEach(inspect);
      const imported = old.accounts.map(account => this.save(account));
      this.select(imported[0] || null);
    }
    this.ready = true;
  }

  file(id) { return path.join(this.root, id, 'session.json'); }
  healthFile(id) { return path.join(this.root, id, 'health.json'); }
  account(id) {
    if (typeof id !== 'string' || !ID.test(id)) return null;
    return readJson(this.file(id), { accounts: [] }).accounts[0] || null;
  }
  ids() { return fs.readdirSync(this.root).filter(id => ID.test(id) && this.account(id)); }
  get active() {
    try {
      const target = fs.readlinkSync(this.launchStore);
      const id = path.basename(path.dirname(target));
      return ID.test(id) && target === this.file(id) ? id : null;
    } catch { return null; }
  }
  select(id) { atomic(this.launchStore, id ? this.file(id) : this.empty, true); }
  save(account, expectedId) {
    const p = inspect(account);
    const id = expectedId || this.ids().find(id => inspect(this.account(id)).identity === p.identity) || randomUUID();
    const old = this.account(id);
    if (old && inspect(old).identity !== p.identity) throw new Error('Account mismatch');
    fs.mkdirSync(path.dirname(this.file(id)), { mode: 0o700, recursive: true });
    atomic(this.file(id), { accounts: [account] });
    // Successful device sign-in clears revoked/retry status. Successful background refresh
    // writes the new session first so a crash cannot leave a healthy marker on old tokens.
    atomic(this.healthFile(id), { checkedAt: this.now() });
    return id;
  }
  health(id) { return readJson(this.healthFile(id), {}); }
  isExpired(id) { return inspect(this.account(id)).expiresAt <= this.now(); }
  get busy() { return this.refreshing || this.flow.state === 'waiting' || this.flow.state === 'cancelling'; }
  status() {
    const active = this.ready ? this.active : null;
    return {
      active,
      profiles: this.ready ? this.ids().map(id => ({ id, name: inspect(this.account(id)).name,
        needsSignIn: this.health(id).reason === 'reauth' })).sort((a, b) => a.name.localeCompare(b.name)) : [],
      loginDone: !!active,
      invalid: !!active && this.health(active).reason === 'reauth',
      refreshDelayed: !!active && (this.health(active).reason === 'retry' || this.isExpired(active)),
      busy: this.busy,
      ready: this.ready,
      relogin: { state: this.flow.state, error: this.flow.error },
      code: this.flow.state === 'waiting' ? this.flow.code : null,
    };
  }
  assertManage() {
    if (!this.ready) throw Object.assign(new Error('Microsoft account storage is unavailable'), { status: 503 });
    if (this.busy) throw Object.assign(new Error('Wait for the current Microsoft account operation'), { status: 409 });
    if (!this.parked()) throw Object.assign(new Error('Disconnect before changing accounts'), { status: 409 });
  }
  switch(id) {
    this.assertManage();
    if (!this.account(id)) throw Object.assign(new Error('Account not found'), { status: 404 });
    if (id === this.active) return;
    this.select(id);
    this.flow = { state: 'idle', code: null, error: null };
    this.reload();
  }
  remove(id) {
    this.assertManage();
    if (!this.account(id)) throw Object.assign(new Error('Account not found'), { status: 404 });
    if (id === this.active) {
      if (this.ids().length > 1) throw Object.assign(new Error('Switch to another account before removing the active one'), { status: 409 });
      this.select(null);
      this.reload();
    }
    fs.rmSync(path.dirname(this.file(id)), { recursive: true });
    this.flow = { state: 'idle', code: null, error: null };
  }
  async inScratch(mode, original, signal, onUrl = () => {}) {
    const dir = fs.mkdtempSync(path.join(this.root, '.work-'));
    const file = path.join(dir, 'session.json');
    try {
      atomic(file, original || {});
      const code = await this.run({ mode, file, signal, onUrl });
      return { code, account: code === 0 && !signal.aborted ? readJson(file) : null };
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }
  start(add) {
    this.assertManage();
    const flow = { state: 'waiting', code: null, error: null, controller: new AbortController() };
    this.flow = flow;
    const before = this.active;
    const timer = setTimeout(() => { flow.timedOut = true; flow.controller.abort(); }, 12 * 60 * 1000);
    const onUrl = url => {
      const m = CODE.exec(url);
      if (!m || flow.controller.signal.aborted) return;
      const base = 'https://www.microsoft.com/link';
      flow.code = { code: m[1], url: base, fullUrl: `${base}?otc=${m[1]}` };
    };
    this.inScratch('device', null, flow.controller.signal, onUrl).then(({ code, account }) => {
      if (flow.controller.signal.aborted) return;
      if (code !== 0) throw new Error();
      const identity = inspect(account).identity;
      const existing = this.ids().find(id => inspect(this.account(id)).identity === identity);
      if (add && existing) { flow.error = 'That Minecraft account is already saved. Select it, then use Sign in again.'; flow.state = 'failed'; return; }
      if (!add && before && before !== existing) { flow.error = 'Microsoft signed in to a different account. Try again with the selected account.'; flow.state = 'failed'; return; }
      if (!this.parked()) { flow.error = 'The client is connected. Disconnect and try again.'; flow.state = 'failed'; return; }
      const id = this.save(account, existing);
      if (!before) this.select(id);
      if (!before || id === before) this.reload();
      flow.state = 'done';
    }).catch(() => {
      flow.state = 'failed';
      flow.error = 'Microsoft sign-in did not finish. Try again.';
    }).finally(() => {
      clearTimeout(timer);
      flow.code = null;
      if (flow.controller.signal.aborted) {
        flow.state = flow.timedOut ? 'failed' : 'idle';
        flow.error = flow.timedOut ? 'The sign-in code expired. Request a new one.' : null;
      }
    });
    return flow.state;
  }
  cancel() {
    if (this.flow.state !== 'waiting') return;
    this.flow.state = 'cancelling';
    this.flow.code = null;
    this.flow.controller.abort();
  }
  async tick() {
    if (!this.ready || this.busy || !this.parked()) return;
    this.refreshing = true;
    try {
      const active = this.active;
      const queue = this.ids().sort((a, b) => Number(b === active) - Number(a === active));
      for (const id of queue) {
        if (!this.parked()) break;
        const now = this.now(), account = this.account(id), h = this.health(id);
        if (h.reason === 'reauth' || h.retryAfter > now) continue;
        const expiresSoon = inspect(account).expiresAt - now <= EXPIRY_MARGIN;
        if (!expiresSoon && (h.checkedAt ?? fs.statSync(this.file(id)).mtimeMs) > now - REFRESH_AGE) continue;
        let result;
        try { result = await this.inScratch('refresh', account, AbortSignal.timeout(90_000)); }
        catch { result = { code: 12 }; }
        let verified = false;
        try { verified = result.code === 0 && inspect(result.account).identity === inspect(account).identity; } catch {}
        if (verified) {
          this.save(result.account, id);
          if (id === active) this.reload();
        } else if (result.code === 10) {
          atomic(this.healthFile(id), { ...h, reason: 'reauth' });
        } else {
          atomic(this.healthFile(id), { ...h, reason: 'retry', retryAfter: now + RETRY });
        }
      }
    } finally { this.refreshing = false; }
  }
}

module.exports = { Accounts };
