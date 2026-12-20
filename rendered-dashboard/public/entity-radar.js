const RANGE = 32;
const CAP = 64;
const KINDS = { player: 'Player', hostile: 'Hostile', animal: 'Animal', other: 'Other' };
const FILTERS = { all: 'All', player: 'Players', hostile: 'Hostile', animal: 'Animals', other: 'Other' };
const PLOT_RADIUS = 40;
const TEXT = {
  stopped: 'Start a client to scan nearby entities.',
  waiting: 'Waiting for client radar data.',
  offline: 'Connect the client to a world to see nearby entities.',
  recovered: 'Stop and start the recovered client to reconnect radar.',
  ready: '',
};
const finitePoint = p => p && [p.x, p.y, p.z].every(Number.isFinite);

export function radarEntries(radar) {
  if (!radar?.connected || !finitePoint(radar.origin) || !Array.isArray(radar.entries)) return [];
  const { x, y, z } = radar.origin;
  const ids = new Set();
  return radar.entries.slice(0, CAP).flatMap(entity => {
    if (!Number.isSafeInteger(entity?.id) || ids.has(entity.id) || !finitePoint(entity.position)) return [];
    const dx = entity.position.x - x, dy = entity.position.y - y, dz = entity.position.z - z;
    const distance = Math.hypot(dx, dy, dz);
    if (distance > RANGE) return [];
    ids.add(entity.id);
    const kind = Object.hasOwn(KINDS, entity.kind) ? entity.kind : 'other';
    const name = kind === 'player' && typeof entity.name === 'string' ? entity.name.trim() : '';
    return [{ id: entity.id, kind, name, dx, dy, dz, distance }];
  }).sort((a, b) => a.distance - b.distance || a.id - b.id);
}

export function radarClusters(entries, scopeWidth) {
  // Merge nearest centroids until markers no longer overlap. Recompute centroids after each merge.
  // Each merge reduces the number of groups, so the loop is bounded by the 64-entry scan cap.
  const overlap = 33 * RANGE / (PLOT_RADIUS * Math.max(160, scopeWidth || 320) / 100);
  const groups = [...entries].sort((a, b) => a.id - b.id)
    .map(entry => ({ key: entry.id, x: entry.dx, z: entry.dz, entries: [entry] }));
  for (;;) {
    let pair = null, best = overlap * overlap;
    for (let i = 0; i < groups.length; i++) {
      for (let j = i + 1; j < groups.length; j++) {
        const square = (groups[i].x - groups[j].x) ** 2 + (groups[i].z - groups[j].z) ** 2;
        if (square < best) { best = square; pair = [i, j]; }
      }
    }
    if (!pair) break;
    const [i, j] = pair, a = groups[i], b = groups[j];
    const n = a.entries.length, m = b.entries.length;
    groups[i] = {
      key: a.key, x: (a.x * n + b.x * m) / (n + m), z: (a.z * n + b.z * m) / (n + m),
      entries: [...a.entries, ...b.entries].sort((left, right) => left.distance - right.distance || left.id - right.id),
    };
    groups.splice(j, 1);
  }
  return groups.sort((a, b) => Math.hypot(a.x, a.z) - Math.hypot(b.x, b.z) || a.key - b.key);
}

const GLYPHS = {
  you: '<circle r="6"/><path d="M0 -9v5m0 8v5m-9 -9h5m8 0h5"/><circle r="1.4" fill="currentColor"/>',
  player: '<circle r="5"/>',
  hostile: '<path d="m0 -6 6 10h-12z"/>',
  animal: '<rect x="-4.5" y="-4.5" width="9" height="9"/>',
  other: '<path d="m0 -5 5 5-5 5-5 -5z"/>',
};
const glyph = kind => `<svg class="fs-radar-glyph" viewBox="-10 -10 20 20" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.4">${GLYPHS[kind]}</svg>`;
const ticks = Array.from({length: 36}, (_, i) => {
  const angle = i * Math.PI / 18, edge = i % 3 === 0 ? 42 : 41;
  return `<line class="${i % 3 === 0 ? 'fs-radar-tick-major' : ''}" x1="${50 + Math.cos(angle) * 40}" y1="${50 + Math.sin(angle) * 40}" x2="${50 + Math.cos(angle) * edge}" y2="${50 + Math.sin(angle) * edge}"/>`;
}).join('');
const scope = `<svg class="fs-radar-scope-art" viewBox="0 0 100 100" aria-hidden="true">
  <defs><pattern id="fs-radar-grid" width="5" height="5" patternUnits="userSpaceOnUse"><path d="M5 0H0V5"/></pattern></defs>
  <circle class="fs-radar-disc" cx="50" cy="50" r="40"/>
  <circle cx="50" cy="50" r="40" fill="url(#fs-radar-grid)"/>
  <path class="fs-radar-axes" d="M10 50h80M50 10v80"/>
  <g class="fs-radar-rings"><circle cx="50" cy="50" r="10"/><circle cx="50" cy="50" r="20"/><circle cx="50" cy="50" r="30"/><circle cx="50" cy="50" r="40"/></g>
  <g class="fs-radar-ticks">${ticks}</g>
  <g class="fs-radar-cardinals" text-anchor="middle"><text class="fs-radar-north" x="50" y="6">N</text><text x="50" y="96">S</text><text x="96" y="51">E</text><text x="4" y="51">W</text></g>
  <g class="fs-radar-scale"><text x="53" y="15">32 blocks</text><text x="53" y="28.5">16</text></g>
</svg>`;
const labelFor = entry => entry.name || KINDS[entry.kind];
const countLabel = (n, singular, plural = `${singular}s`) => `${n} ${n === 1 ? singular : plural}`;
const compass = (x,z) => Math.hypot(x, z) < .05 ? '' : ['N','NE','E','SE','S','SW','W','NW'][(Math.round(Math.atan2(x,-z) / (Math.PI / 4)) + 8) % 8];
const groundDistance = (x,z) => `${Math.hypot(x,z).toFixed(1)} blocks${compass(x,z) ? ` ${compass(x,z)}` : ''}`;
const text = (el, value) => { if (el.textContent !== value) el.textContent = value; };

export function mountEntityRadar(root) {
  if (!root) return { update() {} };
  root.innerHTML = `<header class="fs-radar-heading">
    <div><div class="fs-radar-label">Players / Nearby</div><h3 id="radar-title">Entity radar</h3></div>
    <div class="fs-radar-total"><span data-total></span><span>32-block scan</span></div>
  </header>
  <div class="fs-radar-filters" role="group" aria-label="Filter radar contacts">${Object.entries(FILTERS).map(([key, name]) => `<button type="button" data-kind="${key}" aria-pressed="${key === 'all'}">${name}</button>`).join('')}</div>
  <div class="fs-radar-body">
    <div class="fs-radar-map">
      <div class="fs-radar-map-label fs-radar-label">Top-down<span>North up</span></div>
      <div class="fs-radar-scope" aria-label="North-up radar plot">${scope}<div class="fs-radar-origin" aria-hidden="true">${glyph('you')}</div><div class="fs-radar-markers"></div></div>
      <div class="fs-radar-legend" aria-label="Marker legend"><span>${glyph('you')}You</span>${Object.entries(KINDS).map(([k, v]) => `<span>${glyph(k)}${v}</span>`).join('')}<span><i aria-hidden="true">12</i>Cluster</span></div>
    </div>
    <div class="fs-radar-inspector" id="radar-contact-details">
      <div class="fs-radar-label" data-inspector-label>Selected on map</div>
      <h4 data-inspector-title></h4><p class="fs-radar-meta" data-inspector-meta></p>
      <ul class="fs-radar-items" aria-label="Selected contacts"></ul>
      <p class="fs-radar-hint" data-inspector-hint></p>
    </div>
  </div>
  <footer class="fs-radar-footer"><span>Distances along the ground</span><span>Fieldstation / Radar</span></footer>`;
  const find = q => root.querySelector(q);
  const plot = find('.fs-radar-scope'), markerLayer = find('.fs-radar-markers'), total = find('[data-total]');
  const filterButtons = [...root.querySelectorAll('[data-kind]')];
  const inspectorLabel = find('[data-inspector-label]'), title = find('[data-inspector-title]'), meta = find('[data-inspector-meta]'), hint = find('[data-inspector-hint]'), list = find('.fs-radar-items');
  const buttons = new Map();
  let clientId, entries = [], status = 'stopped', filter = 'all', selectedId = null;
  let detailSignature = '', currentGroups = [], measuredWidth = 0;

  function details(group) {
    if (!group) {
      const state = status !== 'ready' ? status : entries.length ? 'filtered' : 'empty';
      const labels = { stopped:'Radar offline', recovered:'Radar offline', waiting:'Radar waiting', offline:'Not in world', filtered:'No matching contacts', empty:'No nearby contacts' };
      paintDetails(state, false, labels[state], '', [], TEXT[state] || (state === 'filtered' ? 'Try a different filter.' : 'Contacts appear here as they come into range.'));
      return;
    }
    const cluster = group.entries.length > 1;
    const rows = new Map();
    for (const entry of group.entries) {
      const label = labelFor(entry);
      const key = `${entry.kind}:${label}`;
      const row = rows.get(key);
      if (row) row.count++;
      else rows.set(key, { kind: entry.kind, label, count: 1 });
    }
    const heading = cluster ? 'Selected cluster' : labelFor(group.entries[0]);
    const note = cluster ? `${countLabel(group.entries.length,'contact')} · ${groundDistance(group.x, group.z)}` : `${KINDS[group.entries[0].kind]} · ${groundDistance(group.x, group.z)}`;
    const items = cluster ? [...rows.values()].sort((a,b) => a.kind === 'player' && b.kind !== 'player' ? -1 : b.kind === 'player' && a.kind !== 'player' ? 1 : b.count - a.count || a.label.localeCompare(b.label)) : [];
    paintDetails(JSON.stringify([heading,note,items]), true, heading, note, items, 'Select a marker to see what’s there.');
  }

  function paintDetails(signature, selected, headline, note, rows, caption) {
    if (signature === detailSignature) return;
    detailSignature = signature;
    text(inspectorLabel, selected ? 'Selected on map' : 'Radar status');
    text(title, headline);
    text(meta, note);
    meta.hidden = !note;
    list.replaceChildren(...rows.map(row => {
      const li = document.createElement('li');
      li.innerHTML = glyph(row.kind) + '<span></span><b></b>';
      li.querySelector('span').textContent = row.label;
      li.querySelector('b').textContent = `×${row.count}`;
      return li;
    }));
    list.hidden = rows.length === 0;
    text(hint, caption);
  }

  function render() {
    const visible = filter === 'all' ? entries : entries.filter(entry => entry.kind === filter);
    text(total, status === 'ready' ? countLabel(visible.length, 'contact') : 'No live scan');
    for (const button of filterButtons) button.setAttribute('aria-pressed', String(button.dataset.kind === filter));
    plot.dataset.live = String(status === 'ready');
    currentGroups = radarClusters(visible, measuredWidth);
    const selected = currentGroups.find(group => group.entries.some(entry => entry.id === selectedId))
      ?? currentGroups.find(group => group.entries.length > 1) ?? currentGroups[0];
    if (!selected || !selected.entries.some(entry => entry.id === selectedId)) selectedId = selected?.entries[0].id ?? null;
    const keys = new Set(currentGroups.map(group => group.key));
    for (const [key, button] of buttons) {
      if (!keys.has(key)) { button.remove(); buttons.delete(key); }
    }
    for (const group of currentGroups) {
      let button = buttons.get(group.key);
      if (!button) {
        button = document.createElement('button');
        button.type = 'button';
        button.className = 'fs-radar-marker';
        button.setAttribute('aria-controls', 'radar-contact-details');
        button.addEventListener('click', () => {
          const target = currentGroups.find(current => current.key === group.key);
          if (!target) return;
          selectedId = target.entries[0].id;
          render();
        });
        buttons.set(group.key, button);
        markerLayer.append(button);
      }
      const count = group.entries.length;
      const kind = count > 1 ? 'cluster' : group.entries[0].kind;
      const body = `${kind}:${count}`;
      if (button.dataset.body !== body) {
        button.dataset.body = body;
        button.dataset.marker = kind;
        button.innerHTML = count > 1 ? `<span>${count}</span>` : glyph(kind);
      }
      button.style.left = `${50 + group.x / RANGE * PLOT_RADIUS}%`;
      button.style.top = `${50 + group.z / RANGE * PLOT_RADIUS}%`;
      button.setAttribute('aria-pressed', String(group === selected));
      const caption = count > 1 ? `${count} contact cluster` : labelFor(group.entries[0]);
      const accessible = `${caption}, ${groundDistance(group.x,group.z)}`;
      button.setAttribute('aria-label', accessible);
      button.title = accessible;
    }
    details(selected);
  }

  const resize = typeof ResizeObserver === 'function' ? new ResizeObserver(items => {
    const next = items[0]?.contentRect.width;
    if (!next || Math.abs(measuredWidth - next) < 1) return;
    measuredWidth = next;
    render();
  }) : null;
  resize?.observe(plot);
  for (const button of filterButtons) button.addEventListener('click', () => {
    filter = button.dataset.kind;
    render();
  });
  render();
  return { update(radar, client) {
    if (clientId !== client?.id) { clientId = client?.id; selectedId = null; }
    entries = radarEntries(radar);
    status = radar?.connected && finitePoint(radar.origin) ? 'ready' : radar?.connected ? 'waiting' : radar ? 'offline'
      : client?.recovered ? 'recovered' : client?.status === 'Running' ? 'waiting' : 'stopped';
    render();
  } };
}
