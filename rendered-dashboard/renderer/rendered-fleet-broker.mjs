import { createHash, randomUUID } from 'node:crypto';
import { createServer, request } from 'node:http';
import { createReadStream } from 'node:fs';
import { chmod, cp, lstat, mkdir, readFile, readdir, rename, rm, symlink, unlink, writeFile } from 'node:fs/promises';
import { dirname, isAbsolute, join, normalize } from 'node:path';
import { spawn } from 'node:child_process';
import { setTimeout as wait } from 'node:timers/promises';
import { parsePublicServerAddress } from './rendered-connection-choice.mjs';
import { parseProxyUrl, proxyView, validateProxy } from './rendered-proxy.mjs';
import { DEFAULT_MEMORY_HEADROOM_MIB, admitSlot } from './rendered-fleet-memory.mjs';

const absolute = p => typeof p === 'string' && isAbsolute(p) && normalize(p) === p && !p.includes('\0');
const USERNAME = /^[A-Za-z0-9_]{3,16}$/;
const SLOT_ID = /^[a-z0-9_]{3,16}$/;
const LIMIT = 8192;
const RUN_ACTIONS = new Set(['start', 'stop', 'start-afk', 'afk-start', 'afk-stop']);

function reply(response, status, body) {
  response.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store' });
  response.end(JSON.stringify(body));
}
function tinyBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = []; let size = 0;
    req.on('data', chunk => {
      size += chunk.length;
      if (size > LIMIT) { reject(new Error('Request too large.')); req.destroy(); return; }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (size === 0) return resolve({});
      try {
        const value = JSON.parse(Buffer.concat(chunks).toString('utf8'));
        if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error();
        resolve(value);
      } catch { reject(new Error('Invalid JSON.')); }
    });
    req.on('error', reject);
  });
}

function unixJson(socketPath, path, { method = 'GET', payload, timeout = 3000 } = {}) {
  const body = payload === undefined ? undefined : JSON.stringify(payload);
  return new Promise((resolve, reject) => {
    const stream = request({
      socketPath, path, method, timeout,
      headers: body === undefined ? undefined : { 'content-type': 'application/json', 'content-length': Buffer.byteLength(body) },
    }, response => {
      const chunks = []; let size = 0;
      response.on('data', chunk => { size += chunk.length; if (size > 200 * 1024) { stream.destroy(new Error('Response too large.')); return; } chunks.push(chunk); });
      response.on('end', () => {
        try {
          const data = JSON.parse(Buffer.concat(chunks).toString('utf8'));
          if (response.statusCode !== 200) reject(new Error(data?.error || 'Rendered slot rejected the request.'));
          else resolve(data);
        } catch { reject(new Error('Rendered slot returned invalid JSON.')); }
      });
      response.on('error', reject);
    });
    stream.once('timeout', () => stream.destroy(new Error('Rendered slot timed out.')));
    stream.once('error', reject);
    stream.end(body);
  });
}

async function digest(path) {
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(path)) hash.update(chunk);
  return hash.digest('hex');
}

function validateConfig(c) {
  for (const key of ['fleetDir', 'runtimeDir', 'socket', 'controller', 'launcher', 'java', 'logConfig', 'cameraWorker', 'modLock', 'templateData', 'templateGame', 'templateRoot', 'templateProfile', 'gameAssets', 'gameLibraries', 'gameVersions', 'proxyShim']) {
    if (!absolute(c[key] ?? '') || (key === 'proxyShim' && /\s/.test(c[key]))) throw new Error(`Invalid fleet settings path: ${key}`);
  }
  if (!absolute(c.primary?.socket) || !absolute(c.primary?.stateDir) || !absolute(c.primary?.cgroup)) throw new Error('Configure the primary rendered slot paths.');
  if (!USERNAME.test(c.primary?.username ?? '') || !SLOT_ID.test(c.primary?.username?.toLowerCase() ?? '')) throw new Error('Invalid primary slot username.');
  if (c.maxSlots !== undefined && (!Number.isInteger(c.maxSlots) || c.maxSlots < 1)) throw new Error('Invalid legacy fleet maxSlots.');
  if (c.memoryHeadroomMiB !== undefined && (!Number.isInteger(c.memoryHeadroomMiB) || c.memoryHeadroomMiB < 0 || c.memoryHeadroomMiB > 16384)) throw new Error('Invalid fleet memoryHeadroomMiB.');
  if (!Number.isInteger(c.displayBase) || c.displayBase < 100 || c.displayBase > 3900) throw new Error('Invalid fleet displayBase.');
  if (!Number.isInteger(c.slotMemoryMaxMiB) || c.slotMemoryMaxMiB < 512 || c.slotMemoryMaxMiB > 32768) throw new Error('Invalid fleet slotMemoryMaxMiB.');
  if (!Number.isInteger(c.primaryMemoryMaxMiB) || c.primaryMemoryMaxMiB < 512) throw new Error('Invalid fleet primaryMemoryMaxMiB.');
  if (!/^[A-Za-z0-9][A-Za-z0-9.-]{0,251}:[0-9]{1,5}$/.test(c.server ?? '')) throw new Error('Invalid fleet server.');
  if (!/^[A-Za-z0-9][A-Za-z0-9_.-]{0,63}$/.test(c.templateProfileName ?? '')) throw new Error('Invalid fleet template profile name.');
  if (c.socket.length >= 104) throw new Error('Fleet socket path is too long.');
  return c;
}

const location = process.argv[2];
if (!absolute(location ?? '')) throw new Error('Use an operator-owned fleet settings file.');
const stat = await lstat(location);
if (!stat.isFile() || stat.isSymbolicLink() || stat.size > 32768 || (stat.mode & 0o022)) throw new Error('Fleet settings must be a secure regular file.');
const config = validateConfig(JSON.parse(await readFile(location, 'utf8')));
const fleetDir = config.fleetDir;
const slotsDir = join(fleetDir, 'slots');
const registryFile = join(fleetDir, 'registry.json');
const loginRoot = join(fleetDir, 'login');
const loginData = join(loginRoot, 'home', 'data');

await mkdir(slotsDir, { recursive: true, mode: 0o700 });
await mkdir(join(loginRoot, 'home', 'mc'), { recursive: true, mode: 0o700 });
await chmod(fleetDir, 0o700);

if (config.launcherSha256 && (await digest(config.launcher)).toLowerCase() !== String(config.launcherSha256).toLowerCase()) throw new Error('Fleet launcher checksum mismatch.');
if (config.javaSha256 && (await digest(config.java)).toLowerCase() !== String(config.javaSha256).toLowerCase()) throw new Error('Fleet Java checksum mismatch.');

const slots = [];
let primaryAutoAfk = true;
let primaryStartMode = 'script';
let primaryServerAddress;
let primaryJoinAfk = false;
let shuttingDown = false;
let login = { state: 'idle', code: null, link: null, username: null, message: '', slot: null };
let loginChild;
let loginTimer;
let loginPreparing = false;
const LOGIN_WAIT_MS = 15 * 60_000;
const awaitingSignIn = attempt => attempt.state === 'starting' || attempt.state === 'waiting';

function primarySlot() {
  const p = config.primary;
  return {
    id: p.username.toLowerCase(), name: p.username, username: p.username, profile: config.templateProfileName,
    primary: true, autoAfk: primaryAutoAfk, startMode: primaryStartMode, serverAddress: primaryServerAddress, joinAfk: primaryJoinAfk, display: p.display, socket: p.socket, stateDir: p.stateDir,
    memoryMaxMiB: config.primaryMemoryMaxMiB, createdAt: 0,
  };
}
const allSlots = () => [primarySlot(), ...slots];
const slotForId = id => allSlots().find(slot => slot.id === id);

function slotPaths(slot) {
  const dir = join(slotsDir, slot.id);
  const home = join(dir, 'home');
  const data = join(home, 'data');
  const mc = join(home, 'mc');
  const instance = join(mc, 'fabric-1.21.11-0.20.1');
  const runtimeDir = join(config.runtimeDir, slot.id);
  return {
    dir, home, data, mc, instance,
    profiles: join(data, 'profiles'),
    camera: join(dir, 'camera'),
    balance: join(dir, 'rendered-afk-balance.json'),
    renderer: join(dir, 'renderer.json'),
    runtimeDir,
    socket: join(runtimeDir, 'control.sock'),
    sessionLock: join(runtimeDir, 'session.lock'),
    gameLog: join(instance, 'logs', 'latest.log'),
    mods: join(instance, 'mods'),
  };
}
const slotSocket = slot => slot.primary ? config.primary.socket : slotPaths(slot).socket;

async function loadRegistry() {
  try {
    const raw = JSON.parse(await readFile(registryFile, 'utf8'));
    if (typeof raw.primaryAutoAfk === 'boolean') primaryAutoAfk = raw.primaryAutoAfk;
    primaryJoinAfk = raw.primaryJoinAfk === true;
    if (raw.primaryStartMode === 'idle') primaryStartMode = 'idle';
    primaryServerAddress = parsePublicServerAddress(raw.primaryServerAddress)?.address;
    if (primaryServerAddress) primaryStartMode = 'idle';
    if (!Array.isArray(raw.slots)) throw new Error('registry has no slots');
    for (const item of raw.slots) {
      if (SLOT_ID.test(item?.id) && USERNAME.test(item?.username ?? '') && item.id === item.username.toLowerCase() && Number.isInteger(item?.display)) {
        const proxy = item.proxy === undefined ? undefined : validateProxy(item.proxy);
        if (item.proxy !== undefined && !proxy) console.warn(`Fleet slot ${item.id} proxy settings were ignored.`);
        // A saved custom address that no longer validates must not fall back to the default.
        const custom = item.serverAddress !== undefined;
        const serverAddress = parsePublicServerAddress(item.serverAddress)?.address;
        if (custom && !serverAddress) console.warn(`Fleet slot ${item.id} has an invalid server address; it will stay off.`);
        slots.push({ joinAfk: item.joinAfk === true, startMode: custom || item.startMode === 'idle' ? 'idle' : 'script', ...(custom ? { serverAddress: serverAddress ?? item.serverAddress } : {}), id: item.id, name: item.name || item.username, username: item.username, profile: config.templateProfileName, autoAfk: item.autoAfk !== false && (!custom || Boolean(serverAddress)), createdAt: item.createdAt || Date.now(), display: item.display, ...(proxy ? { proxy } : {}) });
      }
    }
    // Repair duplicate or reserved displays before new slots are allocated.
    const seen = new Set([config.primary.display]);
    let next = config.displayBase;
    for (const slot of slots) {
      if (seen.has(slot.display)) { while (seen.has(next)) next++; slot.display = next; }
      seen.add(slot.display);
    }
  } catch (error) {
    if (error.code !== 'ENOENT') console.warn(`Fleet registry reset: ${error.message}`);
  }
}
async function saveRegistry() {
  const temporary = `${registryFile}-${randomUUID()}.json`;
  const saved = {
    primaryAutoAfk,
    primaryStartMode,
    primaryJoinAfk,
    ...(primaryServerAddress ? { primaryServerAddress } : {}),
    slots: slots.map(({ id, name, username, profile, autoAfk, startMode, serverAddress, joinAfk, createdAt, display, proxy }) => ({ id, name, username, profile, autoAfk, startMode, joinAfk: joinAfk === true, ...(serverAddress ? { serverAddress } : {}), createdAt, display, ...(proxy ? { proxy } : {}) })),
  };
  await writeFile(temporary, JSON.stringify(saved, null, 2), { mode: 0o600 });
  await rename(temporary, registryFile);
}

async function copyProfile(slot, paths) {
  const profile = JSON.parse(await readFile(config.templateProfile, 'utf8'));
  if (profile?.path) profile.path.sourcePath = paths.mc;
  const currentTarget = profile?.target?.data?.currentTarget;
  if (currentTarget) currentTarget.sourcePath = paths.mc;
  await writeFile(join(paths.profiles, `${config.templateProfileName}.json`), JSON.stringify(profile, null, 2) + '\n', { mode: 0o600 });
}

async function prepareSlotFiles(slot, sourceData) {
  const paths = slotPaths(slot);
  await rm(paths.dir, { recursive: true, force: true });
  await mkdir(slotsDir, { recursive: true, mode: 0o700 });
  await mkdir(paths.home, { recursive: true, mode: 0o700 });
  await mkdir(paths.mc, { recursive: true, mode: 0o700 });
  await mkdir(paths.camera, { recursive: true, mode: 0o700 });
  // Template supplies caches and profile scaffolding; auth comes only from this login.
  await cp(config.templateData, paths.data, { recursive: true, preserveTimestamps: false });
  await rm(join(paths.data, '.auth'), { recursive: true, force: true });
  await rm(join(paths.data, 'processes'), { recursive: true, force: true });
  await rm(join(paths.data, 'profiles'), { recursive: true, force: true });
  await mkdir(join(paths.data, 'processes'), { recursive: true, mode: 0o700 });
  await mkdir(paths.profiles, { recursive: true, mode: 0o700 });
  const loginAuth = join(sourceData, '.auth');
  if (await lstat(loginAuth).then(() => true, () => false)) {
    await cp(loginAuth, join(paths.data, '.auth'), { recursive: true, preserveTimestamps: false });
  }
  for (const [name, target] of [['assets', config.gameAssets], ['libraries', config.gameLibraries], ['versions', config.gameVersions]]) {
    await symlink(target, join(paths.mc, name), 'dir');
  }
  const quickPlay = join(config.templateRoot, 'quickPlay');
  if (await lstat(quickPlay).then(() => true, () => false)) await cp(quickPlay, join(paths.mc, 'quickPlay'), { recursive: true });
  await cp(config.templateGame, paths.instance, {
    recursive: true, preserveTimestamps: false,
    filter: source => {
      const name = source.split(/[\\/]/).pop();
      return name !== '.fabric' && name !== 'logs' && name !== 'saves';
    },
  });
  await mkdir(join(paths.instance, 'logs'), { recursive: true, mode: 0o700 });
  await copyProfile(slot, paths);
  try { await cp(join(config.templateData, '..', '..', 'rendered-afk-balance.json'), paths.balance, { preserveTimestamps: false }); } catch {}
}

function launcherArgs(home, data, mc) {
  return [
    `-Duser.home=${home}`, `-Dhmc.files.location=${data}`, `-Dhmc.files.mc=${mc}`,
    '-Dhmc.files.mc-detect=false', '-Dhmc.jline.enabled=false', '-Dhmc.log.file=false',
    '-Dhmc.java.download=false', '-Dhmc.updater.enabled=false',
    `-Dhmc.java.versions=${dirname(dirname(config.java))}`,
  ];
}

async function selectAccount(slot) {
  const paths = slotPaths(slot);
  const home = paths.home;
  const env = { ...process.env, HOME: home, USERPROFILE: home, APPDATA: join(home, 'config'), LOCALAPPDATA: paths.data, XDG_CONFIG_HOME: join(home, 'config'), XDG_DATA_HOME: paths.data, XDG_CACHE_HOME: join(home, 'cache') };
  const result = await new Promise(resolve => {
    const child = spawn(config.launcher, [...launcherArgs(home, paths.data, paths.mc), 'account', '--provider=default', 'select', slot.username], { cwd: paths.dir, env, stdio: ['ignore', 'pipe', 'pipe'] });
    let output = '';
    const capture = chunk => { output = (output + chunk.toString('utf8')).slice(-8000); };
    child.stdout.on('data', capture); child.stderr.on('data', capture);
    const timer = setTimeout(() => child.kill(), 30_000);
    child.once('error', () => { clearTimeout(timer); resolve({ code: 1, output }); });
    child.once('close', code => { clearTimeout(timer); resolve({ code, output }); });
  });
  if (result.code !== 0) throw new Error(`HeadlessMC could not select ${slot.username}: ${result.output.slice(-160).trim() || `exit ${result.code}`}`);
}

function rendererConfig(slot) {
  const paths = slotPaths(slot);
  return {
    stateDir: paths.dir,
    runtimeDir: paths.runtimeDir,
    sessionLock: paths.sessionLock,
    socket: paths.socket,
    launcher: config.launcher,
    java: config.java,
    profileDir: paths.profiles,
    profile: config.templateProfileName,
    server: config.server,
    display: slot.display,
    gameLog: paths.gameLog,
    logConfig: config.logConfig,
    cameraWorker: config.cameraWorker,
    cameraDir: paths.camera,
    modDir: paths.mods,
    modLock: config.modLock,
    balanceHistoryFile: paths.balance,
    restartVerifiedLocalCrash: false,
    chatEnabled: true,
    ...(slot.proxy ? { proxy: slot.proxy, proxyShim: config.proxyShim } : {}),
  };
}

async function createSlot(username, sourceData) {
  const id = username.toLowerCase();
  if (!USERNAME.test(username) || !SLOT_ID.test(id)) throw new Error('Invalid Minecraft username.');
  const existing = slots.find(item => item.id === id);
  if (existing) return existing;
  const usedDisplays = new Set(allSlots().map(item => item.display));
  let display = config.displayBase;
  while (usedDisplays.has(display)) display++;
  const slot = { id, name: username, username, profile: config.templateProfileName, autoAfk: false, startMode: 'script', createdAt: Date.now(), display };
  const paths = slotPaths(slot);
  await prepareSlotFiles(slot, sourceData);
  await selectAccount(slot);
  await writeFile(paths.renderer, JSON.stringify(rendererConfig(slot), null, 2), { mode: 0o600 });
  slots.push(slot);
  await saveRegistry();
  await startSlot(slot);
  return slot;
}

async function setSlotProxy(slot, raw) {
  if (slot.primary) throw new Error('The primary slot stays direct; its managed service is not touched by the fleet.');
  const proxy = parseProxyUrl(raw);
  const previous = slot.proxy;
  if (proxy) slot.proxy = proxy; else delete slot.proxy;
  try {
    const paths = slotPaths(slot);
    await writeFile(paths.renderer, JSON.stringify(rendererConfig(slot), null, 2), { mode: 0o600 });
    await saveRegistry();
  } catch (error) {
    if (previous) slot.proxy = previous; else delete slot.proxy;
    throw error;
  }
  if (JSON.stringify(proxy) !== JSON.stringify(previous ?? null) && slot.proc) {
    await stopSlotProcess(slot);
    await startSlot(slot);
  }
  return proxyView(slot.proxy);
}

async function slotStatus(slot) {
  try { return await unixJson(slotSocket(slot), '/v1/session', { timeout: 2500 }); }
  catch { return null; }
}

async function startSlot(slot) {
  if (slot.primary || shuttingDown || slot.proc || slot.stopping) return { ok: true };
  const admission = await slotAdmission().catch(() => ({ ok: false, reason: 'Waiting for RAM telemetry.' }));
  if (!admission.ok) {
    if (slot.startBlocked !== admission.reason) console.log(`Fleet slot ${slot.id} waiting: ${admission.reason}`);
    slot.startBlocked = admission.reason;
    return admission;
  }
  slot.startBlocked = null;
  const paths = slotPaths(slot);
  await rm(paths.runtimeDir, { recursive: true, force: true });
  await mkdir(paths.runtimeDir, { recursive: true, mode: 0o700 });
  await chmod(paths.runtimeDir, 0o700);
  const child = spawn(process.execPath, [config.controller, paths.renderer], { cwd: paths.dir, stdio: ['ignore', 'inherit', 'inherit'], env: { ...process.env, HOME: paths.home, USERPROFILE: paths.home } });
  slot.proc = child;
  slot.startedAt = Date.now();
  child.once('exit', (code, signal) => {
    if (slot.proc === child) slot.proc = undefined;
    console.warn(`Fleet slot ${slot.id} renderer exited (${code ?? signal ?? 'unknown'}).`);
    if (!shuttingDown && !slot.stopping && slots.includes(slot)) {
      setTimeout(() => { if (!shuttingDown && !slot.stopping && slots.includes(slot)) void startSlot(slot).catch(error => console.warn(`Fleet slot ${slot.id} restart failed: ${error.message}`)); }, 5000).unref();
    }
  });
  return { ok: true };
}

async function stopSlotProcess(slot, timeoutMs = 20_000) {
  if (slot.primary) return;
  slot.startBlocked = null;
  slot.stopping = true;
  const child = slot.proc;
  if (child && child.exitCode === null) {
    try { child.kill('SIGTERM'); } catch {}
    const deadline = Date.now() + timeoutMs;
    while (child.exitCode === null && Date.now() < deadline) await wait(200);
    if (child.exitCode === null) { try { child.kill('SIGKILL'); } catch {} }
  }
  slot.proc = undefined;
  slot.stopping = false;
}

async function removeSlot(slot) {
  if (slot.primary) throw new Error('The primary slot cannot be removed.');
  const index = slots.indexOf(slot);
  if (index < 0) return false;
  await stopSlotProcess(slot);
  slots.splice(index, 1);
  await rm(slotPaths(slot).dir, { recursive: true, force: true });
  await rm(slotPaths(slot).runtimeDir, { recursive: true, force: true });
  await saveRegistry();
  return true;
}

async function cgroupMiB(path) {
  try { return Math.round(Number((await readFile(path, 'utf8')).trim()) / 1048576); }
  catch { return 0; }
}

async function treeMiB(rootPid) {
  if (!Number.isInteger(rootPid) || rootPid <= 1) return 0;
  const pids = (await readdir('/proc')).filter(n => /^\d+$/.test(n));
  const children = new Map();
  for (const pid of pids) {
    try {
      const stat = await readFile(`/proc/${pid}/stat`, 'utf8');
      const fields = stat.slice(stat.lastIndexOf(')') + 2).split(' ');
      const ppid = Number(fields[1]);
      const list = children.get(ppid) ?? []; list.push(Number(pid)); children.set(ppid, list);
    } catch {}
  }
  const queue = [rootPid], seen = new Set();
  let pages = 0;
  while (queue.length) {
    const pid = queue.shift();
    if (seen.has(pid)) continue;
    seen.add(pid);
    try {
      const statm = (await readFile(`/proc/${pid}/statm`, 'utf8')).trim().split(' ');
      if (statm.length > 1) pages += Number(statm[1]);
    } catch {}
    for (const child of children.get(pid) ?? []) queue.push(child);
  }
  return Math.round(pages * 4096 / 1048576);
}

async function slotMemoryMiB(slot) {
  if (slot.primary) return cgroupMiB(config.primary.cgroup);
  return treeMiB(slot.proc?.pid);
}

async function hostMemory() {
  const raw = await readFile('/proc/meminfo', 'utf8');
  const total = Number(raw.match(/^MemTotal:\s+(\d+)/m)?.[1] ?? 0);
  const available = Number(raw.match(/^MemAvailable:\s+(\d+)/m)?.[1] ?? 0);
  let limit = 0;
  try { limit = Number((await readFile('/sys/fs/cgroup/memory.max', 'utf8')).trim()) || 0; } catch {}
  return {
    totalMiB: Math.round(total / 1024), usedMiB: Math.round((total - available) / 1024), availableMiB: Math.round(available / 1024),
    limitMiB: limit ? Math.round(limit / 1048576) : null,
  };
}

async function cgroupAvailableMiB() {
  try {
    const max = (await readFile('/sys/fs/cgroup/memory.max', 'utf8')).trim();
    if (max === 'max') return null;
    const cap = Number(max);
    const current = Number((await readFile('/sys/fs/cgroup/memory.current', 'utf8')).trim());
    if (!Number.isFinite(cap) || !Number.isFinite(current)) return null;
    return Math.max(0, Math.ceil((cap - current) / 1048576));
  } catch { return null; }
}

async function slotAdmission() {
  const host = await hostMemory();
  return admitSlot({
    hostAvailableMiB: host.availableMiB,
    cgroupAvailableMiB: await cgroupAvailableMiB(),
    slotMemoryMaxMiB: config.slotMemoryMaxMiB,
    headroomMiB: config.memoryHeadroomMiB ?? DEFAULT_MEMORY_HEADROOM_MIB,
  });
}

async function fleetStatus() {
  const out = await Promise.all(allSlots().map(async slot => {
    const waiting = !slot.primary && !slot.proc && Boolean(slot.startBlocked);
    const view = waiting ? null : await slotStatus(slot);
    const ready = Boolean(view && Number.isSafeInteger(view.sampledAt) && Date.now() - view.sampledAt < 9000);
    const status = waiting ? 'Waiting' : ['Stopped', 'Starting', 'Running', 'Stopping', 'Error'].includes(view?.status) ? view.status : 'Error';
    return {
      id: slot.id, name: slot.name, username: slot.username, profile: slot.profile, primary: slot.primary === true,
      status, sampledAt: Number.isSafeInteger(view?.sampledAt) ? view.sampledAt : 0,
      inWorld: ready && status === 'Running' ? view.inWorld === true : null,
      cameraReady: ready && view?.cameraReady === true,
      afk: ready && view?.afk ? view.afk : undefined,
      autoAfk: slot.autoAfk !== false,
      startMode: slot.startMode, serverAddress: slot.serverAddress ?? config.server, customServer: Boolean(slot.serverAddress), joinAfk: slot.joinAfk === true,
      proxy: proxyView(slot.proxy),
      memoryMiB: await slotMemoryMiB(slot), memoryMaxMiB: slot.primary ? config.primaryMemoryMaxMiB : config.slotMemoryMaxMiB,
      processAlive: slot.primary ? ready : Boolean(slot.proc && slot.proc.exitCode === null),
      ...(waiting ? { waitingReason: slot.startBlocked } : {}),
    };
  }));
  return { slots: out, host: await hostMemory(), server: config.server };
}

async function autoAfkSweep() {
  if (shuttingDown) return;
  const now = Date.now();
  for (const slot of allSlots()) {
    if (slot.primary || slot.proc || slot.stopping || !slot.startBlocked || shuttingDown) continue;
    await startSlot(slot).catch(error => console.warn(`Fleet slot ${slot.id} start retry failed: ${error.message}`));
  }
  for (const slot of allSlots()) {
    if (slot.autoAfk === false || slot.stopping) continue;
    const view = await slotStatus(slot);
    if (!view) continue;
    const afk = view.afk;
    const idle = slot.startMode === 'idle';
    if (view.status === 'Running' && view.inWorld === true) {
      if (idle) continue;
      if (afk?.active === true) { slot.lastAfkTry = 0; continue; }
      if (afk?.flow === 'waiting-for-world-and-target') continue;
      if (now - (slot.lastAfkTry || 0) < 30_000) continue;
      slot.lastAfkTry = now;
      try { await unixJson(slotSocket(slot), '/v1/session', { method: 'POST', payload: { action: 'start-afk' }, timeout: 9000 }); }
      catch (error) { console.warn(`Fleet auto-AFK for ${slot.id} failed: ${error.message}`); }
    } else if (view.status === 'Stopped' && Date.now() - slot.createdAt < 600000) { // first start of a new client only; crash and disconnect restarts belong to mch-afk-reconnect
      if (now - (slot.lastStartTry || 0) < 20_000) continue;
      if (!idle && afk?.flow === 'waiting-for-world-and-target') continue;
      // Re-read intent: the owner may have stopped or changed this slot while status was in flight.
      const live = slotForId(slot.id);
      if (!live || live.autoAfk === false) continue;
      slot.lastStartTry = now;
      try { await unixJson(slotSocket(slot), '/v1/session', { method: 'POST', payload: startPayload(live, live.startMode === 'idle' ? 'start' : 'start-afk'), timeout: 9000 }); }
      catch (error) { console.warn(`Fleet auto-start for ${slot.id} failed: ${error.message}`); }
    }
  }
}

function stopLogin(reason = '') {
  clearTimeout(loginTimer);
  if (loginChild && loginChild.exitCode === null) { try { process.kill(-loginChild.pid, 'SIGTERM'); } catch { try { loginChild.kill('SIGTERM'); } catch {} } }
  loginChild = undefined;
  if (awaitingSignIn(login) || login.state === 'provisioning') {
    Object.assign(login, { state: 'idle', message: reason, code: null, link: null, expiresAt: null });
  }
}

function armLoginTimeout(attempt, reason) {
  clearTimeout(loginTimer);
  loginTimer = setTimeout(() => {
    if (login === attempt && awaitingSignIn(attempt)) stopLogin(reason);
  }, LOGIN_WAIT_MS);
  loginTimer.unref();
}

async function beginLogin() {
  if (loginPreparing || loginChild || awaitingSignIn(login) || login.state === 'provisioning') return;
  const attempt = login = { state: 'starting', code: null, link: null, username: null,
    message: 'Starting Microsoft device sign-in...', slot: null, startedAt: Date.now(), expiresAt: null };
  loginPreparing = true;
  try {
    await rm(loginRoot, { recursive: true, force: true });
    await mkdir(join(loginRoot, 'home', 'mc'), { recursive: true, mode: 0o700 });
    await mkdir(loginData, { recursive: true, mode: 0o700 });
  } catch {
    if (awaitingSignIn(attempt)) Object.assign(attempt, { state: 'error', message: 'Fieldstation could not prepare Microsoft sign-in.' });
    return;
  } finally { loginPreparing = false; }
  if (!awaitingSignIn(attempt)) return;
  let buffer = '';
  const home = join(loginRoot, 'home');
  const child = spawn(config.launcher, [
    ...launcherArgs(home, loginData, join(home, 'mc')),
    'account', '--provider=default', 'login', '--method=default',
  ], { detached: true, stdio: ['ignore', 'pipe', 'pipe'], cwd: loginRoot, env: { ...process.env, HOME: home, USERPROFILE: home, APPDATA: join(home, 'config'), LOCALAPPDATA: loginData, XDG_CONFIG_HOME: join(home, 'config'), XDG_DATA_HOME: loginData, XDG_CACHE_HOME: join(home, 'cache') } });
  loginChild = child;
  const onOutput = chunk => {
    if (login !== attempt || loginChild !== child || !awaitingSignIn(attempt)) return;
    buffer = (buffer + chunk.toString('utf8')).slice(-8000);
    const match = buffer.match(/Logged in to account ([A-Za-z0-9_]{3,16}) successfully!/);
    if (match) {
      const username = match[1];
      Object.assign(attempt, { state: 'provisioning', username, message: `Signed in as ${username}. Creating slot...`,
        code: null, link: null, expiresAt: null });
      clearTimeout(loginTimer);
      loginChild = undefined;
      void (async () => {
        let outcome;
        try {
          // Let HeadlessMC flush the refreshed account token before its data is copied.
          const deadline = Date.now() + 5000;
          while (child.exitCode === null && child.signalCode === null && Date.now() < deadline) await wait(100);
          if (child.exitCode === null && child.signalCode === null) { try { process.kill(-child.pid, 'SIGTERM'); } catch { try { child.kill('SIGTERM'); } catch {} } }
          if (shuttingDown || login !== attempt || attempt.state !== 'provisioning') return;
          const existingSlot = slots.find(item => item.id === username.toLowerCase()) || (primarySlot().id === username.toLowerCase() ? primarySlot() : null);
          const slot = existingSlot ?? await createSlot(username, loginData);
          // Signing in never joins a server or changes an existing slot's choice.
          outcome = { state: 'idle', slot: slot.id, message: existingSlot ? `${username} already has a slot.` : `Added ${username}.` };
        } catch {
          outcome = { state: 'error', message: 'Sign-in succeeded, but Fieldstation could not finish creating the slot.' };
        } finally {
          await rm(loginRoot, { recursive: true, force: true }).catch(() => {});
          if (outcome && login === attempt && attempt.state === 'provisioning') Object.assign(attempt, outcome);
        }
      })();
      return;
    }
    if (attempt.state !== 'starting') return;
    const device = buffer.match(/https:\/\/www\.microsoft\.com\/link\?otc=([A-Za-z0-9-]{5,20})(?=\s|$)/);
    if (device) {
      Object.assign(attempt, { state: 'waiting', code: device[1], link: 'https://www.microsoft.com/link',
        message: 'Waiting for Microsoft device sign-in...', expiresAt: Date.now() + LOGIN_WAIT_MS });
      armLoginTimeout(attempt, 'Fieldstation timed out waiting for Microsoft sign-in. Request a new code to try again.');
    }
  };
  child.stdout.on('data', onOutput);
  child.stderr.on('data', onOutput);
  child.once('error', () => {
    if (login !== attempt || loginChild !== child || !awaitingSignIn(attempt)) return;
    stopLogin('Microsoft sign-in could not start.');
    attempt.state = 'error';
  });
  child.once('close', code => {
    if (login !== attempt || loginChild !== child || !awaitingSignIn(attempt)) return;
    loginChild = undefined;
    stopLogin(`Microsoft sign-in ended (${code ?? 'closed'}) before completing.`);
  });
  armLoginTimeout(attempt, 'Microsoft did not provide a sign-in code before Fieldstation timed out.');
}

function loginView() {
  const expiresAt = login.expiresAt ?? null;
  return { state: login.state, code: login.code, link: login.link, username: login.username, message: login.message,
    slot: login.slot, startedAt: login.startedAt ?? null, expiresAt,
    remainingMs: expiresAt === null ? null : Math.max(0, expiresAt - Date.now()) };
}

// Default-server launches keep the original one-key payload.
const startPayload = (slot, action) => ({ action,
  ...(action === 'start' && slot.serverAddress ? { server: slot.serverAddress } : {}),
  ...(['start', 'start-afk'].includes(action) && slot.joinAfk ? { onJoinAfk: true } : {}) });

function saveIntent(slot, intent) {
  Object.assign(slot, intent);
  if (slot.primary) {
    if ('autoAfk' in intent) primaryAutoAfk = intent.autoAfk;
    if ('startMode' in intent) primaryStartMode = intent.startMode;
    if ('serverAddress' in intent) primaryServerAddress = intent.serverAddress;
    if ('joinAfk' in intent) primaryJoinAfk = intent.joinAfk;
  }
  return saveRegistry();
}

async function runSlotAction(slot, action) {
  if (slot.serverAddress && ['start-afk', 'afk-start'].includes(action)) throw new Error('The AFK script only runs on DonutSMP.');
  const before = { autoAfk: slot.autoAfk, startMode: slot.startMode };
  const intent = {
    start: { autoAfk: true, startMode: 'idle' },
    'start-afk': { autoAfk: true, startMode: 'script' },
    'afk-start': { autoAfk: true, startMode: 'script' },
    'afk-stop': { startMode: 'idle' }, // stays connected, script off
    stop: { autoAfk: false },
  }[action];
  // Saved first so the sweep never acts on the previous choice.
  await saveIntent(slot, intent);
  try { await unixJson(slotSocket(slot), '/v1/session', { method: 'POST', payload: startPayload(slot, action), timeout: 9000 }); }
  catch (error) {
    // A failed stop must still stay stopped.
    if (action !== 'stop') await saveIntent(slot, before);
    throw error;
  }
  return { ok: true, accepted: true };
}

async function setSlotServer(slot, raw) {
  let address;
  if (raw !== null) {
    const parsed = parsePublicServerAddress(raw);
    if (!parsed) throw new Error('Enter a public server hostname or IPv4 address, with an optional :port.');
    if (parsed.address !== parsePublicServerAddress(config.server)?.address) address = parsed.address;
  }
  const view = await slotStatus(slot);
  if (!['Stopped', 'Error'].includes(view?.status)) throw new Error('Disconnect this account before changing its server.');
  // Saving never connects: the owner picks a start button afterwards.
  await saveIntent(slot, { serverAddress: address, autoAfk: false, startMode: address ? 'idle' : slot.startMode });
  return address ?? config.server;
}

const server = createServer(async (req, res) => {
  try {
    if (req.socket.remoteAddress) return reply(res, 403, { error: 'Local socket only.' });
    const url = new URL(req.url, 'http://local');
    if (req.method === 'GET' && url.pathname === '/v1/fleet/status') return reply(res, 200, await fleetStatus());
    if (req.method === 'GET' && url.pathname === '/v1/fleet/login') return reply(res, 200, loginView());
    if (req.method === 'POST' && url.pathname === '/v1/fleet/login') {
      const input = await tinyBody(req);
      if (input.action === 'start') { await beginLogin(); return reply(res, 200, loginView()); }
      if (input.action === 'cancel') { if (awaitingSignIn(login)) stopLogin('Sign-in cancelled.'); return reply(res, 200, loginView()); }
      return reply(res, 400, { error: 'Unknown login action.' });
    }
    if (req.method === 'POST' && url.pathname === '/v1/fleet/action') {
      const input = await tinyBody(req);
      const slot = slotForId(input.slot);
      if (!slot || !RUN_ACTIONS.has(input.action)) return reply(res, 400, { error: 'Choose a fleet slot action.' });
      try { return reply(res, 200, await runSlotAction(slot, input.action)); }
      catch (error) { return reply(res, 503, { error: error.message }); }
    }
    if (req.method === 'GET' && url.pathname === '/v1/fleet/telemetry') {
      const slot = slotForId(url.searchParams.get('slot'));
      if (!slot) return reply(res, 404, { error: 'Fleet slot not found.' });
      try { return reply(res, 200, await unixJson(slotSocket(slot), '/v1/telemetry', { timeout: 4000 })); }
      catch (error) { return reply(res, 503, { error: error.message }); }
    }
    if (url.pathname === '/v1/fleet/chat') {
      const input = req.method === 'POST' ? await tinyBody(req) : { slot: url.searchParams.get('slot') };
      const slot = slotForId(input.slot);
      if (!slot) return reply(res, 404, { error: 'Fleet slot not found.' });
      const payload = req.method === 'POST' ? Object.fromEntries(Object.entries(input).filter(([key]) => key !== 'slot')) : undefined;
      try { return reply(res, 200, await unixJson(slotSocket(slot), '/v1/chat', { method: payload === undefined ? 'GET' : 'POST', payload, timeout: 4000 })); }
      catch (error) { return reply(res, 503, { error: error.message }); }
    }
    if (req.method === 'POST' && url.pathname === '/v1/fleet/remove') {
      const input = await tinyBody(req);
      const slot = slotForId(input.slot);
      if (!slot) return reply(res, 404, { error: 'Fleet slot not found.' });
      if (slot.primary) return reply(res, 409, { error: 'The primary slot cannot be removed.' });
      await removeSlot(slot);
      return reply(res, 200, { ok: true });
    }
    if (req.method === 'POST' && url.pathname === '/v1/fleet/server') {
      const input = await tinyBody(req);
      const slot = slotForId(input.slot);
      if (!slot) return reply(res, 404, { error: 'Fleet slot not found.' });
      if (input.address !== null && typeof input.address !== 'string') return reply(res, 400, { error: 'Enter a server address.' });
      return reply(res, 200, { ok: true, address: await setSlotServer(slot, input.address) });
    }
    if (req.method === 'POST' && url.pathname === '/v1/fleet/join-afk') {
      const input = await tinyBody(req);
      const slot = slotForId(input.slot);
      if (!slot) return reply(res, 404, { error: 'Fleet slot not found.' });
      if (typeof input.enabled !== 'boolean') return reply(res, 400, { error: 'Choose on or off.' });
      await saveIntent(slot, { joinAfk: input.enabled }); // applies from the next join
      return reply(res, 200, { ok: true, enabled: input.enabled });
    }
    if (req.method === 'POST' && url.pathname === '/v1/fleet/proxy') {
      const input = await tinyBody(req);
      const slot = slotForId(input.slot);
      if (!slot) return reply(res, 404, { error: 'Fleet slot not found.' });
      if (typeof input.proxy !== 'string') return reply(res, 400, { error: 'Enter a proxy URL or an empty string.' });
      try { return reply(res, 200, { ok: true, proxy: await setSlotProxy(slot, input.proxy) }); }
      catch (error) { return reply(res, slot.primary ? 409 : 400, { error: error.message }); }
    }
    return reply(res, 404, { error: 'Unknown fleet route.' });
  } catch (error) {
    return reply(res, 400, { error: error.message || 'Fleet request failed.' });
  }
});

process.umask(0o077);
await loadRegistry();
for (const slot of slots) {
  await stopSlotProcess(slot, 1000).catch(() => {});
  await startSlot(slot);
}

try { await unlink(config.socket); } catch {}
await new Promise((resolve, reject) => { server.once('error', reject); server.listen(config.socket, resolve); });
await chmod(config.socket, 0o600);
const sweep = setInterval(() => { void autoAfkSweep().catch(error => console.warn(`Fleet sweep failed: ${error.message}`)); }, 15_000);
sweep.unref();
setTimeout(() => { void autoAfkSweep().catch(() => {}); }, 2500).unref();
console.log(`Rendered fleet broker listening with ${allSlots().length} slot(s).`);

async function shutdown() {
  if (shuttingDown) return;
  shuttingDown = true;
  clearInterval(sweep);
  stopLogin();
  await Promise.allSettled(slots.map(slot => stopSlotProcess(slot)));
  await new Promise(resolve => {
    server.close(resolve);
    server.closeIdleConnections?.();
    setTimeout(() => { server.closeAllConnections?.(); resolve(); }, 1500).unref();
  });
  await unlink(config.socket).catch(() => {});
  process.exit(0);
}
for (const signal of ['SIGTERM', 'SIGINT']) process.once(signal, () => void shutdown());
