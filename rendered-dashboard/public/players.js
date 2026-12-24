import { mountEntityRadar } from './entity-radar.js';

'use strict';

const get = id => document.getElementById(id);
const preview = new URLSearchParams(location.search).get('preview') === '1';
const entityRadar = mountEntityRadar(get('entity-radar'));
const sampleClient = { id: 'sample', name: 'Demo scout', profile: 'fabric-1.21.11', status: 'Running', inWorld: true, controller: { enabled: true, ready: true, holdPreset: true, controls: [] } };
const sampleStacks = {
  5: ['iron_helmet', 'Iron Helmet', 1], 8: ['iron_boots', 'Iron Boots', 1],
  9: ['oak_planks', 'Oak Planks', 40], 10: ['cobblestone', 'Cobblestone', 32],
  13: ['iron_ingot', 'Iron Ingot', 16], 36: ['iron_pickaxe', 'Iron Pickaxe', 1],
  37: ['bread', 'Bread', 12], 38: ['torch', 'Torch', 18], 45: ['shield', 'Shield', 1],
};
const sampleRadar = {
  connected: true, origin: { x: 122, y: 64, z: -38 },
  inventory: { editable: true, open: false, revision: 0, selected: 0,
    slots: Array.from({ length: 46 }, (_, i) => {
      const entry = sampleStacks[i];
      return entry ? { id: `minecraft:${entry[0]}`, name: entry[1], count: entry[2] } : null;
    }) },
  entries: [
    { id: 1, kind: 'player', name: 'DemoGuest', position: { x: 132, y: 64, z: -49 } },
    { id: 2, kind: 'hostile', position: { x: 106, y: 62, z: -30 } },
    { id: 3, kind: 'animal', position: { x: 114, y: 64, z: -24 } },
    { id: 4, kind: 'animal', position: { x: 128, y: 65, z: -18 } },
    { id: 5, kind: 'other', position: { x: 141, y: 64, z: -36 } },
  ],
};
const sampleVisitorNow = Date.now();
const sampleVisitorLog = {
  generatedAt: sampleVisitorNow,
  retentionMs: 7 * 24 * 60 * 60 * 1000,
  cutoff: sampleVisitorNow - 7 * 24 * 60 * 60 * 1000,
  visitors: [
    { name: 'DemoGuest', firstSeen: sampleVisitorNow - 86_400_000, lastSeen: sampleVisitorNow - 2_000,
      visitCount: 2, nearby: true, durationMs: 112_000 },
    { name: 'TrailScout', firstSeen: sampleVisitorNow - 2 * 86_400_000,
      lastSeen: sampleVisitorNow - 2 * 86_400_000 + 45_000, visitCount: 1, nearby: false, durationMs: 45_000 },
  ],
  visits: [
    { clientId: 'sample', name: 'DemoGuest', firstSeen: sampleVisitorNow - 90_000, lastSeen: sampleVisitorNow - 2_000, nearby: true },
    { clientId: 'sample', name: 'DemoGuest', firstSeen: sampleVisitorNow - 86_400_000,
      lastSeen: sampleVisitorNow - 86_400_000 + 24_000, nearby: false },
    { clientId: 'sample', name: 'TrailScout', firstSeen: sampleVisitorNow - 2 * 86_400_000,
      lastSeen: sampleVisitorNow - 2 * 86_400_000 + 45_000, nearby: false },
  ],
};
let state;
let selected;
let rosterSignature;
let activitySignature;
let polling = false;
let signedIn = false;
let offline = false;
let lastStateAt;
let lastTelemetry;
let togglePending = false;
let detectionsSignature;
let visitorLog;
let visitorSignature;
let commandHistory = [];
let commandDraft = '';
let commandHistoryPosition = 0;
let commandClientId;

async function request(path, payload) {
  const response = await fetch(path, payload === undefined ? { signal: AbortSignal.timeout(5000) } : {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload),
  });
  const data = await response.json();
  if (!response.ok) throw Object.assign(new Error(data.error ?? 'Request failed.'), { status: response.status });
  return data;
}

const inventoryWorkspace = createInventoryWorkspace(payload => request('/api/client-input', payload), refresh, preview);
const clientWidgets = createClientWidgets(get('client-widgets'));
const privateChat = createRenderedChat({ request });
const renderedStation = createRenderedStation({ action: async payload => { await request('/api/client-input', payload); await refresh(); } });
const pages = ['players', 'visitors', 'inventory', 'scripts', 'account'];

function currentPage() {
  const page = location.hash.slice(1);
  return pages.includes(page) ? page : 'players';
}

function route() {
  const page = currentPage();
  for (const name of pages) get(`${name}-page`).hidden = page !== name || (offline && name !== 'players');
  get('other-outage').hidden = !offline || page === 'players';
  for (const link of document.querySelectorAll('.player-rail nav a')) {
    if (link.hash === `#${page}`) link.setAttribute('aria-current', 'page');
    else link.removeAttribute('aria-current');
  }
  if (page === 'visitors' && !offline) renderVisitors();
  const current = state?.clients?.find(client => client.id === selected);
  const inventoryOpen = lastTelemetry?.clientId === selected && lastTelemetry?.radar?.inventory?.open;
  const scriptClient = current && inventoryOpen ? { ...current, controller: { ...current.controller, ready: false } } : current;
  renderedStation.update(current, { showScripts: page === 'scripts' && !offline, showCamera: page === 'players' && !offline });
  privateChat.update(!preview && signedIn && !offline && page==='players' && current?.engine==='rendered',current?.inWorld===true,selected);
  clientController.renderScriptEditor(get('script-editor'), scriptClient, { preview, visible: page === 'scripts' && !offline });
  window.renderedFleet?.update(state, { request, refresh, offline, preview, selected });
}

function item(text, className) {
  const li = document.createElement('li');
  li.textContent = text;
  if (className) li.className = className;
  return li;
}

function renderWorldStatus(element, client) {
  const label = offline ? 'World status unknown' : client?.status !== 'Running' ? ''
    : client.inWorld === true ? 'In world'
      : client.inWorld === false ? 'Not in world' : 'World status unknown';
  if (element.textContent !== label) element.textContent = label;
  element.hidden = !label;
  element.classList.toggle('success', client?.inWorld === true);
}

function renderState() {
  const clients = state.clients ?? [];
  clientController.sync(clients);
  if (!clients.some(client => client.id === selected)) selected = clients[0]?.id;
  const current = clients.find(client => client.id === selected);
  get('station-grid').hidden = !clients.length && !offline;
  get('empty-clients').hidden = Boolean(clients.length) || offline;
  get('station-body').hidden = get('station-telemetry').hidden = offline;
  get('outage-client').textContent = current?.name || 'Unavailable';
  get('workspace').classList.toggle('station-offline', offline);
  const renderedOnly=state.host?.renderedOnly===true;
  get('workspace').classList.toggle('rendered-only',renderedOnly);
  if(renderedOnly)setWidgetView(false);
  get('station-outage').hidden = get('station-unavailable').hidden = !offline;
  get('activity-client').textContent = offline ? 'Last available' : current?.name ?? '';
  get('add-first-client').disabled = get('mobile-add-client').disabled = preview || offline;
  const signature = JSON.stringify([offline, selected, clients.map(({ id, name, status, recovered, recoveredCount, inWorld }) =>
    [id, name, status, recovered, recoveredCount, inWorld])]);
  if (signature !== rosterSignature) {
    rosterSignature = signature;
    const roster = get('roster');
    const focused = roster.contains(document.activeElement) ? document.activeElement.dataset.client : null;
    roster.replaceChildren();
    for (const client of clients) {
      const li = item('');
      const button = document.createElement('button');
      button.type = 'button';
      button.dataset.client = client.id;
      button.setAttribute('aria-pressed', String(client.id === selected));
      const name = document.createElement('strong');
      name.textContent = client.name;
      const initial = document.createElement('span');
      initial.className = 'client-avatar';
      initial.setAttribute('aria-hidden', 'true');
      initial.textContent = Array.from(client.name)[0]?.toUpperCase() ?? '?';
      const status = document.createElement('span');
      status.className = !offline && client.status === 'Running' ? 'status success' : 'status';
      status.textContent = offline ? 'Process unknown' : client.recovered
        ? `Running · recovered${client.recoveredCount > 1 ? ` (${client.recoveredCount})` : ''}`
        : client.status;
      const statuses = document.createElement('span');
      statuses.className = 'client-statuses';
      const world = document.createElement('span');
      world.className = 'world-status status';
      renderWorldStatus(world, client);
      statuses.append(status, world);
      button.append(initial, name, statuses);
      button.addEventListener('click', () => { if (offline || selected === client.id) return; selected = client.id; renderState(); showTelemetry(null); void refresh(); });
      li.append(button);
      roster.append(li);
    }
    if (!clients.length) roster.append(item('No clients yet.', 'muted roster-empty'));
    if (focused) [...roster.querySelectorAll('button')].find(button => button.dataset.client === focused)?.focus();
  }
  get('roster-count').textContent = String(clients.length);
  const options = JSON.stringify(clients.map(({ id, name }) => [id, name]));
  for (const picker of [get('script-client'), get('mobile-client')]) {
    if (picker.dataset.options !== options) {
      picker.dataset.options = options;
      picker.replaceChildren(...clients.map(client => new Option(client.name, client.id)));
    }
    picker.disabled = !clients.length || offline;
    picker.value = selected ?? '';
  }
  updateHold(current);
  get('active-client-title').textContent = current?.name ?? 'Choose a client';
  get('active-profile').textContent = current?.profile || 'Unavailable';
  get('active-account').textContent = current?.account || (current && state.account?.username ? 'Default account' : 'Unavailable');
  get('active-world-note').textContent = current?.status !== 'Running' ? 'Start this client to connect to Minecraft.'
    : current.inWorld === true ? 'The Minecraft client is in a world.'
      : current.inWorld === false ? 'Client running. No world joined yet.' : 'Waiting for a current world reading.';
  const activeState = get('active-state');
  activeState.hidden = !current;
  activeState.className = current?.status === 'Running' ? 'status success' : 'status';
  activeState.textContent = current ? (current.recovered
    ? `Running · recovered${current.recoveredCount > 1 ? ` (${current.recoveredCount})` : ''}`
    : current.status) : '';
  renderWorldStatus(get('active-world-status'), current);
  const recovery = get('client-recovery');
  recovery.hidden = !current?.recovered;
  recovery.textContent = current?.recovered
    ? `${current.recoveredCount > 1 ? `${current.recoveredCount} background client processes are` : 'A background client process is'} still running from an earlier dashboard session. Stop the client, then Start it again to restore commands, scripts and radar.`
    : '';
  get('client-controls').hidden = !current;
  get('command-form').hidden = !current || offline;
  const running = ['Starting', 'Running'].includes(current?.status);
  get('start-client').hidden = running || current?.engine === 'rendered';
  get('stop-client').hidden = !running;
  const ready = Boolean(current?.controller?.ready);
  get('command-input').disabled = get('send-command').disabled = preview || offline || !ready;
  get('command-input').placeholder = ready ? '/help or Hello' : 'Waiting for client controls';
  if (commandClientId !== selected) {
    commandClientId = selected;
    commandHistoryPosition = commandHistory.length;
    get('command-status').textContent = '';
  }
  get('start-client').disabled = preview || !current || !['Stopped', 'Error'].includes(current.status);
  get('stop-client').disabled = preview || !current || !['Starting', 'Running'].includes(current.status);
  get('open-controls').disabled = !current || (!preview && !current.controller?.ready);
  get('open-controls').title = current?.recovered
    ? 'Stop the recovered client, then Start it again to reconnect the controller.' : '';
  inventoryWorkspace.update(current, lastTelemetry?.clientId === selected ? lastTelemetry?.radar?.inventory : null);
  get('respawn-client').disabled = get('disconnect-client').disabled = preview || !current?.controller?.ready;
  get('add-client').disabled = preview || offline;
  get('widget-view').hidden = offline || get('client-widgets').hidden;
  if (offline) setWidgetView(false);
  get('logout').disabled = preview;
  get('logout').hidden = state.host?.authMode === 'cosmos';
  const account = state.account ?? {};
  const waiting = account.busy && account.message?.includes('code');
  get('account-status').textContent = waiting ? 'Awaiting authorization' : account.status ?? 'Sign-in needed';
  get('account-message').textContent = account.message ?? '';
  get('default-account').textContent = account.username || 'None';
  const savedCount = account.accounts?.length ?? 0;
  get('saved-accounts').textContent = `${savedCount} ${savedCount === 1 ? 'account' : 'accounts'}`;
  get('account-device').hidden = !account.device;
  get('device-code').textContent = account.device?.code ?? '';
  get('account-lock').hidden = !account.clientLocked;
  const disabled = preview || !account.available || account.busy || account.clientLocked;
  const accountPicker = get('microsoft-account');
  const names = (account.accounts ?? []).map(({ username, needsSignIn }) => [username, needsSignIn]);
  const accountSignature = JSON.stringify([account.username, names]);
  if (accountPicker.dataset.options !== accountSignature) {
    accountPicker.dataset.options = accountSignature;
    const placeholder = new Option(names.length ? 'Choose an account' : 'No saved accounts', '');
    placeholder.disabled = true;
    accountPicker.replaceChildren(placeholder, ...names.map(([username, needsSignIn]) =>
      new Option(`${username}${needsSignIn ? ' (sign in again)' : ''}`, username)));
    accountPicker.value = account.username ?? '';
  }
  accountPicker.disabled = disabled || !names.length;
  get('microsoft-select').disabled = accountPicker.disabled || !accountPicker.value || accountPicker.value === account.username;
  get('microsoft-login').disabled = disabled;
  get('microsoft-refresh').disabled = disabled || !account.username;
  route();
}

function updateHold(client) {
  const controller = client?.controller;
  const inventoryOpen = lastTelemetry?.clientId === client?.id && lastTelemetry?.radar?.inventory?.open;
  const available = controller?.ready && controller?.holdPreset && !inventoryOpen;
  get('hold-availability').textContent = available ? 'Ready' : 'Unavailable';
  const held = Boolean(controller?.holdActive);
  const mining = held && controller.holdMode === 'attack';
  const toggle = get('hold-toggle');
  const mineToggle = get('mine-toggle');
  toggle.disabled = preview || !available || mining;
  mineToggle.disabled = preview || !available || (held && !mining);
  toggle.setAttribute('aria-busy', String(togglePending));
  mineToggle.setAttribute('aria-busy', String(togglePending));
  toggle.setAttribute('aria-checked', String(held && !mining));
  mineToggle.setAttribute('aria-checked', String(mining));
  const observed = lastTelemetry?.clientId === client?.id ? lastTelemetry?.radar?.hold : null;
  const message = inventoryOpen ? 'Close the Minecraft inventory to use scripts.' : held ? (controller.nativeHold
    ? observed ? `Client reports Attack ${observed.attack ? 'held' : 'up'} and Use ${observed.use ? 'held' : 'up'}.` : 'Hold enabled. Waiting for the next client reading.'
    : 'Hold enabled. Toggle off to release both actions.')
    : available ? `Keeps Attack held. After 250 ms, it keeps Use held too.${controller.holdEngine ? ` ${controller.holdEngine}` : ''}`
      : controller?.ready ? 'Bind Attack and Use to enable this hold.' : client?.status === 'Running' ? 'Client controls aren’t ready.' : 'Start a client to use this hold.';
  if (get('hold-status').textContent !== message) get('hold-status').textContent = message;
  const radar = lastTelemetry?.clientId === client?.id ? lastTelemetry?.radar : null;
  const aim = radar?.aim;
  const blockers = {
    onboarding: 'Minecraft accessibility setup is blocking input. Restart the managed client.',
    screen: 'A Minecraft menu is blocking input. Close it or reconnect the client.',
    'mouse-unlocked': 'Minecraft has released mouse input. Reconnect the client.',
    'using-item': 'Minecraft pauses mining while using an item. Switch to Mining to hold only Attack.',
    cooldown: 'Waiting for Minecraft’s attack cooldown.',
  };
  const aimMessage = aim?.breaking ? 'Minecraft is breaking a block.'
    : blockers[aim?.inputBlocker] ?? (aim?.target === 'block' ? 'Crosshair on a block.'
    : aim?.target === 'entity' ? 'Crosshair on an entity. Aim at a block to mine.'
      : aim?.target === 'miss' ? 'No block in reach. Try Look down on solid ground.' : 'Aim data is unavailable.');
  if (get('aim-status').textContent !== aimMessage) get('aim-status').textContent = aimMessage;
  get('aim-down').disabled = get('aim-level').disabled = preview || !controller?.nativeHold || !radar?.connected;
}

const detectionClock = new Intl.DateTimeFormat(undefined, { hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' });
const detectionDate = new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric' });

function detectionTimestamp(value) {
  const time = document.createElement('time');
  const date = new Date(value);
  time.dateTime = date.toISOString();
  const clock = detectionClock.format(date);
  time.textContent = date.toDateString() === new Date().toDateString() ? clock : `${detectionDate.format(date)} ${clock}`;
  return time;
}

function detectionRow(entry) {
  const row = item('', 'player-detection-row');
  const range = document.createElement('span');
  const name = document.createElement('strong');
  range.append(detectionTimestamp(entry.firstSeen), '–', entry.nearby ? 'now' : detectionTimestamp(entry.lastSeen));
  name.textContent = entry.name;
  row.append(range, name);
  return row;
}

function updatePlayerAlert(detections) {
  const visible = detections.filter(entry => entry.nearby).slice(0, 5);
  const signature = JSON.stringify(visible.map(entry => [entry.name, entry.firstSeen, entry.nearby ? null : entry.lastSeen]));
  if (signature === detectionsSignature) return;
  detectionsSignature = signature;
  const alert = get('player-detected');
  alert.hidden = visible.length === 0;
  alert.replaceChildren(...visible.map(detectionRow));
  const announcement = get('player-detected-announcement');
  const next = alert.firstChild?.textContent ?? '';
  if (announcement.textContent !== next) announcement.textContent = next;
}

const visitorTime = new Intl.DateTimeFormat(undefined, {
  month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23',
});

function visitTimestamp(value) {
  const time = document.createElement('time');
  const date = new Date(value);
  time.dateTime = date.toISOString();
  time.textContent = visitorTime.format(date);
  return time;
}

function visitDuration(ms) {
  const seconds = Math.max(0, Math.round(ms / 1000));
  if (seconds < 60) return `${seconds}s`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes}m ${seconds % 60}s`;
  const hours = Math.floor(minutes / 60);
  return hours < 24 ? `${hours}h ${minutes % 60}m` : `${Math.floor(hours / 24)}d ${hours % 24}h`;
}

function visitorRow(visitor) {
  const row = item('', 'visitor-row');
  row.dataset.initial = Array.from(visitor.name)[0]?.toUpperCase() ?? '?';
  const head = document.createElement('div');
  head.className = 'visitor-row-head';
  const name = document.createElement('strong');
  name.textContent = visitor.name;
  const badge = document.createElement('span');
  badge.className = visitor.nearby ? 'visitor-badge nearby' : 'visitor-badge';
  badge.textContent = visitor.nearby ? 'Nearby now' : 'Seen';
  head.append(name, badge);
  const meta = document.createElement('span');
  meta.className = 'visitor-meta';
  meta.append('First seen ', visitTimestamp(visitor.firstSeen), ' · Last seen ', visitTimestamp(visitor.lastSeen),
    ` · ${visitor.visitCount} ${visitor.visitCount === 1 ? 'visit' : 'visits'}`);
  row.append(head, meta);
  return row;
}

function visitRow(visit, clientNames, now) {
  const row = item('', 'visit-row');
  const head = document.createElement('div');
  head.className = 'visit-row-head';
  const name = document.createElement('strong');
  name.textContent = visit.name;
  const client = document.createElement('span');
  client.className = 'visit-client';
  client.textContent = clientNames.get(visit.clientId) ?? 'Removed client';
  head.append(name, client);
  const meta = document.createElement('span');
  meta.className = 'visitor-meta';
  meta.append('Seen ', visitTimestamp(visit.firstSeen), ' → ');
  if (visit.nearby) meta.append('now');
  else meta.append(visitTimestamp(visit.lastSeen));
  meta.append(` · ${visitDuration(visit.nearby ? Math.max(visit.lastSeen, now) - visit.firstSeen : visit.lastSeen - visit.firstSeen)}`);
  row.append(head, meta);
  return row;
}

function renderVisitors() {
  if (currentPage() !== 'visitors' || !visitorLog) return;
  const clientNames = new Map((state?.clients ?? []).map(client => [client.id, client.name]));
  const visitors = Array.isArray(visitorLog.visitors) ? visitorLog.visitors : [];
  const hasActive = visitors.some(visitor => visitor.nearby);
  const signature = JSON.stringify([visitorLog.retentionMs, visitors, visitorLog.visits,
    hasActive ? visitorLog.generatedAt : null, [...clientNames]]);
  if (signature === visitorSignature) return;
  visitorSignature = signature;
  const now = Number.isFinite(visitorLog.generatedAt) ? visitorLog.generatedAt : Date.now();
  const days = Math.max(1, Math.round((visitorLog.retentionMs ?? 7 * 24 * 60 * 60 * 1000) / 86_400_000));
  get('visitor-window').textContent = `Last ${days} ${days === 1 ? 'day' : 'days'}`;
  const visits = Array.isArray(visitorLog.visits) ? visitorLog.visits : [];
  get('visitor-count').textContent = `${visitors.length} ${visitors.length === 1 ? 'player' : 'players'}`;
  get('visit-count').textContent = `${visits.length} ${visits.length === 1 ? 'visit' : 'visits'}`;
  const visitorList = get('visitor-list');
  const visitorScroll = visitorList.scrollTop;
  visitorList.replaceChildren(...visitors.map(visitorRow));
  if (!visitors.length) visitorList.append(item('No players observed near a client in the last week.', 'muted visitor-empty'));
  visitorList.scrollTop = visitorScroll;
  const visitLogElement = get('visit-log');
  const visitScroll = visitLogElement.scrollTop;
  visitLogElement.replaceChildren(...visits.map(visit => visitRow(visit, clientNames, now)));
  if (!visits.length) visitLogElement.append(item('No visits recorded in the last week.', 'muted visitor-empty'));
  visitLogElement.scrollTop = visitScroll;
}

function showTelemetry(data) {
  lastTelemetry = data;
  const current = state?.clients?.find(client => client.id === selected);
  updateHold(current);
  inventoryWorkspace.update(current, data?.radar?.inventory);
  route();
  clientWidgets.update(data);
  get('widget-view').hidden = get('client-widgets').hidden;
  if (get('client-widgets').hidden) setWidgetView(false);
  const radar = data?.radar;
  updatePlayerAlert(data?.detections ?? []);
  get('host-address').textContent = data?.host ?? current?.server ?? 'Unavailable';
  get('client-position').textContent = radar?.origin ? [radar.origin.x, radar.origin.y, radar.origin.z].map(Math.floor).join(' / ') : 'Unavailable';
  entityRadar.update(radar, current);
  const logEntries = [
    ...(data?.events ?? []),
    ...(data?.detections ?? []).map(entry => ({ ...entry, time: entry.firstSeen, lastSeen: entry.nearby ? null : entry.lastSeen })),
  ].sort((a, b) => b.time - a.time);
  const signature = JSON.stringify(logEntries);
  if (activitySignature === signature) return;
  activitySignature = signature;
  const activity = get('activity-list');
  activity.replaceChildren();
  for (const event of logEntries) {
    if (event.firstSeen !== undefined) {
      activity.append(detectionRow(event));
      continue;
    }
    const li = item('', ['warning', 'success'].includes(event.level) ? event.level : '');
    const time = document.createElement('time');
    time.dateTime = new Date(event.time).toISOString();
    time.textContent = new Date(event.time).toLocaleTimeString();
    const entry = document.createElement('span');
    entry.textContent = event.message;
    li.append(time, entry);
    activity.append(li);
  }
  if (!logEntries.length) activity.append(item('No client activity yet.', 'muted'));
}

async function refresh() {
  if (polling) return;
  polling = true;
  let stateFetched = false;
  try {
    state = preview ? { clients: [sampleClient], account: { status: 'Preview' } } : await request('/api/state');
    stateFetched = true;
    lastStateAt = Date.now();
    offline = false;
    signedIn = true;
    get('workspace').hidden = false;
    get('sign-in').hidden = true;
    get('loading').hidden = true;
    get('connection-state').textContent = preview ? 'Sample data' : 'Dashboard online';
    get('connection-state').dataset.connected = 'true';
    renderState();
    const id = selected;
    if (preview) {
      visitorLog = sampleVisitorLog;
      const data = { host: '192.168.1.24:25565', radar: sampleRadar,
        detections: [
          { name: 'DemoGuest', firstSeen: Date.now() - 20000, lastSeen: Date.now(), nearby: true },
          { name: 'TrailScout', firstSeen: Date.now() - 90000, lastSeen: Date.now() - 30000, nearby: false },
        ],
        events: [{ time: Date.now() - 120000, message: 'Joined a world' }] };
      showTelemetry({ ...data, clientId: id });
      renderVisitors();
    } else {
      const [data, visitors] = await Promise.all([
        id ? request(`/api/client-telemetry?client=${encodeURIComponent(id)}`) : null,
        currentPage() === 'visitors' ? request('/api/visitors') : null,
      ]);
      if (visitors) visitorLog = visitors;
      renderVisitors();
      if (id === selected) showTelemetry(data ? { ...data, clientId: id } : null);
    }
  } catch (error) {
    if (error.status === 401) {
      signedIn = false;
      offline = false;
      visitorLog = undefined;
      visitorSignature = undefined;
      get('visitor-list').replaceChildren();
      get('visit-log').replaceChildren();
      clientController.close();
      clientController.renderScriptEditor(get('script-editor'), null, { visible: false });
      renderedStation.update(null);
      privateChat.update(false,false);
      get('workspace').hidden = true;
      clientWidgets.update(null);
      get('loading').hidden = true;
      if (state?.host?.authMode === 'cosmos') {
        get('sign-in').hidden = true;
        get('loading').hidden = false;
        get('loading').textContent = 'Reload to sign in through Cosmos.';
      } else get('sign-in').hidden = false;
    } else if (signedIn) {
      get('connection-state').textContent = stateFetched ? 'Telemetry unavailable' : 'Dashboard offline';
      get('connection-state').dataset.connected = 'false';
      if (stateFetched && selected) showTelemetry(null);
      if (!stateFetched) {
        offline = true;
        get('outage-copy').textContent = 'Client and world status can’t be verified.' + (lastStateAt ? ` Last update at ${new Date(lastStateAt).toLocaleTimeString()}.` : '');
        get('client-dialog').close();
        clientController.close();
        renderState();
      }
    } else get('loading').textContent = 'Dashboard unavailable. Retrying…';
  } finally { polling = false; }
}

async function perform(button, path, data, errorTarget = 'workspace-message') {
  if (offline && path !== '/api/login') return null;
  button.disabled = true;
  get(errorTarget).textContent = '';
  try { const result = await request(path, data); await refresh(); return result; }
  catch (error) { get(errorTarget).textContent = error.message; return null; }
  finally { button.disabled = false; if (state && signedIn) renderState(); }
}

get('login-form').addEventListener('submit', async event => {
  event.preventDefault();
  if (await perform(event.submitter, '/api/login', { password: get('password').value }, 'login-error')) get('password').value = '';
});
get('logout').addEventListener('click', event => void perform(event.currentTarget, '/api/logout', {}));
for (const id of ['script-client', 'mobile-client']) get(id).addEventListener('change', event => { selected = event.currentTarget.value; renderState(); showTelemetry(null); void refresh(); });
async function toggleHold(mode) {
  const client = state?.clients?.find(item => item.id === selected);
  if (togglePending || !client?.controller?.holdPreset || preview) return;
  const enable = !client.controller.holdActive;
  togglePending = true;
  updateHold(client);
  get('workspace-message').textContent = '';
  try {
    await request('/api/client-input', { id: client.id, action: enable ? (mode === 'attack' ? 'preset-mine' : 'preset-start') : 'preset-stop' });
    const updated = state.clients.find(item => item.id === client.id);
    if (updated?.controller) {
      updated.controller.holdActive = enable;
      updated.controller.holdMode = enable ? mode : undefined;
    }
  } catch (error) {
    get('workspace-message').textContent = error.message;
  } finally {
    togglePending = false;
    renderState();
    void refresh();
  }
}
get('hold-toggle').addEventListener('click', () => void toggleHold('dual'));
get('mine-toggle').addEventListener('click', () => void toggleHold('attack'));
for (const [id, pitch] of [['aim-down', 88], ['aim-level', 0]]) {
  get(id).addEventListener('click', event => void perform(event.currentTarget, '/api/client-input', { id: selected, action: 'look', pitch }));
}
for (const [id, action] of [['start-client', 'start'], ['stop-client', 'stop']]) {
  get(id).addEventListener('click', event => void perform(event.currentTarget, '/api/client', { id: selected, action }));
}
for (const [id, action] of [['respawn-client', 'respawn'], ['disconnect-client', 'disconnect']]) {
  get(id).addEventListener('click', event => void perform(event.currentTarget, '/api/client-input', { id: selected, action }));
}
get('open-controls').addEventListener('click', event => {
  const current = state.clients.find(client => client.id === selected);
  if (current) clientController.open(current, event.currentTarget, { preview });
});
for (const id of ['add-client', 'add-first-client', 'mobile-add-client']) get(id).addEventListener('click', async () => {
  if (offline) return;
  const account = state?.account ?? {};
  const picker = get('add-account');
  const profiles = get('add-profile');
  const dialog = get('client-dialog');
  const error = get('add-error');
  const submit = get('submit-add');
  get('add-form').reset();
  error.textContent = '';
  const players = (account.accounts ?? []).filter(({ needsSignIn }) => !needsSignIn);
  picker.replaceChildren(...players.map(({ username }) => new Option(username, username)));
  if (players.some(({ username }) => username === account.username)) picker.value = account.username;
  profiles.replaceChildren(new Option('Loading installed profiles…', ''));
  submit.disabled = true;
  dialog.showModal();
  try {
    const options = await request('/api/client-options');
    if (!dialog.open) return;
    profiles.replaceChildren(...options.profiles.map(({ name, version }) => new Option(version ? `${version} · ${name}` : name, name)));
    get('add-server').value ||= options.defaultServer;
    if (!players.length) {
      picker.replaceChildren(new Option('No signed-in accounts', ''));
      error.textContent = 'Add or sign in to a Microsoft account on the Account tab first.';
    } else if (!profiles.options.length) {
      profiles.replaceChildren(new Option('No installed profiles', ''));
      error.textContent = 'No approved HeadlessMC profiles are installed yet.';
    } else submit.disabled = false;
  } catch {
    if (dialog.open) error.textContent = 'Could not load installed profiles. Close and try again.';
  }
});
for (const id of ['cancel-add', 'close-add']) get(id).addEventListener('click', () => get('client-dialog').close());
for (const id of ['station-reload', 'other-reload']) get(id).addEventListener('click', () => location.reload());
function setWidgetView(open) {
  get('station-grid').classList.toggle('widget-focus', open);
  get('widget-view').setAttribute('aria-pressed', String(open));
  get('widget-view').textContent = open ? 'Overview' : 'Widgets';
}
get('widget-view').addEventListener('click', () => setWidgetView(!get('station-grid').classList.contains('widget-focus')));
get('add-form').addEventListener('submit', async event => {
  event.preventDefault();
  const fields = Object.fromEntries(new FormData(event.currentTarget));
  if (await perform(event.submitter, '/api/client', { action: 'create', ...fields }, 'add-error')) get('client-dialog').close();
});
for (const [id, action] of [['microsoft-login', 'login'], ['microsoft-refresh', 'refresh']]) {
  get(id).addEventListener('click', event => void perform(event.currentTarget, '/api/account', { action }));
}
get('microsoft-account').addEventListener('change', () => {
  const picker = get('microsoft-account');
  get('microsoft-select').disabled = picker.disabled || !picker.value || picker.value === state?.account?.username;
});
get('microsoft-select').addEventListener('click', event => void perform(event.currentTarget, '/api/account', {
  action: 'select', username: get('microsoft-account').value,
}));
const commandInput = get('command-input');
commandInput.addEventListener('input', () => {
  commandDraft = commandInput.value;
  commandHistoryPosition = commandHistory.length;
});
commandInput.addEventListener('keydown', event => {
  if (!['ArrowUp', 'ArrowDown'].includes(event.key) || !commandHistory.length || event.isComposing) return;
  event.preventDefault();
  const offset = event.key === 'ArrowUp' ? -1 : 1;
  commandHistoryPosition = Math.max(0, Math.min(commandHistory.length, commandHistoryPosition + offset));
  commandInput.value = commandHistory[commandHistoryPosition] ?? commandDraft;
});
get('command-form').addEventListener('submit', async event => {
  event.preventDefault();
  const original = commandInput.value;
  const command = original.trim();
  const status = get('command-status');
  if (!command) {
    status.textContent = 'Enter a Minecraft command or chat message.';
    commandInput.focus();
    return;
  }
  if (preview) {
    status.textContent = 'Preview only. Start a real headless client to send commands.';
    return;
  }
  const client = state?.clients?.find(item => item.id === selected);
  if (!client?.controller?.ready) {
    status.textContent = client?.recovered
      ? 'Stop the recovered client, then Start it again to reconnect commands.'
      : 'Start the client and wait for its controller to connect.';
    commandInput.focus();
    return;
  }
  const result = await perform(event.submitter ?? get('send-command'), '/api/client-input', { id: client.id, action: 'command', command }, 'command-status');
  if (!result) return;
  if (commandHistory.at(-1) !== command) commandHistory = [...commandHistory.slice(-49), command];
  if (selected !== client.id) return;
  commandHistoryPosition = commandHistory.length;
  commandDraft = '';
  if (commandInput.value === original) commandInput.value = '';
  status.textContent = command.startsWith('/') ? 'Command sent.' : 'Chat message sent.';
  commandInput.focus();
});
window.addEventListener('hashchange', () => {
  route();
  if (!preview && signedIn) void refresh();
});
route();
void refresh();
if (!preview) setInterval(refresh, 2200);
