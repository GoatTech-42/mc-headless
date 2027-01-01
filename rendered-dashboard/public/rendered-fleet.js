'use strict';

function createRenderedFleet() {
  const formatMiB = value => value == null ? '—' : value >= 1024 ? `${(value / 1024).toFixed(1)} GB` : `${Math.round(value)} MB`;
  const clock = new Intl.DateTimeFormat(undefined, { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
  let panel, cards, hostText, loginPanel, loginBody, serverDialog, lastState, lastHelpers, loginPoll, telemetryPoll, cardMap = new Map(), images = new Map(), loginTimer;
  let codeCountdown, codeDeadline, browserDeadline;

  function ensurePanel() {
    if (panel) return panel;
    const grid = document.getElementById('station-grid');
    if (!grid) return null;
    panel = document.createElement('section');
    panel.id = 'fleet-overview';
    panel.className = 'fleet-overview';
    panel.hidden = true;
    panel.innerHTML = `
      <header class="fleet-head">
        <div><p class="fleet-eyebrow">Fieldstation fleet</p><h2>AFK accounts</h2></div>
        <div class="fleet-head-right">
          <div class="fleet-memory"><span id="fleet-memory-label">Server RAM</span><div class="fleet-meter"><i id="fleet-memory-bar"></i></div><span id="fleet-memory-text">—</span></div>
          <button id="fleet-add" type="button">+ Add account</button>
        </div>
      </header>
      <div id="fleet-cards" class="fleet-cards"></div>
      <div id="fleet-login" class="fleet-login" hidden></div>
      <dialog id="fleet-server-dialog" class="fleet-server-dialog" aria-labelledby="fleet-server-title">
        <form id="fleet-server-form">
          <h3 id="fleet-server-title">Server address</h3>
          <p id="fleet-server-account" class="fleet-server-note"></p>
          <label for="fleet-server-address">Minecraft Java server</label>
          <input id="fleet-server-address" name="server" type="text" maxlength="260" autocomplete="off" autocapitalize="none" spellcheck="false" enterkeyhint="done" aria-describedby="fleet-server-hint fleet-server-status" required>
          <p id="fleet-server-hint" class="fleet-server-note">Use a hostname or IPv4 address. Add :port only if your server uses a different port. Saving does not connect.</p>
          <p id="fleet-server-status" class="fleet-server-error" role="alert" hidden></p>
          <div class="fleet-server-buttons">
            <button id="fleet-server-default" type="button" class="quiet">Use DonutSMP</button>
            <button id="fleet-server-cancel" type="button" class="quiet">Cancel</button>
            <button type="submit">Save server</button>
          </div>
        </form>
      </dialog>`;
    grid.parentNode.insertBefore(panel, grid);
    cards = panel.querySelector('#fleet-cards');
    hostText = panel.querySelector('#fleet-memory-text');
    loginPanel = panel.querySelector('#fleet-login');
    loginBody = loginPanel;
    serverDialog = panel.querySelector('#fleet-server-dialog');
    panel.querySelector('#fleet-add').addEventListener('click', () => void startLogin());
    return panel;
  }

  function cardFor(client) {
    let card = cardMap.get(client.id);
    if (card) return card;
    card = document.createElement('article');
    card.className = 'fleet-card';
    card.dataset.client = client.id;
    card.innerHTML = `
      <div class="fleet-card-top">
        <button class="fleet-select" type="button" title="Open this account"></button>
        <span class="fleet-state"></span>
        <button class="fleet-remove" type="button" title="Remove account" hidden>✕</button>
      </div>
      <div class="fleet-shot"><img alt="" hidden><span class="fleet-shot-empty">No in-world frame</span></div>
      <div class="fleet-meta">
        <div><span>Account</span><strong class="fleet-account"></strong></div>
        <div><span>AFK</span><strong class="fleet-afk"></strong></div>
        <div><span>Balance</span><strong class="fleet-balance">—</strong></div>
        <div><span>Memory</span><strong class="fleet-ram">—</strong></div>
        <div class="fleet-server-row" hidden><span>Server</span><strong class="fleet-server-address"></strong></div>
        <label class="fleet-join-row" hidden><input type="checkbox" class="fleet-join-afk"> Send /afk on join</label>
        <div class="fleet-proxy-row"><span>Proxy</span><strong class="fleet-proxy">Direct</strong></div>
      </div>
      <div class="fleet-rambar"><i></i></div>
      <p class="axe-expiry-alert fleet-axe-alert" role="status" hidden></p>
      <div class="fleet-actions"></div>`;
    cards.append(card);
    cardMap.set(client.id, card);
    card.querySelector('.fleet-select').addEventListener('click', () => {
      const rosterButton = document.querySelector(`#roster button[data-client="${CSS.escape(client.id)}"]`);
      if (rosterButton) rosterButton.click();
    });
    return card;
  }

  function flowLabel(client) {
    if (client.status === 'Waiting') return client.waitingReason ? `Queued · ${client.waitingReason}` : 'Queued · waiting for RAM';
    if (client.status !== 'Running') return client.status === 'Stopped' ? 'Offline' : client.status;
    if (client.afk?.active) return 'Earning · attack held';
    if (client.afk?.flow === 'waiting-for-world-and-target') return 'Waiting for chest + axe';
    if (client.inWorld === false) return 'Joining world…';
    if (client.inWorld !== true) return 'World status unknown';
    return 'In world · not armed';
  }

  function paintAxeAlert(card, client, offline) {
    const alert = card.querySelector('.fleet-axe-alert');
    const now = Date.now();
    const inventory = card._telemetry?.radar?.inventory;
    const stack = Number.isInteger(inventory?.selected) && inventory.selected >= 0 && inventory.selected < 9
      ? inventory.slots?.[36 + inventory.selected] : null;
    const remaining = Number.isSafeInteger(stack?.expiresAt) ? stack.expiresAt - now : Infinity;
    const fresh = !offline && client.status === 'Running' && client.inWorld === true &&
      now - card._axeSampledAt < 20_000 && !card._axeTelemetryFailed && card._telemetry?.radar?.connected === true;
    const label = fresh && stack?.id === 'minecraft:netherite_axe' && remaining < 3_600_000
      ? remaining <= 0 ? `${stack.name} expired`
        : `${stack.name} expires in ${remaining < 60_000 ? 'under a minute' : Math.ceil(remaining / 60_000) + ' min'}`
      : '';
    if (alert.textContent !== label) alert.textContent = label;
    alert.hidden = !label;
  }

  function openServerDialog(client, helpers, opener) {
    if (serverDialog.open || !client.connection?.canEditAddress || !['Stopped', 'Error'].includes(client.status)) return;
    const form = serverDialog.querySelector('#fleet-server-form');
    const field = serverDialog.querySelector('#fleet-server-address');
    const status = serverDialog.querySelector('#fleet-server-status');
    const reset = serverDialog.querySelector('#fleet-server-default');
    const cancel = serverDialog.querySelector('#fleet-server-cancel');
    const save = form.querySelector('[type="submit"]');
    serverDialog.querySelector('#fleet-server-account').textContent = `For ${client.account || client.name || client.id}`;
    field.value = client.connection.address || '';
    field.placeholder = 'play.your-server.com:25565';
    status.textContent = '';
    status.hidden = true;
    let pending = false;
    const persist = async address => {
      if (pending) return;
      pending = true;
      for (const node of [field, reset, cancel, save]) node.disabled = true;
      status.hidden = true;
      try {
        await helpers.request('/api/fleet/server', { clientId: client.id, address });
        serverDialog.close();
        await helpers.refresh();
      } catch (error) {
        status.textContent = error.message || 'Could not save the server address.';
        status.hidden = false;
      } finally {
        pending = false;
        for (const node of [field, reset, cancel, save]) node.disabled = false;
      }
    };
    form.onsubmit = event => { event.preventDefault(); void persist(field.value.trim()); };
    reset.onclick = () => void persist(null);
    cancel.onclick = () => serverDialog.close();
    serverDialog.oncancel = event => { if (pending) event.preventDefault(); };
    serverDialog.onclose = () => (opener.isConnected ? opener : cardMap.get(client.id)?.querySelector('.fleet-select'))?.focus();
    serverDialog.showModal();
    field.focus();
    field.select();
  }

  function paintCard(client, helpers) {
    const card = cardFor(client);
    card.hidden = false;
    card.classList.toggle('is-selected', helpers.selected === client.id);
    card.classList.toggle('is-live', client.status === 'Running');
    card.querySelector('.fleet-select').textContent = client.name || client.username || client.id;
    card.querySelector('.fleet-shot img').alt = `${client.name || client.username || client.id} in-game camera`;
    const state = card.querySelector('.fleet-state');
    state.textContent = client.status;
    state.dataset.status = client.status;
    card.querySelector('.fleet-account').textContent = client.account || client.username || client.profile || '—';
    const connection = client.connection;
    const joinRow = card.querySelector('.fleet-join-row');
    const joinBox = joinRow.querySelector('input');
    joinRow.hidden = !connection;
    joinRow.title = 'Applies from the next time this account joins.';
    joinBox.checked = connection?.joinAfk === true;
    joinBox.disabled = helpers.preview || helpers.offline;
    joinBox.onchange = async () => {
      joinBox.disabled = true;
      try { await helpers.request('/api/fleet/join-afk', { clientId: client.id, enabled: joinBox.checked }); await helpers.refresh(); }
      catch (error) { joinBox.checked = !joinBox.checked; joinRow.title = error.message; }
      finally { joinBox.disabled = false; }
    };
    const serverRow = card.querySelector('.fleet-server-row');
    const serverAddress = serverRow.querySelector('strong');
    serverRow.hidden = !connection?.address;
    serverAddress.textContent = connection?.address || '';
    serverAddress.title = connection?.address || '';
    card.querySelector('.fleet-afk').textContent = client.inWorld && connection?.mode === 'idle' ? 'Idle · no script' : flowLabel(client);
    paintAxeAlert(card, client, helpers.offline);
    const balance = card._telemetry?.donutBalance;
    const history = Array.isArray(balance?.history) ? balance.history : [];
    const latest = history.reduce((newest, sample) => !newest || (sample?.time ?? 0) > (newest.time ?? 0) ? sample : newest, null) ?? balance;
    if (connection && !connection.scriptAvailable) card.querySelector('.fleet-balance').textContent = '—';
    else if (latest?.amount) card.querySelector('.fleet-balance').textContent = latest.amount;
    card.querySelector('.fleet-ram').textContent = `${formatMiB(client.memoryMiB)} / ${formatMiB(client.memoryMaxMiB)}`;
    const proxyText = card.querySelector('.fleet-proxy');
    proxyText.textContent = client.proxy?.label || 'Direct';
    proxyText.title = client.proxy ? 'Game traffic routes through this proxy' : 'Game traffic connects directly';
    const bar = card.querySelector('.fleet-rambar i');
    bar.style.width = client.memoryMaxMiB ? `${Math.min(100, (client.memoryMiB || 0) / client.memoryMaxMiB * 100)}%` : '0%';
    const shot = card.querySelector('.fleet-shot');
    const img = shot.querySelector('img');
    const empty = shot.querySelector('.fleet-shot-empty');
    const cameraReady = client.status === 'Running' && client.inWorld === true && client.cameraReady === true;
    shot.classList.toggle('is-live', cameraReady);
    if (cameraReady) {
      if (!img.dataset.client || img.dataset.client !== client.id) {
        img.dataset.client = client.id;
        img.dataset.stamp = '';
        img.hidden = true;
      }
      if (!img.getAttribute('src')) {
        img.src = `/api/rendered-camera?client=${encodeURIComponent(client.id)}&frame=${Date.now()}`;
        img.dataset.stamp = String(Date.now());
      } else if (Date.now() - Number(img.dataset.stamp || 0) > 4800) {
        img.dataset.stamp = String(Date.now());
        img.src = `/api/rendered-camera?client=${encodeURIComponent(client.id)}&frame=${img.dataset.stamp}`;
      }
      img.onload = () => { img.hidden = false; empty.hidden = true; };
      img.onerror = () => { img.hidden = true; empty.hidden = false; empty.textContent = 'Waiting for a fresh frame…'; };
      empty.hidden = !img.hidden;
      if (img.hidden) empty.textContent = 'Waiting for a fresh frame…';
    } else {
      img.hidden = true; img.removeAttribute('src'); img.dataset.client = ''; img.dataset.stamp = '';
      empty.hidden = false;
      empty.textContent = client.status === 'Running' ? 'Joining world…' : 'Offline';
    }
    const actions = card.querySelector('.fleet-actions');
    actions.replaceChildren();
    const button = (label, action, className) => {
      const el = document.createElement('button');
      el.type = 'button'; el.textContent = label; if (className) el.className = className;
      el.disabled = helpers.preview || helpers.offline || !client.controlAvailable && action === 'rendered-afk-stop';
      el.addEventListener('click', async () => {
        el.disabled = true;
        try { await helpers.request(['stop', 'start'].includes(action) ? '/api/client' : '/api/client-input', { id: client.id, action }); await helpers.refresh(); }
        catch (error) { el.title = error.message; el.disabled = false; }
      });
      actions.append(el); return el;
    };
    if (connection?.canChooseMode) {
      if (client.status === 'Waiting' || client.status === 'Starting' || client.status === 'Stopping') {
        const busy = document.createElement('button'); busy.type = 'button'; busy.disabled = true;
        busy.textContent = client.status === 'Waiting' ? 'Queued for RAM' : `${client.status}…`;
        actions.append(busy);
      } else if (client.status === 'Running') {
        if (client.afk?.active) button('Stop script', 'rendered-afk-stop', 'fleet-btn-stop');
        else if (connection.scriptAvailable && client.inWorld) button('Start script', 'rendered-start-afk', 'fleet-btn-start');
        button('Disconnect', 'stop', 'quiet');
      } else {
        button('Start idle', 'start', 'fleet-btn-start');
        if (connection.scriptAvailable) button('Start + script', 'rendered-start-afk');
      }
      if (connection.canEditAddress) {
        const edit = document.createElement('button');
        edit.type = 'button'; edit.className = 'quiet'; edit.textContent = 'Change server';
        edit.disabled = helpers.preview || helpers.offline || !['Stopped', 'Error'].includes(client.status);
        edit.title = !['Stopped', 'Error'].includes(client.status) ? 'Disconnect before changing the server.' : '';
        edit.onclick = () => openServerDialog(client, helpers, edit);
        actions.append(edit);
      }
    } else if (client.afk?.active) {
      button('Stop AFK', 'rendered-afk-stop', 'fleet-btn-stop');
      button('Refresh arm', 'rendered-afk-start', 'quiet');
    } else if (client.status === 'Waiting') {
      const busy = document.createElement('button'); busy.type = 'button'; busy.disabled = true; busy.textContent = 'Queued for RAM'; busy.title = client.waitingReason || 'Starts automatically when RAM is available'; actions.append(busy);
    } else if (client.afk?.flow === 'waiting-for-world-and-target') {
      const busy = document.createElement('button'); busy.type = 'button'; busy.disabled = true; busy.textContent = 'Arming…'; actions.append(busy);
    } else {
      button(client.status === 'Running' ? 'Start AFK' : 'Start + AFK', 'rendered-start-afk', 'fleet-btn-start');
      if (client.status === 'Running') button('Stop', 'stop', 'quiet');
    }
    const proxyBtn = document.createElement('button');
    proxyBtn.type = 'button';
    proxyBtn.className = 'quiet';
    proxyBtn.textContent = client.proxy ? 'Edit proxy' : 'Proxy';
    proxyBtn.disabled = client.primary === true || client.id === 'rendered-primary' || helpers.preview;
    if (client.primary === true || client.id === 'rendered-primary') proxyBtn.title = 'Primary slot stays direct while its managed service is untouched.';
    proxyBtn.onclick = async () => {
      const current = client.proxy?.label || '';
      const message = client.proxy
        ? `Current: ${current}${client.proxy.hasPassword ? ' (password saved; re-enter full URL to keep auth)' : ''}\nEnter the full proxy URL (socks5://, socks5h:// or http://), or leave blank to remove it:`
        : 'Enter a proxy URL (socks5://, socks5h:// or http://host:port, optional user:pass@):';
      const value = await window.appleDialog({ title: 'Proxy', message, value: client.proxy?.hasPassword ? '' : current });
      if (value === null) return;
      proxyBtn.disabled = true;
      try {
        await helpers.request('/api/fleet/proxy', { clientId: client.id, proxy: value.trim() });
        await helpers.refresh();
      } catch (error) {
        proxyBtn.disabled = false;
        proxyBtn.title = error.message;
        void window.appleDialog({ title: 'Proxy not saved', message: error.message, cancel: '' });
      }
    };
    actions.append(proxyBtn);
    const remove = card.querySelector('.fleet-remove');
    remove.hidden = client.primary === true || client.id === 'rendered-primary' || client.id === 'rendered-x3xa' || helpers.preview;
    remove.onclick = async () => {
      if (!await window.appleDialog({ title: 'Remove account?', message: `Remove ${client.account || client.name} from the fleet and stop its AFK session?`, ok: 'Remove', destructive: true })) return;
      remove.disabled = true;
      try { await helpers.request('/api/fleet/remove', { clientId: client.id }); card.remove(); cardMap.delete(client.id); await helpers.refresh(); }
      catch (error) { remove.disabled = false; remove.title = error.message; }
    };
  }

  async function pollTelemetry() {
    if (!panel || panel.hidden || document.hidden || !lastHelpers) return;
    const clients = (lastState?.clients ?? []).filter(client => client.engine === 'rendered');
    for (const client of clients) {
      const card = cardMap.get(client.id);
      if (!card) continue;
      const sampledAt = Date.now();
      try {
        const telemetry = await lastHelpers.request(`/api/client-telemetry?client=${encodeURIComponent(client.id)}`);
        if (sampledAt < (card._axeSampledAt ?? 0)) continue;
        card._telemetry = telemetry;
        card._axeSampledAt = sampledAt;
        card._axeTelemetryFailed = false;
      } catch {
        if (sampledAt >= (card._axeSampledAt ?? 0)) {
          card._axeSampledAt = sampledAt;
          card._axeTelemetryFailed = true;
        }
      }
    }
    if (lastState && lastHelpers) render(lastState, lastHelpers);
  }

  function confirmedLogin(view) {
    return view.state === 'idle' && !!view.slot && (lastState?.clients ?? [])
      .some(client => client.engine === 'rendered' && client.slotId === view.slot);
  }

  async function pollLogin() {
    if (!lastHelpers) return;
    try {
      const view = await lastHelpers.request('/api/fleet/login');
      paintLogin(view, lastHelpers);
      if (['starting', 'waiting', 'provisioning'].includes(view.state)) {
        clearTimeout(loginTimer);
        loginTimer = setTimeout(pollLogin, 1800);
      } else if (view.state === 'idle' && view.slot && !confirmedLogin(view)) {
        await lastHelpers.refresh();
      }
    } catch (error) {
      if (loginPanel && !loginPanel.hidden) loginBody.innerHTML = `<p class="fleet-login-error">${error.message}</p>`;
    }
  }

  function paintCodeCountdown(view) {
    clearInterval(codeCountdown);
    const timer = loginBody.querySelector('#fleet-code-countdown');
    if (!timer) { codeDeadline = undefined; browserDeadline = undefined; return; }
    const end = performance.now() + view.remainingMs;
    browserDeadline = codeDeadline === view.expiresAt ? Math.min(browserDeadline, end) : end;
    codeDeadline = view.expiresAt;
    const tick = () => {
      const total = Math.max(0, Math.ceil((browserDeadline - performance.now()) / 1000));
      const label = `${Math.floor(total / 60)}:${String(total % 60).padStart(2, '0')}`;
      if (timer.textContent !== label) timer.textContent = label;
      if (!total || loginPanel.hidden) clearInterval(codeCountdown);
    };
    codeCountdown = setInterval(tick, 250);
    tick();
  }

  function paintLogin(view, helpers) {
    if (!loginPanel) return;
    clearInterval(codeCountdown);
    loginPanel.hidden = false;
    if (view.state === 'idle' && (!view.message || confirmedLogin(view))) {
      clearTimeout(loginTimer);
      loginBody.replaceChildren();
      loginPanel.hidden = true;
      panel.querySelector('#fleet-add').disabled = false;
      return;
    }
    panel.querySelector('#fleet-add').disabled = true;
    const code = view.code ? `<div class="fleet-code-row"><code>${escapeHtml(view.code)}</code><button type="button" id="fleet-copy-code">Copy code</button></div>` : '';
    const link = view.link ? `<p><a href="${escapeHtml(view.link)}" target="_blank" rel="noopener noreferrer">Open Microsoft sign-in link</a> <button type="button" id="fleet-copy-link">Copy link</button></p>` : '';
    const busy = ['starting', 'waiting', 'provisioning'].includes(view.state);
    const canCancel = view.state === 'starting' || view.state === 'waiting';
    const countdown = view.state === 'waiting' && !!view.code && Number.isSafeInteger(view.expiresAt) && Number.isSafeInteger(view.remainingMs);
    loginBody.innerHTML = `
      <div class="fleet-login-card">
        <div class="fleet-login-head"><strong>Add a Minecraft account</strong>
          ${canCancel ? '<button type="button" id="fleet-login-cancel">Cancel</button>' : busy ? '' : '<button type="button" id="fleet-login-close">Close</button>'}</div>
        <p class="fleet-login-msg">${escapeHtml(view.message || (busy ? 'Waiting for Microsoft device sign-in…' : ''))}</p>
        ${code}${link}
        ${countdown ? '<p class="fleet-login-hint">Fieldstation wait time: <strong id="fleet-code-countdown" role="timer"></strong>. Microsoft may expire the code sooner.</p>' : ''}
        ${view.state === 'waiting' ? '<p class="fleet-login-hint">Open the link, enter the code, and approve with the Microsoft account you want farming. The dashboard creates its slot, then you choose how to start it.</p>' : ''}
        ${view.state === 'error' ? `<p class="fleet-login-error">${escapeHtml(view.message || 'Sign-in failed.')}</p>` : ''}
      </div>`;
    paintCodeCountdown(view);
    const close = loginBody.querySelector('#fleet-login-close');
    if (close) close.onclick = () => { loginPanel.hidden = true; panel.querySelector('#fleet-add').disabled = false; };
    const cancel = loginBody.querySelector('#fleet-login-cancel');
    if (cancel) cancel.onclick = async () => { try { const next = await helpers.request('/api/fleet/login', { action: 'cancel' }); paintLogin(next, helpers); } catch {} };
    const copy = (id, value) => { const el = loginBody.querySelector(id); if (el) el.onclick = () => { void navigator.clipboard?.writeText(value); el.textContent = 'Copied'; }; };
    if (view.code) copy('#fleet-copy-code', view.code);
    if (view.link) copy('#fleet-copy-link', view.link);
    if (busy) { clearTimeout(loginTimer); loginTimer = setTimeout(pollLogin, 1500); }
  }

  function escapeHtml(text) {
    return String(text ?? '').replace(/[&<>"']/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));
  }

  async function startLogin() {
    if (!lastHelpers) return;
    panel.querySelector('#fleet-add').disabled = true;
    try {
      const view = await lastHelpers.request('/api/fleet/login', { action: 'start' });
      paintLogin(view, lastHelpers);
    } catch (error) {
      paintLogin({ state: 'error', message: error.message }, lastHelpers);
    }
  }

  function render(state, helpers) {
    ensurePanel();
    if (!panel) return;
    lastState = state; lastHelpers = helpers;
    const enabled = Boolean(state?.host?.fleet);
    panel.hidden = !enabled;
    if (!enabled) { clearTimeout(loginTimer); clearInterval(codeCountdown); return; }
    const clients = (state.clients ?? []).filter(client => client.engine === 'rendered');
    // Remove stale cards.
    const ids = new Set(clients.map(client => client.id));
    for (const [id, card] of cardMap) if (!ids.has(id)) { card.remove(); cardMap.delete(id); }
    for (const client of clients) paintCard(client, helpers);
    const fleetMemory = clients.reduce((sum, client) => sum + (client.memoryMiB || 0), 0);
    const hostMem = state.host?.hostMemory;
    if (hostMem) {
      hostText.textContent = `${formatMiB(hostMem.usedMiB)} / ${formatMiB(hostMem.totalMiB)} · fleet ${formatMiB(fleetMemory)}`;
      panel.querySelector('#fleet-memory-bar').style.width = `${Math.min(100, hostMem.totalMiB ? hostMem.usedMiB / hostMem.totalMiB * 100 : 0)}%`;
    } else {
      hostText.textContent = `fleet ${formatMiB(fleetMemory)}`;
    }
    const running = clients.filter(client => client.status === 'Running').length;
    panel.querySelector('#fleet-memory-label').textContent = `Server RAM · ${clients.length} account${clients.length === 1 ? '' : 's'} · ${running} running`;
    if (!loginPoll) loginPoll = setInterval(() => void pollLogin(), 3000);
    if (!telemetryPoll) telemetryPoll = setInterval(() => void pollTelemetry(), 9000);
    if (!panel.dataset.primed) { panel.dataset.primed = '1'; setTimeout(() => void pollTelemetry(), 250); }
    if (loginPanel && !loginPanel.hidden) clearTimeout(loginTimer), loginTimer = setTimeout(pollLogin, 800);
  }

  return { update(state, helpers) { render(state, helpers); } };
}

window.renderedFleet = createRenderedFleet();
