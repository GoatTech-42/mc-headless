'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { randomUUID, createHash } = require('node:crypto');
const { execFile } = require('node:child_process');
const { promisify } = require('node:util');
const { parse: parseToml } = require('smol-toml');
const lock = require('./mods/lock.json');
const baselineOptions = fs.readFileSync(path.join(__dirname, 'mods', 'admin-options.txt'), 'utf8');
const inspect = promisify(execFile);
const inspector = path.join(__dirname, 'mods', 'admin-inspect.py');
const JS_ARCHIVE_LIMIT = 24 * 1024 * 1024;
const LIBRARY_LIMIT = 256 * 1024 * 1024;
const TEXT_LIMIT = 48 * 1024;
const SCRIPT_LIMIT = 24 * 1024;
const SCRIPT_NAME = /^[a-z][a-z0-9_]{0,39}\.py$/;
const INSTALLED_NAMES = new Set(['afk.py','apikey.py','grinder.py','telemetry.py']);
const HASH = /^[a-f0-9]{64}$/;
const UUID = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/;
const JAR_NAME = /^[A-Za-z0-9][A-Za-z0-9._+-]{0,119}\.jar$/i;
const MOD_ID = /^[a-z][a-z0-9_-]{1,63}$/;
const SAFE_PART = /^[A-Za-z0-9_][A-Za-z0-9_. -]{0,79}$/;
const SENSITIVE = /(?:^|[._ -])(?:auth|accounts?|credentials?|secrets?|tokens?|passwords?|apikey|api[._ -]key|keystore|session)(?:[._ -]|$)/i;
const protectedOptions = new Set('renderDistance graphics graphicsMode maxFps particles entityShadows ao renderClouds simulationDistance entityDistanceScaling mipmapLevels biomeBlendRadius enableVsync fullscreen bobView hudHidden masterVolume fov pauseOnLostFocus onboardAccessibility vsync'.split(' '));
const sha = value => createHash('sha256').update(value).digest('hex');
const decode = bytes => new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes);
const absent = e => e.code === 'ENOENT';
function stop(status, message) { throw Object.assign(new Error(message), { status }); }

function regular(file, limit, { missing = false, data = true } = {}) {
  let fd;
  try {
    fd = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK);
    const info = fs.fstatSync(fd);
    if (!info.isFile() || info.nlink !== 1) stop(404, 'File is not available');
    if (info.size > limit) stop(413, 'File is too large');
    if (!data) return info.size;
    const bytes = Buffer.alloc(Math.min(info.size + 1, limit + 1));
    let read = 0, n;
    while (read < bytes.length && (n = fs.readSync(fd, bytes, read, bytes.length - read, read))) read += n;
    if (read !== info.size) stop(409, 'File changed while it was being read');
    return bytes.subarray(0, read);
  } catch (e) {
    if (missing && absent(e)) return null;
    if (e.code === 'ELOOP' || e.code === 'ENOTDIR' || absent(e)) stop(404, 'File is not available');
    throw e;
  } finally { if (fd !== undefined) fs.closeSync(fd); }
}
function directory(dir, create = false) {
  if (create) { try { fs.mkdirSync(dir, { mode: 0o700 }); } catch (e) { if (e.code !== 'EEXIST') throw e; } }
  const info = fs.lstatSync(dir);
  if (!info.isDirectory() || info.isSymbolicLink() || fs.realpathSync(dir) !== dir) stop(404, 'Directory is not available');
  return dir;
}
function syncDir(dir) { const fd = fs.openSync(dir, 'r'); try { fs.fsyncSync(fd); } finally { fs.closeSync(fd); } }
function atomic(target, data) {
  const tmp = path.join(path.dirname(target), '.mch-save-' + randomUUID());
  const fd = fs.openSync(tmp, 'wx', 0o600);
  try {
    try { fs.writeFileSync(fd, data); fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
    fs.renameSync(tmp, target);
    syncDir(path.dirname(target));
  } finally { try { fs.unlinkSync(tmp); } catch (e) { if (!absent(e)) throw e; } }
}
function readJson(target, fallback, limit = 2 * 1024 * 1024) {
  const bytes = regular(target, limit, { missing: true });
  return bytes ? JSON.parse(decode(bytes)) : fallback;
}
function writeJson(target, value) { atomic(target, JSON.stringify(value)); }
function cleanLabel(value, fallback, max = 120) {
  if (typeof value !== 'string') return fallback;
  const safe = value.replace(/[\p{C}\p{Zl}\p{Zp}]/gu, '').trim().slice(0, max);
  return safe || fallback;
}
function aliases(row) {
  const values = row?.provides;
  if (values == null) return [];
  if (!Array.isArray(values) || values.length > 32 || values.some(x => typeof x !== 'string' || !MOD_ID.test(x))) stop(422, 'Invalid Fabric aliases');
  return values;
}
function setIds(set, primary, provides, duplicateMessage) {
  for (const id of new Set([primary, ...provides])) {
    if (set.has(id)) stop(409, duplicateMessage);
    set.add(id);
  }
}
// Fabric metadata describes a space-separated intersection or an array of alternatives.
// These are released numeric game builds; unsupported expressions are not treated as a match.
function declaredMinecraft(value, gameVersion) {
  if (value == null) return 'Not declared';
  const ranges = Array.isArray(value) ? value : [value];
  if (!ranges.length || ranges.length > 16 || ranges.some(x => typeof x !== 'string' || !x.trim() || x.length > 150))
    stop(422, 'Invalid Minecraft version requirement');
  const running = gameVersion.split('.').map(Number);
  function term(token) {
    if (token === '*') return true;
    const match = /^(>=|<=|[=<>~^])?(\d{1,8}(?:\.\d{1,8}){0,3})(\.[xX*]|-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/.exec(token);
    if (!match) return null;
    const [, op = '=', numbers, suffix] = match;
    const required = numbers.split('.').map(Number);
    if (/^\.[xX*]$/.test(suffix || '')) return op === '=' ? required.every((n, i) => n === (running[i] || 0)) : null;
    let order = 0;
    for (let i = 0; i < Math.max(required.length, running.length) && !order; i++) order = Math.sign((running[i] || 0) - (required[i] || 0));
    if (!order && suffix) order = 1; // the exact release sorts after its prereleases
    return ({ '=': order === 0, '>=': order >= 0, '<=': order <= 0, '>': order > 0, '<': order < 0,
      '~': order >= 0 && running[0] === required[0] && (running[1] || 0) === (required[1] || 0),
      '^': order >= 0 && running[0] === required[0] })[op];
  }
  const checks = ranges.map(range => range.trim().split(/ +/).map(term));
  if (!checks.some(group => group.every(result => result === true))) {
    if (checks.some(group => group.includes(null) && !group.includes(false))) stop(422, 'Minecraft version requirement could not be checked');
    stop(422, 'JAR does not declare support for Minecraft ' + gameVersion);
  }
  return cleanLabel(ranges.join(' or '), 'Not declared', 120);
}
function configName(name) {
  if (name === 'options.txt') return true;
  const parts = typeof name === 'string' && name.length <= 200 ? name.split('/') : [];
  return parts.length >= 2 && parts.length <= 4 && parts[0] === 'config' &&
    parts.every(part => SAFE_PART.test(part) && !part.endsWith('.') && !part.endsWith(' ') && !SENSITIVE.test(part)) &&
    /\.(json|toml|properties)$/i.test(parts.at(-1));
}
function textValue(text) {
  if (typeof text !== 'string' || /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]|[\uD800-\uDFFF]/u.test(text)) stop(422, 'Use valid UTF-8 text');
  if (Buffer.byteLength(text) > TEXT_LIMIT) stop(413, 'Config files must be 48 KiB or less');
  return text;
}
function optionFields(text) {
  const values = new Map();
  for (const line of text.split(/\r?\n/)) {
    if (!line.trim()) continue;
    const match = /^([A-Za-z0-9_.+-]+):(.*)$/.exec(line);
    if (!match || values.has(match[1])) stop(422, 'Use one unique key:value per line in options.txt');
    values.set(match[1], match[2]);
  }
  return values;
}
function validateConfig(name, text, live) {
  textValue(text);
  if (name === 'options.txt') {
    if (live === null) stop(409, 'Start the game once to generate options.txt');
    const old = optionFields(live), next = optionFields(text);
    for (const key of protectedOptions) if (old.get(key) !== next.get(key)) stop(422, 'This instance manages ' + key + ' at startup');
  } else if (/\.json$/i.test(name)) {
    try { JSON.parse(text); } catch { stop(422, 'Invalid JSON'); }
  } else if (/\.toml$/i.test(name)) {
    try { parseToml(text, { maxDepth: 64 }); } catch { stop(422, 'Invalid TOML'); }
  } else if (/(?:^|[^\\])(?:\\\\)*\\u(?![\da-f]{4})/im.test(text)) {
    stop(422, 'Invalid Unicode escape in properties file');
  }
}

function adminStore({ dataDir, gameDir, gameVersion, allowlistedConfigs = [], referenceLegacy = false }) {
  const pinned = lock.profiles[gameVersion]?.mods || [];
  const legacyProfile = referenceLegacy && gameVersion === '1.21.11' ? { id: 'legacy-1.21.11', name: '1.21.11 AFK', gameVersion, readOnly: true } : null;
  const known = new Set(pinned.map(x => x.id));
  const registered = new Set(['options.txt', ...allowlistedConfigs]);
  if ([...registered].some(name => !configName(name))) throw new Error('Invalid admin config allowlist');
  const gamePath = () => directory(fs.realpathSync(gameDir));
  function root() {
    const data = fs.realpathSync(dataDir);
    const result = path.join(data, 'admin');
    if (gameDir) {
      let game;
      try { game = gamePath(); } catch (e) { if (!absent(e)) throw e; game = path.resolve(gameDir); }
      if (result === game || result.startsWith(game + path.sep) || game.startsWith(result + path.sep)) stop(503, 'Admin storage overlaps the game folder');
    }
    const area = directory(result, true);
    if (fs.statSync(area).mode & 0o077) stop(503, 'Admin storage must be private');
    return area;
  }
  const dataFile = name => path.join(root(), name);
  const jars = () => directory(dataFile('jars'), true);
  const configs = () => directory(dataFile('configs'), true);
  const drafts = () => dataFile('catalog.json');
  const baselineRoot = () => directory(path.join(directory(dataFile('baselines'), true), gameVersion), true);
  const configRoot = () => directory(path.join(configs(), gameVersion), true);
  const releases = () => directory(dataFile('releases'), true);
  const active = () => readJson(dataFile('approved.json'), null, 1024 * 1024);
  function serialized(action) {
    const hold = dataFile('write.lock');
    try { fs.mkdirSync(hold, { mode: 0o700 }); }
    catch (e) { if (e.code === 'EEXIST') stop(409, 'Another admin change is in progress'); throw e; }
    try { return action(); } finally { fs.rmdirSync(hold); }
  }
  const catalog = () => readJson(drafts(), { mods: [], profiles: [], selected: null });
  const writeCatalog = means => writeJson(drafts(), means);
  const modfile = hash => path.join(jars(), `${hash}.jar`);
  const profileName = value => {
    const name = cleanLabel(value, '', 60);
    if (!name) stop(422, 'Enter a profile name');
    return name;
  };
  function chooseMods(state, hashes) {
    if (!pinned.length) stop(409, 'No locked baseline for this game version');
    if (!Array.isArray(hashes) || hashes.length > 24 || new Set(hashes).size !== hashes.length) stop(422, 'Choose up to 24 distinct archives');
    const ids = new Set(known);
    return hashes.map(hash => {
      if (typeof hash !== 'string' || !HASH.test(hash)) stop(422, 'Choose a library archive');
      const mod = state.mods.find(x => x.hash === hash && !x.archived);
      if (!mod) stop(409, 'A profile archive is archived or missing');
      setIds(ids, mod.id, mod.provides, 'Profile contains conflicting mod IDs or aliases');
      return mod;
    });
  }
  function modifyProfile(id, body) {
    const state = catalog();
    const index = id == null ? -1 : state.profiles.findIndex(x => x.id === id);
    if (id != null && index < 0) stop(404, 'Profile not found');
    if (index < 0 && state.profiles.length >= 30) stop(409, 'Profile library is full');
    const current = state.profiles[index];
    if (current && current.revision !== body?.revision) stop(409, 'Profile changed; reload it before saving');
    if (current && current.gameVersion !== gameVersion) stop(409, 'Return to the profile’s Minecraft version to edit its jars');
    const name = profileName(body?.name);
    if (legacyProfile && name.toLowerCase() === legacyProfile.name.toLowerCase()) stop(409, 'That name is reserved for the existing setup');
    if (state.profiles.some(x => x.name.toLowerCase() === name.toLowerCase() && x.id !== id)) stop(409, 'That profile name is in use');
    chooseMods(state, body?.mods);
    const p = { id: id || randomUUID(), name, gameVersion, mods: body.mods, revision: randomUUID(), savedAt: new Date().toISOString() };
    if (current) state.profiles[index] = p;
    else state.profiles.push(p);
    writeCatalog(state);
    return p;
  }
  function select(body) {
    const state = catalog();
    if (body?.id === null || (legacyProfile && body?.id === legacyProfile.id)) state.selected = null;
    else {
      const p = state.profiles.find(x => x.id === body?.id);
      if (!p) stop(404, 'Profile not found');
      if (p.revision !== body.revision || p.gameVersion !== gameVersion) stop(409, 'Profile changed or belongs to a different game version');
      chooseMods(state, p.mods);
      state.selected = { ...p };
    }
    writeCatalog(state);
    return { selected: state.selected };
  }
  function removeProfile(id, revision) {
    const state = catalog();
    const p = state.profiles.find(x => x.id === id);
    if (!p) stop(404, 'Profile not found');
    if (referenceLegacy && scriptNames(id).length) stop(409, 'Remove the saved script drafts from this profile first');
    if (p.revision !== revision || state.selected?.id === id) stop(409, 'This profile is selected for launch or has changed');
    state.profiles = state.profiles.filter(x => x.id !== id);
    writeCatalog(state);
    return { removed: true };
  }
  function archive(hash, archived) {
    const state = catalog();
    const mod = state.mods.find(x => x.hash === hash);
    if (!mod) stop(404, 'Archive not found');
    if (typeof archived !== 'boolean') stop(422, 'Choose archive or restore');
    if (archived && [state.selected, ...state.profiles].some(p => p?.mods.includes(hash))) stop(409, 'Remove this archive from its saved and selected profiles before archiving');
    mod.archived = archived;
    writeCatalog(state);
    return mod;
  }
  async function upload(name, bytes, keep = () => true) {
    if (typeof name !== 'string' || !JAR_NAME.test(name)) stop(422, 'Use a plain .jar filename');
    if (!Buffer.isBuffer(bytes) || !bytes.length || bytes.length > JS_ARCHIVE_LIMIT) stop(422, 'Select a Fabric JAR');
    const hash = sha(bytes);
    let temp, fd;
    for (let slot = 0; slot < 2; slot++) {
      const name = path.join(jars(), '.inspection-' + slot);
      try { fd = fs.openSync(name, 'wx', 0o600); temp = name; break; }
      catch (e) { if (e.code !== 'EEXIST') throw e; }
    }
    if (!temp) stop(429, 'Wait for the other upload to finish');
    try {
      try { fs.writeFileSync(fd, bytes); } finally { fs.closeSync(fd); }
      let meta;
      try {
        const { stdout } = await inspect('python3', ['-I', inspector, temp], { timeout: 5000, maxBuffer: 256 * 1024 });
        meta = JSON.parse(stdout);
      } catch { stop(422, 'Upload a readable Fabric JAR with valid Fabric metadata'); }
      if (!keep()) stop(409, 'Upload was canceled');
      if (typeof meta.id !== 'string' || !MOD_ID.test(meta.id) || typeof meta.version !== 'string' || !cleanLabel(meta.version, '') ||
          ![null, '*', 'client'].includes(meta.environment)) stop(422, 'JAR needs valid Fabric ID, version and client-compatible environment');
      const provides = aliases(meta);
      if ([meta.id, ...provides].some(id => known.has(id))) stop(409, 'Cannot replace a locked baseline mod');
      return serialized(() => {
      const state = catalog();
      if (state.mods.some(x => x.hash === hash)) stop(409, 'This exact archive is already in the library');
      // Count actual bytes, including interrupted writes, before admitting new data.
      const installed = fs.readdirSync(jars()).filter(x => /^[a-f0-9]{64}\.jar$/.test(x));
      const total = installed.reduce((sum, item) => sum + regular(path.join(jars(), item), JS_ARCHIVE_LIMIT, { data: false }), 0);
      if (state.mods.length >= 60 || (installed.includes(`${hash}.jar`) ? total : total + bytes.length) > LIBRARY_LIMIT) stop(409, 'Private archive library is full');
      const item = {
        hash, filename: name, id: meta.id, name: cleanLabel(meta.name, meta.id), version: cleanLabel(meta.version, '', 60), provides,
        minecraft: declaredMinecraft(meta.minecraft, gameVersion),
        bytes: bytes.length, archived: false, uploadedAt: new Date().toISOString(),
      };
      fs.renameSync(temp, modfile(hash));
      temp = undefined;
      state.mods.push(item);
      writeCatalog(state);
      return item;
      });
    } finally { if (temp) { try { fs.unlinkSync(temp); } catch (e) { if (!absent(e)) throw e; } } }
  }

  const scriptRoot = () => directory(dataFile('script-versions'), true);
  function scriptProfile(id) {
    if (!UUID.test(id || '') || !catalog().profiles.some(profile => profile.id === id)) stop(404, 'Saved draft profile not found');
    return id;
  }
  function scriptDirectory(id, create = false) { return directory(path.join(scriptRoot(), scriptProfile(id)), create); }
  function scriptNames(id) {
    try { return fs.readdirSync(scriptDirectory(id), { withFileTypes: true }).filter(item => item.isFile() && /^[a-z][a-z0-9_]{0,39}\.py\.json$/.test(item.name)).map(item => item.name.slice(0, -5)).sort(); }
    catch (e) { if (absent(e)) return []; throw e; }
  }
  function scriptFile(id, name, create = false) {
    if (!SCRIPT_NAME.test(name || '') || INSTALLED_NAMES.has(name)) stop(422, 'Use a lowercase .py draft name that is not an installed script');
    const base = scriptDirectory(id, create);
    return path.join(base, name + '.json');
  }
  function scriptView(id, name) {
    let saved;
    try { saved = readJson(scriptFile(id, name), null, 256 * 1024); }
    catch (e) { if (!absent(e)) throw e; }
    if (!saved) stop(404, 'Script draft not found');
    const { history, ...current } = saved;
    return { ...current, history: history.map(({ revision, savedAt }) => ({ revision, savedAt })) };
  }
  function writeScript(id, name, body, action) {
    let file, prior;
    try {
      file = scriptFile(id, name, action === 'create');
      prior = readJson(file, null, 256 * 1024);
    } catch (e) { if (absent(e)) stop(404, 'Script draft not found'); throw e; }
    if (action === 'create') {
      if (prior) stop(409, 'A draft with this name already exists in the profile');
      if (scriptNames(id).length >= 20) stop(409, 'This profile’s script library is full');
      const total = fs.readdirSync(scriptRoot()).filter(item => UUID.test(item)).reduce((n, item) => {
        try { return n + fs.readdirSync(directory(path.join(scriptRoot(), item))).length; } catch (e) { if (absent(e)) return n; throw e; }
      }, 0);
      if (total >= 40) stop(409, 'This Minecraft version’s script library is full');
    } else if (!prior || body?.revision !== prior.revision) stop(409, 'Script changed; reopen it before saving');
    if (action === 'remove') { fs.unlinkSync(file); return { removed: true }; }
    let text = body?.text;
    if (action === 'restore') {
      text = prior.history.find(x => x.revision === body?.restoreRevision)?.text;
      if (text === undefined) stop(404, 'Script revision not found');
    }
    textValue(text);
    if (!text.trim() || Buffer.byteLength(text) > SCRIPT_LIMIT) stop(422, 'Use nonempty UTF-8 script text up to 24 KiB');
    const next = { name, revision: randomUUID(), savedAt: new Date().toISOString(), text, history: [] };
    if (prior) {
      const { history, name: _name, ...previous } = prior;
      next.history = [previous, ...history].slice(0, 3);
    }
    writeJson(file, next);
    return scriptView(id, name);
  }

  const configRecord = name => path.join(configRoot(), sha(name) + '.json');
  const baseline = name => {
    if (!registered.has(name)) stop(404, 'Config file not enrolled');
    if (!pinned.length) stop(409, 'No locked baseline for this game version');
    // Exact safe copies enrolled by the operator only. The game directory is never read.
    let parent = baselineRoot();
    let bytes = null;
    try {
      const parts = name.split('/');
      for (const part of parts.slice(0, -1)) parent = directory(path.join(parent, part));
      bytes = regular(path.join(parent, parts.at(-1)), TEXT_LIMIT, { missing: true });
    } catch (e) { if (!absent(e)) throw e; }
    try {
      const text = bytes ? textValue(decode(bytes)) : name === 'options.txt' ? baselineOptions : null;
      return { revision: text === null ? 'missing' : sha(text), text };
    } catch (e) { if (e.status) throw e; stop(422, 'Only UTF-8 text configs can be edited'); }
  };
  function configView(name, approved = active()) {
    const src = baseline(name);
    const rec = readJson(configRecord(name), null);
    return {
      name, text: rec?.text ?? src.text ?? '', revision: rec?.revision ?? 'base:' + src.revision,
      baseRevision: src.revision, exists: src.text !== null, draft: !!rec, conflict: !!rec && rec.base !== src.revision,
      approved: !!rec && approved?.gameVersion === gameVersion && approved.configs.some(x => x.name === name && x.revision === rec.revision),
      savedAt: rec?.savedAt ?? null, canRestore: rec?.history?.length > 0, protectedKeys: name === 'options.txt' ? [...protectedOptions] : [],
    };
  }
  function changeConfig(name, body, action) {
    const view = configView(name);
    if (body?.revision !== view.revision || body?.baseRevision !== view.baseRevision) stop(409, 'Config changed; reopen it before saving');
    const filename = configRecord(name);
    if (action === 'discard') {
      if (!view.draft) stop(409, 'No draft to discard');
      fs.unlinkSync(filename);
      return configView(name);
    }
    if (view.conflict) stop(409, 'Baseline changed; discard this draft and reopen the file');
    const src = baseline(name);
    if (src.revision !== view.baseRevision) stop(409, 'Baseline changed; reopen the file');
    const rec = readJson(filename, null);
    if (!rec && fs.readdirSync(configRoot()).filter(f => f.endsWith('.json')).length >= 40) stop(409, 'Config staging is full');
    if (action === 'restore' && !rec?.history?.length) stop(409, 'No previous revision saved');
    const text = action === 'restore' ? rec.history[0] : body?.text;
    validateConfig(name, text, src.text);
    const history = view.exists || rec ? [view.text, ...(rec?.history || [])].slice(0, 3) : [];
    writeJson(filename, { name, text, base: src.revision, revision: randomUUID(), savedAt: new Date().toISOString(), history });
    return configView(name);
  }
  function listConfigs() {
    const approved = active();
    return [...registered].sort((a, b) => a === 'options.txt' ? -1 : b === 'options.txt' ? 1 : a.localeCompare(b)).map(name => {
      try { const { draft, conflict, exists, savedAt, approved: included } = configView(name, approved); return { name, draft, conflict, exists, savedAt, approved: included }; }
      catch (e) { if (e.status && e.status < 500) return { name, unavailable: true }; throw e; }
    });
  }
  function previewBundle() {
    if (!pinned.length) stop(409, 'No locked baseline for this game version');
    const state = catalog(), selected = state.selected;
    if (selected && selected.gameVersion !== gameVersion) stop(409, 'Selected profile belongs to a different game version');
    const archives = chooseMods(state, selected?.mods || []).map(({ hash, filename, id, version, bytes }) => ({ hash, filename, id, version, bytes }));
    const records = [];
    for (const key of fs.readdirSync(configRoot()).filter(k => /^[a-f0-9]{64}\.json$/.test(k)).sort()) {
      const record = readJson(path.join(configRoot(), key), null);
      if (!record || !registered.has(record.name) || key !== sha(record.name) + '.json') stop(409, 'A draft is no longer allowed');
      const src = baseline(record.name);
      if (src.revision !== record.base) stop(409, 'A config baseline changed; discard and restage that draft before approving');
      validateConfig(record.name, record.text, src.text);
      records.push(record);
    }
    const manifest = {
      schema: 1, gameVersion, loader: 'fabric',
      locked: pinned.map(({ id, file, sha256 }) => ({ id, file, sha256 })),
      profile: selected ? { id: selected.id, name: selected.name, revision: selected.revision } : null, archives,
      configs: records.map(({ name, revision, base, text }) => ({ name, revision, base, hash: sha(text), bytes: Buffer.byteLength(text) })),
    };
    return { manifest, records, fingerprint: sha(JSON.stringify(manifest)) };
  }
  function approve(body) {
    const { manifest, records, fingerprint } = previewBundle();
    if (body?.fingerprint !== fingerprint) stop(409, 'Bundle changed; review the exact files again');
    const current = active();
    if (current?.fingerprint === fingerprint) return current;
    const bytes = [...manifest.archives, ...manifest.configs].reduce((sum, item) => sum + item.bytes, 0);
    const history = fs.readdirSync(releases()).filter(name => UUID.test(name)).map(name => {
      const dir = directory(path.join(releases(), name));
      return readJson(path.join(dir, 'generation.json'), null, 1024)?.bytes;
    });
    if (history.some(n => !Number.isSafeInteger(n) || n < 0)) stop(409, 'Release storage needs operator review');
    if (history.length >= 6 || history.reduce((sum, n) => sum + n, bytes) > 512 * 1024 * 1024) stop(409, 'Approved bundle storage is full; ask the operator to archive an older bundle');
    // Input integrity, before any generation is published. Renaming a complete directory
    // cannot expose a partial bundle. The active pointer is installed last and only here.
    const id = randomUUID();
    const tmp = fs.mkdtempSync(path.join(releases(), '.building-'));
    try {
      const archiveDir = directory(path.join(tmp, 'archives'), true);
      const configDir = directory(path.join(tmp, 'configs'), true);
      for (const row of manifest.archives) {
        const source = regular(modfile(row.hash), JS_ARCHIVE_LIMIT);
        if (source.length !== row.bytes || sha(source) !== row.hash) stop(409, 'One archive failed its integrity check');
        atomic(path.join(archiveDir, row.hash + '.jar'), source);
      }
      for (const record of records) atomic(path.join(configDir, sha(record.name) + '.txt'), record.text);
      writeJson(path.join(tmp, 'manifest.json'), manifest);
      writeJson(path.join(tmp, 'generation.json'), { id, fingerprint, bytes });
      const next = { id, fingerprint, gameVersion, profile: manifest.profile, archives: manifest.archives, configs: manifest.configs, at: new Date().toISOString(), previous: current?.id ?? null };
      fs.renameSync(tmp, path.join(releases(), id));
      syncDir(releases());
      writeJson(dataFile('approved.json'), next);
      return next;
    } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
  }
  function summary() {
    const state = catalog();
    return { ...state, gameVersion, legacyProfile, pinned: pinned.map(({ id, file, version, category }) => ({ id, file, version, category })), configs: listConfigs(), approved: active() };
  }
  return {
    archive: (...args) => serialized(() => archive(...args)), modifyProfile: (...args) => serialized(() => modifyProfile(...args)),
    removeProfile: (...args) => serialized(() => removeProfile(...args)), select: (...args) => serialized(() => select(...args)),
    upload, configView, scriptView,
    scriptList: id => scriptNames(id).map(name => { const row = scriptView(id, name); return { name, revision: row.revision, savedAt: row.savedAt }; }),
    writeScript: (...args) => serialized(() => writeScript(...args)),
    changeConfig: (...args) => serialized(() => changeConfig(...args)), summary,
    preview: () => { const { manifest, fingerprint } = previewBundle(); return { manifest, fingerprint }; },
    approve: body => serialized(() => approve(body)),
  };
}

function adminRouter(express, store, sessionTokenFrom, verifyPassword, trustedOrigin, scripts = false) {
  const router = express.Router();
  router.use((req, res, next) => {
    res.set({ 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', 'Cross-Origin-Resource-Policy': 'same-origin' });
    if (!sessionTokenFrom(req)) return res.status(401).json({ error: 'Log in first' });
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      const site = req.get('Sec-Fetch-Site');
      let sameOrigin = false;
      try { const origin = new URL(req.get('Origin')); sameOrigin = trustedOrigin ? origin.origin === trustedOrigin : ['http:', 'https:'].includes(origin.protocol) && origin.host === req.get('Host'); } catch {}
      if (req.get('X-MC-Admin') !== '1' || (site && site !== 'same-origin') || !sameOrigin) return res.status(403).json({ error: 'Use the admin dashboard to make changes' });
    }
    next();
  });
  const route = (action, code = 200) => async (req, res, next) => {
    try { res.status(code).json(await action(req)); } catch (e) { next(e); }
  };
  let uploading = 0;
  const raw = express.raw({ type: 'application/octet-stream', limit: JS_ARCHIVE_LIMIT, inflate: false });
  router.post('/mods', (req, res, next) => {
    if (!req.is('application/octet-stream')) return res.status(415).json({ error: 'Upload a Fabric JAR file' });
    if (uploading >= 2) return res.status(429).json({ error: 'Wait for the other upload to finish' });
    uploading++;
    req.setTimeout(30_000, () => req.destroy());
    const bodyDeadline = setTimeout(() => req.destroy(), 120_000).unref();
    const open = () => !req.aborted && !res.destroyed;
    // A closed client is not proof the raw parser or metadata worker finished.
    // Keep the in-memory slot until both are done and on-disk scratch is cleaned.
    raw(req, res, err => {
      clearTimeout(bodyDeadline);
      if (err || !open()) {
        uploading--;
        if (err && open()) next(err);
        return;
      }
      store.upload(req.get('X-MC-Filename'), req.body, open)
        .then(value => { if (open()) res.status(201).json(value); }, e => { if (open()) next(e); })
        .finally(() => { uploading--; });
    });
  });
  router.use(express.json({ limit: '320kb', inflate: false }));
  router.get('/', route(() => store.summary()));
  router.put('/mods/:hash', route(req => store.archive(req.params.hash, req.body?.archived)));
  router.post('/profiles', route(req => store.modifyProfile(null, req.body), 201));
  router.put('/profiles/:id', route(req => store.modifyProfile(req.params.id, req.body)));
  router.delete('/profiles/:id', route(req => store.removeProfile(req.params.id, req.body?.revision)));
  router.put('/selection', route(req => store.select(req.body)));
  if (verifyPassword) {
    router.get('/bundle-preview', route(() => store.preview()));
    let failedApprovals = 0, lastFailure = 0;
    router.post('/approve', route(req => {
      if (Date.now() - lastFailure > 15 * 60_000) failedApprovals = 0;
      if (failedApprovals >= 5) stop(429, 'Too many attempts; wait 15 minutes before retrying approval');
      const password = req.body?.password;
      if (typeof password !== 'string' || password.length > 256 || !verifyPassword(password)) {
        lastFailure = Date.now(); failedApprovals++;
        stop(403, 'Dashboard password did not match');
      }
      failedApprovals = 0;
      return store.approve(req.body);
    }, 201));
  }
  if (scripts) {
    router.get('/scripts/:profile', route(req => ({ scripts: store.scriptList(req.params.profile) })));
    router.get('/scripts/:profile/:name', route(req => store.scriptView(req.params.profile, req.params.name)));
    router.post('/scripts/:profile', route(req => store.writeScript(req.params.profile, req.body?.name, req.body, 'create'), 201));
    router.put('/scripts/:profile/:name', route(req => store.writeScript(req.params.profile, req.params.name, req.body, 'save')));
    router.post('/scripts/:profile/:name/restore', route(req => store.writeScript(req.params.profile, req.params.name, req.body, 'restore')));
    router.delete('/scripts/:profile/:name', route(req => store.writeScript(req.params.profile, req.params.name, req.body, 'remove')));
  }
  router.get('/config/:name', route(req => store.configView(req.params.name)));
  router.put('/config/:name', route(req => store.changeConfig(req.params.name, req.body, 'save')));
  router.post('/config/:name/restore', route(req => store.changeConfig(req.params.name, req.body, 'restore')));
  router.post('/config/:name/discard', route(req => store.changeConfig(req.params.name, req.body, 'discard')));
  router.use((_req, res) => res.status(404).json({ error: 'Admin route not found' }));
  router.use((e, _req, res, _next) => {
    const bodyError = { 'entity.too.large': [413, 'File or request is too large'], 'entity.parse.failed': [400, 'Invalid request JSON'], 'encoding.unsupported': [415, 'Compressed request bodies are not supported'] }[e.type];
    const expected = e.status < 500 && typeof e.status === 'number';
    if (!expected && !bodyError) console.error('admin storage unavailable', e.code || e.name);
    res.status(bodyError?.[0] || (expected ? e.status : 503)).json({ error: bodyError?.[1] || (expected ? e.message : 'Admin storage unavailable') });
  });
  return router;
}

module.exports = { adminStore, adminRouter };
