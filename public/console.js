'use strict';
(() => {
  const root = '/api/admin';
  let catalog, library = 'uploads', editingProfile = null, config = null, approval, requestSerial = 0, configSerial = 0, epoch = 0;
  let manageVersion = '';
  let activePane = document.querySelector('.pane.cur')?.id.slice(5);
  const input = $('admin-config-source');
  const html = (tag, cls, text) => {
    const node = document.createElement(tag);
    if (cls) node.className = cls;
    if (text != null) node.textContent = text;
    return node;
  };
  function icon(id) {
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    const use = document.createElementNS('http://www.w3.org/2000/svg', 'use');
    svg.setAttribute('aria-hidden', 'true');
    use.setAttribute('href', '/console-icons.svg#' + id);
    svg.append(use);
    return svg;
  }
  function button(label, click, cls = 'btn') {
    const b = html('button', cls, label); b.type = 'button'; b.addEventListener('click', click); return b;
  }
  function message(id, text, bad = false) {
    const node = $(id);
    node.hidden = !text;
    node.textContent = text || '';
    node.classList.toggle('is-error', bad);
  }
  const pair = (title, detail) => {
    const node = html('span');
    node.append(html('span', 'entity-name', title), html('span', 'entity-sub', detail));
    return node;
  };
  const empty = text => html('p', 'empty-row', text);
  const labelMods = n => `${n} uploaded ${n === 1 ? 'mod' : 'mods'}`;
  const size = n => n < 1024 * 1024 ? `${Math.max(0.1, n / 1024).toFixed(1)} KiB` : `${(n / 1024 / 1024).toFixed(1)} MiB`;
  async function api(url = '', method = 'GET', body, filename) {
    const opts = { method, cache: 'no-store', headers: { 'X-MC-Admin': '1' } };
    if (body !== undefined) {
      opts.headers['Content-Type'] = filename ? 'application/octet-stream' : 'application/json';
      if (filename) opts.headers['X-MC-Filename'] = filename;
      opts.body = filename ? body : JSON.stringify(body);
    }
    const version = drafts ? (manageVersion || instanceVersion) : '';
    const res = await apiFetch(root + (version ? '/' + version : '') + url, opts);
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || 'The dashboard could not complete this request');
    return data;
  }
  async function refresh() {
    const ticket = ++requestSerial;
    const next = await api();
    if (ticket !== requestSerial || !authed) return;
    catalog = next;
    renderMods(); renderConfigs(); scriptProfiles(); renderOverview();
  }
  async function runAction(target, work, status) {
    const session = epoch;
    message(target, '');
    try {
      const result = await work();
      if (epoch !== session) return false;
      await refresh();
      if (epoch !== session) return false;
      message(target, typeof status === 'function' ? status(result) : status);
      return true;
    } catch (e) { if (epoch === session) message(target, e.message, true); return false; }
  }
  function confirmAction(title, desc, verb) {
    const dialog = $('admin-confirm');
    $('confirm-title').textContent = title;
    $('confirm-desc').textContent = desc;
    $('confirm-submit').textContent = verb;
    dialog.returnValue = '';
    dialog.showModal();
    return new Promise(resolve => dialog.addEventListener('close', () => resolve(dialog.returnValue === 'confirm'), { once: true }));
  }
  function renderMods() {
    if (!catalog) return;
    const picked = catalog.selected, legacy = catalog.legacyProfile;
    $('launch-label').textContent = !picked && legacy ? 'Existing setup' : 'Selected draft';
    $('launch-profile').textContent = picked?.name || legacy?.name || 'Locked baseline';
    $('admin-version').hidden = false;
    $('admin-version').textContent = 'MC ' + catalog.gameVersion;
    $('admin-baseline').hidden = !picked;
    $('admin-baseline').textContent = legacy ? 'Use existing setup' : 'Use baseline';
    const versionMismatch = picked && picked.gameVersion !== catalog.gameVersion;
    $('launch-description').textContent = versionMismatch ? 'Selected draft uses MC ' + picked.gameVersion + '. Use the baseline or select a matching profile.' :
      picked ? `${labelMods(picked.mods.length)} plus the locked baseline.` : legacy ? 'Reference to your existing 1.21.11 mods, MineScript scripts, and settings. No files are copied.' : 'Use the pinned Fabric mods, with no uploaded JARs selected.';
    const approved = $('approved-bundle');
    approved.hidden = !catalog.approved;
    approved.textContent = catalog.approved ? 'Approved: ' + (catalog.approved.profile?.name || 'Locked baseline') + ' · ' + catalog.approved.fingerprint.slice(0, 8) : '';
    const profiles = $('admin-profiles');
    profiles.replaceChildren();
    if (legacy) {
      const row = html('div', 'profile-item legacy-profile');
      row.append(pair(legacy.name, 'Existing launch setup · read-only'));
      const choose = button('Select', () => runAction('mods-feedback', () => api('/selection', 'PUT', { id: legacy.id }), 'Existing setup selected as the reference. Your game is unchanged.'));
      choose.disabled = !picked;
      choose.setAttribute('aria-label', 'Select ' + legacy.name);
      row.append(choose);
      if (!picked) row.append(html('span', 'tag on', 'Existing setup'));
      profiles.append(row);
    }
    if (!catalog.profiles.length && !legacy) {
      const hint = empty('No profiles yet. Save sets for different jobs on this instance.');
      profiles.append(hint); return drawLibrary();
    }
    for (const p of catalog.profiles) {
      const row = html('div', 'profile-item');
      const selected = p.id === picked?.id && p.revision === picked.revision;
      const edit = button('', () => showProfile(p), 'profile-edit');
      edit.append(pair(p.name, `MC ${p.gameVersion} · ${labelMods(p.mods.length)}`));
      edit.setAttribute('aria-label', 'Edit ' + p.name);
      edit.disabled = p.gameVersion !== catalog.gameVersion;
      const actions = html('div', 'profile-aux');
      const choose = button('Select', async () => {
        await runAction('mods-feedback', () => api('/selection', 'PUT', { id: p.id, revision: p.revision }), 'Draft selected. The current session is unchanged.');
      });
      choose.disabled = selected || p.gameVersion !== catalog.gameVersion;
      choose.setAttribute('aria-label', 'Select ' + p.name);
      actions.append(choose);
      row.append(edit, actions);
      if (selected) row.append(html('span', 'tag on', 'Selected draft'));
      else if (p.id === picked?.id) row.append(html('span', 'tag dashed', 'Newer revision saved'));
      profiles.append(row);
    }
    drawLibrary();
  }
  function drawLibrary() {
    if (!catalog) return;
    const names = library === 'pinned' ? catalog.pinned : catalog.mods.filter(m => m.archived === (library === 'archive'));
    const search = $('admin-mod-filter').value.trim().toLowerCase();
    const filtered = names.filter(m => [m.name, m.filename, m.file, m.id, m.version].filter(Boolean).some(x => x.toLowerCase().includes(search)));
    $('mod-count').textContent = search ? `${filtered.length} / ${names.length}` : String(names.length);
    const files = $('admin-mod-list');
    files.replaceChildren();
    if (!filtered.length) {
      const txt = names.length ? 'No mods match your search.' : library === 'uploads' ? 'No uploaded JARs. Choose Upload JAR to add a Fabric mod.' : library === 'archive' ? 'No archived JARs.' : 'No locked mods recorded for this version.';
      files.append(empty(txt)); return;
    }
    const headings = html('div', 'mod-grid table-head');
    for (const title of ['Mod', library === 'pinned' ? 'Version' : 'Size', library === 'pinned' ? 'Source' : 'Action']) headings.append(html('span', '', title));
    files.append(headings);
    for (const m of filtered) {
      const row = html('div', 'mod-grid');
      const who = html('div', 'mod-title'), mark = html('span', 'asset-icon');
      mark.append(icon(library === 'pinned' ? 'lock-keyhole' : 'package'));
      who.append(mark, pair(m.name || m.id, library === 'pinned' ? m.file : `${m.id} · ${m.version}`));
      if (m.minecraft) who.title = 'Minecraft requirement: ' + m.minecraft;
      row.append(who, html('span', 'mod-value', library === 'pinned' ? m.version : size(m.bytes)));
      if (library === 'pinned') row.append(html('span', 'tag', 'Pinned'));
      else {
        const action = button(m.archived ? 'Restore' : 'Archive', async () => {
          if (!m.archived && !(await confirmAction('Archive this JAR?', 'Archive hides the upload without deleting it. You can restore it from Archived.', 'Archive JAR'))) return;
          await runAction('mods-feedback', () => api('/mods/' + m.hash, 'PUT', { archived: !m.archived }), m.archived ? 'JAR restored to the library.' : 'JAR archived.');
        });
        action.setAttribute('aria-label', action.textContent + ' ' + m.name);
        row.append(action);
      }
      files.append(row);
    }
  }
  function showProfile(p) {
    if (!catalog) return;
    editingProfile = p || null;
    $('profile-dialog-title').textContent = p ? 'Edit mod profile' : 'New mod profile';
    $('profile-name').value = p?.name || '';
    const options = $('profile-options');
    options.replaceChildren();
    const active = catalog.mods.filter(x => !x.archived);
    if (!active.length) options.append(empty('No uploads yet. This profile can still use the locked baseline.'));
    for (const m of active) {
      const l = html('label', 'profile-check'), check = html('input');
      check.type = 'checkbox'; check.value = m.hash; check.checked = !!p?.mods.includes(m.hash);
      l.append(check, pair(m.name, m.filename + ' · ' + m.version)); options.append(l);
    }
    const remove = $('profile-delete');
    remove.hidden = !p;
    remove.disabled = p?.id === catalog.selected?.id;
    message('profile-feedback', '');
    $('profile-dialog').showModal();
    $('profile-name').focus();
  }
  $('profile-create').onclick = () => showProfile();
  $('profile-form').onsubmit = async e => {
    e.preventDefault();
    const p = editingProfile, save = $('profile-save');
    const mods = [...$('profile-options').querySelectorAll('input:checked')].map(x => x.value);
    const payload = { name: $('profile-name').value, mods, revision: p?.revision };
    save.disabled = true;
    try {
      await api(p ? '/profiles/' + p.id : '/profiles', p ? 'PUT' : 'POST', payload);
      await refresh();
      $('profile-dialog').close();
      message('mods-feedback', 'Profile saved as a draft.');
      $('profile-create').focus();
    } catch (e) { if (authed) message('profile-feedback', e.message, true); }
    finally { save.disabled = false; }
  };
  $('profile-delete').onclick = async () => {
    const p = editingProfile;
    if (!p || !(await confirmAction('Remove saved profile?', 'This removes the saved set. Uploaded JARs and any approved bundle are kept.', 'Remove profile'))) return;
    try {
      await api('/profiles/' + p.id, 'DELETE', { revision: p.revision });
      await refresh(); $('profile-dialog').close(); $('profile-create').focus();
      message('mods-feedback', 'Saved profile removed.');
    } catch (e) { if (authed) message('profile-feedback', e.message, true); }
  };
  $('admin-baseline').onclick = () => runAction('mods-feedback', () => api('/selection', 'PUT', { id: catalog?.legacyProfile?.id || null }), catalog?.legacyProfile ? 'Existing setup selected as the reference. Your game is unchanged.' : 'Locked baseline selected as the draft.');
  for (const b of document.querySelectorAll('[data-library]')) b.onclick = () => {
    library = b.dataset.library;
    document.querySelectorAll('[data-library]').forEach(other => other.setAttribute('aria-pressed', String(other === b)));
    drawLibrary();
  };
  $('admin-mod-filter').oninput = drawLibrary;
  const upload = $('admin-upload'), uploadButton = $('admin-upload-open');
  uploadButton.onclick = () => upload.click();
  upload.onchange = async () => {
    const chosen = upload.files[0]; upload.value = '';
    if (!chosen) return;
    if (chosen.size > 24 * 1024 * 1024) return message('mods-feedback', 'JARs must be 24 MiB or smaller.', true);
    if (!/^[A-Za-z0-9][A-Za-z0-9._+-]{0,119}\.jar$/i.test(chosen.name)) return message('mods-feedback', 'Use a plain .jar filename without spaces.', true);
    uploadButton.disabled = true;
    try {
      const done = await runAction('mods-feedback', () => api('/mods', 'POST', chosen, chosen.name), 'JAR uploaded. It is not running.');
      if (done) document.querySelector('[data-library="uploads"]').click();
    } finally { uploadButton.disabled = false; }
  };

  function renderConfigs() {
    if (!catalog) return;
    const box = $('admin-config-list');
    const filter = $('admin-config-filter').value.toLowerCase().trim();
    box.replaceChildren();
    const matches = catalog.configs.filter(f => f.name.toLowerCase().includes(filter));
    if (!matches.length) return box.append(empty('No config files match your search.'));
    for (const f of matches) {
      const parts = f.name.split('/'), name = parts.pop();
      const b = button('', () => openConfig(f.name), 'file-row');
      const state = f.unavailable ? 'Unavailable' : f.conflict ? 'Baseline changed' : f.approved ? 'In approved bundle' : f.draft ? 'Draft' : f.exists ? '' : 'No baseline copy';
      b.append(icon('file-code-2'), pair(name, [parts.join('/') || 'Game options', state].filter(Boolean).join(' · ')));
      if (config?.name === f.name) b.setAttribute('aria-current', 'true');
      b.disabled = !!f.unavailable;
      box.append(b);
    }
  }
  const configURL = name => '/config/' + encodeURIComponent(name);
  const dirty = () => config && input.value !== config.text.replace(/\r\n?/g, '\n');
  function editor(next) {
    config = next;
    $('admin-config-form').hidden = !next;
    $('config-empty').hidden = !!next;
    $('editor-file').textContent = next ? next.name.split('/').pop() : 'No file selected';
    $('editor-path').textContent = next ? next.name : 'Choose a file to open the editor.';
    $('editor-state').hidden = !next;
    $('editor-state').textContent = next ? next.conflict ? 'Baseline changed' : next.approved ? 'In approved bundle' : next.draft ? 'Saved draft' : 'Baseline' : '';
    $('editor-state').classList.toggle('dashed', !!next?.conflict);
    input.value = next?.text ?? '';
    $('config-save').disabled = true;
    $('config-discard').hidden = !next?.draft;
    $('config-restore').hidden = !next?.canRestore;
    $('config-restore').disabled = !!next?.conflict;
    $('admin-protected').hidden = !next?.protectedKeys?.length;
    $('admin-protected-keys').textContent = next?.protectedKeys?.join(', ') || '';
    renderConfigs();
  }
  const fileToggle = $('config-file-toggle');
  function showFileChoices(yes) {
    fileToggle.setAttribute('aria-expanded', String(yes));
    fileToggle.textContent = yes ? 'Hide files' : 'Show files';
    $('config-file-choices').classList.toggle('mobile-collapsed', !yes);
  }
  fileToggle.onclick = () => showFileChoices(fileToggle.getAttribute('aria-expanded') !== 'true');
  async function openConfig(name, allowDiscard = false) {
    if (!allowDiscard && dirty() && !(await confirmAction('Discard unsaved text?', 'Your unsaved editor changes will be lost. Saved drafts are kept.', 'Discard text'))) return;
    const serial = ++configSerial;
    message('config-feedback', '');
    try {
      const next = await api(configURL(name));
      if (configSerial !== serial || !authed) return;
      editor(next);
      showFileChoices(false);
      if (matchMedia('(max-width:720px)').matches) input.focus({ preventScroll: true });
    } catch (e) { if (configSerial === serial && authed) message('config-feedback', e.message, true); }
  }
  $('admin-config-filter').oninput = renderConfigs;
  $('admin-config-refresh').onclick = async () => {
    if (dirty() && !(await confirmAction('Discard unsaved text?', 'Refresh reloads the saved file and clears your unsaved edits.', 'Refresh files'))) return;
    try { await refresh(); if (config) await openConfig(config.name, true); }
    catch (e) { if (authed) message('config-feedback', e.message, true); }
  };
  input.oninput = () => { $('config-save').disabled = !dirty() || !!config?.conflict; };
  $('admin-config-form').onsubmit = async e => {
    e.preventDefault();
    if (!config || !dirty() || config.conflict) return;
    const nextText = config.text.includes('\r\n') && !/(^|[^\r])\n/.test(config.text) ? input.value.replace(/\n/g, '\r\n') : input.value;
    const current = config, btn = $('config-save');
    btn.disabled = true;
    try {
      const next = await api(configURL(current.name), 'PUT', { revision: current.revision, baseRevision: current.baseRevision, text: nextText });
      if (config === current) editor(next);
      await refresh();
      message('config-feedback', 'Draft saved. The game config is unchanged.');
    } catch (e) { if (authed) { message('config-feedback', e.message, true); btn.disabled = !dirty(); } }
  };
  async function configOperation(action) {
    const current = config;
    if (!current) return;
    const restore = action === 'restore';
    if (!(await confirmAction(restore ? 'Restore previous revision?' : 'Discard this draft?', restore ? 'The previous revision becomes your new draft. The approved bundle is unchanged.' : 'This opens the enrolled baseline again. The approved bundle is unchanged.', restore ? 'Restore draft' : 'Discard draft'))) return;
    try {
      const next = await api(configURL(current.name) + '/' + action, 'POST', { revision: current.revision, baseRevision: current.baseRevision });
      if (config === current) editor(next);
      await refresh();
      message('config-feedback', restore ? 'Previous revision restored as a draft.' : 'Draft discarded.');
    } catch (e) { if (authed) message('config-feedback', e.message, true); }
  }
  $('config-restore').onclick = () => configOperation('restore');
  $('config-discard').onclick = () => configOperation('discard');

  $('admin-review').onclick = async () => {
    const button = $('admin-review');
    button.disabled = true;
    try {
      approval = await api('/bundle-preview');
      if (!authed) return;
      const target = $('approval-preview'), { manifest, fingerprint } = approval;
      const list = html('div', 'approval-list');
      for (const row of manifest.archives) list.append(html('div', 'approval-item', 'JAR: ' + row.filename + ' · ' + row.hash.slice(0, 12)));
      for (const row of manifest.configs) list.append(html('div', 'approval-item', 'Config: ' + row.name + ' · ' + row.hash.slice(0, 12)));
      if (!list.children.length) list.append(html('div', 'approval-item', 'No uploaded JARs or config drafts.'));
      target.replaceChildren(html('div', 'entity-name', `${manifest.profile?.name || 'Locked baseline'} · Minecraft ${manifest.gameVersion}`), html('div', 'entity-sub', `${manifest.locked.length} locked Fabric mods · ${labelMods(manifest.archives.length)} · ${manifest.configs.length} config drafts`), html('div', 'approval-signature', fingerprint), list);
      $('approval-password').value = '';
      message('approval-feedback', '');
      $('approval-dialog').showModal();
      $('approval-password').focus();
    } catch (e) { if (authed) message('mods-feedback', e.message, true); }
    finally { button.disabled = false; }
  };
  $('approval-form').onsubmit = async e => {
    e.preventDefault();
    const password = $('approval-password'), submit = $('approval-submit');
    const candidate = { fingerprint: approval?.fingerprint, password: password.value };
    password.value = ''; submit.disabled = true;
    try {
      const approved = await api('/approve', 'POST', candidate);
      await refresh(); $('approval-dialog').close();
      message('mods-feedback', 'Bundle approved for the isolated runner. Current session unchanged. ID: ' + approved.id);
      $('admin-review').focus();
    } catch (e) { if (authed) { message('approval-feedback', e.message, true); password.focus(); } }
    finally { submit.disabled = false; }
  };
  $('approval-dialog').addEventListener('close', () => { $('approval-password').value = ''; approval = null; $('approval-preview').replaceChildren(); });
  document.querySelectorAll('[data-close]').forEach(b => b.onclick = () => $(b.dataset.close).close());
  const scriptSelector = $('script-draft-profile'), sourceBox = $('script-draft-source'), scriptName = $('script-draft-name');
  let script = null, creatingScript = false, scriptTicket = 0;
  const scriptScope = () => '/scripts/' + scriptSelector.value;
  const scriptRoute = name => scriptScope() + '/' + encodeURIComponent(name);
  const scriptDirty = () => !$('script-draft-form').hidden && (sourceBox.value !== (script?.text || '').replace(/\r\n?/g, '\n') || (!script && !!scriptName.value));
  async function discardScriptText() {
    return !scriptDirty() || confirmAction('Discard unsaved script text?', 'The saved versions stay as they are.', 'Discard text');
  }
  function scriptEdit(next, create = false) {
    script = next; creatingScript = create;
    const open = !!next || create;
    $('script-draft-title').textContent = next?.name || (create ? 'New MineScript draft' : 'No script selected');
    $('script-draft-form').hidden = !open; $('script-draft-empty').hidden = open;
    scriptName.value = next?.name || ''; scriptName.readOnly = !!next;
    sourceBox.value = next?.text || '';
    $('script-draft-upload').hidden = !create;
    $('script-draft-remove').hidden = !next;
    const revisions = $('script-draft-revision');
    const history = next?.history || [];
    revisions.replaceChildren(...history.map(row => new Option(new Date(row.savedAt).toLocaleString(), row.revision)));
    revisions.hidden = $('script-draft-revision-label').hidden = $('script-draft-restore').hidden = history.length === 0;
    $('script-draft-save').disabled = !create;
  }
  function scriptProfiles() {
    if (!drafts || !catalog) return;
    const current = scriptSelector.value;
    scriptSelector.replaceChildren(new Option('Choose a saved draft profile', ''), ...catalog.profiles.map(p => new Option(p.name, p.id)));
    if (catalog.profiles.some(p => p.id === current)) scriptSelector.value = current;
    else if (catalog.selected?.id && catalog.profiles.some(p => p.id === catalog.selected.id)) scriptSelector.value = catalog.selected.id;
    $('script-draft-new').disabled = !scriptSelector.value;
  }
  async function fetchScriptList() {
    const list = $('script-draft-list'), ticket = ++scriptTicket;
    if (!scriptSelector.value) { list.replaceChildren(); return; }
    try {
      const data = await api(scriptScope());
      if (ticket !== scriptTicket || !authed) return;
      list.replaceChildren();
      if (!data.scripts.length) list.append(empty('No saved scripts in this draft profile.'));
      for (const item of data.scripts) {
        const b = button('', async () => {
          if (!(await discardScriptText())) return;
          const read = ++scriptTicket;
          try { const next = await api(scriptRoute(item.name)); if (read === scriptTicket && authed) scriptEdit(next); }
          catch (e) { if (authed) message('script-draft-feedback', e.message, true); }
        }, 'file-row');
        b.append(icon('file-code-2'), pair(item.name, 'Saved draft'));
        list.append(b);
      }
    } catch (e) { if (ticket === scriptTicket && authed) message('script-draft-feedback', e.message, true); }
  }
  scriptSelector.onfocus = () => { scriptSelector.dataset.before = scriptSelector.value; };
  scriptSelector.onchange = async () => {
    if (!(await discardScriptText())) { scriptSelector.value = scriptSelector.dataset.before || ''; return; }
    scriptSelector.dataset.before = scriptSelector.value;
    $('script-draft-new').disabled = !scriptSelector.value;
    scriptEdit(null); message('script-draft-feedback', ''); await fetchScriptList();
  };
  $('script-draft-profiles').onclick = () => setPane('mods');
  $('script-draft-new').onclick = async () => {
    if (!(await discardScriptText())) return;
    scriptEdit(null, true); scriptName.focus();
  };
  sourceBox.oninput = () => { $('script-draft-save').disabled = !creatingScript && !scriptDirty(); };
  const scriptFile = $('script-draft-file');
  $('script-draft-upload').onclick = () => scriptFile.click();
  scriptFile.onchange = async () => {
    const file = scriptFile.files[0]; scriptFile.value = '';
    if (!file) return;
    if (file.size > 24 * 1024) return message('script-draft-feedback', 'Script files must be 24 KiB or smaller.', true);
    if (!/^[a-z][a-z0-9_]{0,39}\.py$/.test(file.name)) return message('script-draft-feedback', 'Use a lowercase .py filename with letters, digits, or underscores.', true);
    const begun = epoch;
    try {
      const text = new TextDecoder('utf-8', { fatal: true }).decode(await file.arrayBuffer());
      if (begun !== epoch || !creatingScript) return;
      scriptName.value = file.name; sourceBox.value = text;
      message('script-draft-feedback', 'Loaded as text. Choose Save draft to keep it in this profile.');
    } catch { if (authed) message('script-draft-feedback', 'The script file must be UTF-8 text.', true); }
  };
  $('script-draft-form').onsubmit = async e => {
    e.preventDefault();
    const begun = epoch, current = script, name = scriptName.value;
    const text = current?.text.includes('\r\n') && !/(^|[^\r])\n/.test(current.text) ? sourceBox.value.replace(/\n/g, '\r\n') : sourceBox.value;
    $('script-draft-save').disabled = true;
    try {
      const saved = await api(current ? scriptRoute(name) : scriptScope(), current ? 'PUT' : 'POST', { name, text, revision: current?.revision });
      if (begun !== epoch || !authed) return;
      scriptEdit(saved); await fetchScriptList();
      message('script-draft-feedback', 'Saved in the profile. No script ran.');
    } catch (e) { if (begun === epoch && authed) { message('script-draft-feedback', e.message, true); $('script-draft-save').disabled = !creatingScript && !scriptDirty(); } }
  };
  async function changeScript(action) {
    const current = script, begun = epoch;
    if (!current) return;
    const restore = action === 'restore';
    if (!(await confirmAction(restore ? 'Restore this saved revision?' : 'Delete this draft?', restore ? 'Its text becomes a new saved revision, without running the script.' : 'This removes the draft and its saved revisions from this profile. Installed scripts are unchanged.', restore ? 'Restore revision' : 'Delete draft'))) return;
    try {
      const result = await api(scriptRoute(current.name) + (restore ? '/restore' : ''), restore ? 'POST' : 'DELETE', { revision: current.revision, restoreRevision: $('script-draft-revision').value });
      if (begun !== epoch || !authed) return;
      scriptEdit(restore ? result : null); await fetchScriptList();
      message('script-draft-feedback', restore ? 'Previous text restored as a new draft revision.' : 'Draft removed. No installed script changed.');
    } catch (e) { if (begun === epoch && authed) message('script-draft-feedback', e.message, true); }
  }
  $('script-draft-restore').onclick = () => changeScript('restore');
  $('script-draft-remove').onclick = () => changeScript('remove');
  function renderOverview() {
    if (!catalog || !drafts) return;
    $('widget-draft').textContent = catalog.selected?.name || catalog.legacyProfile?.name || 'Locked baseline';
    $('widget-draft-detail').textContent = `Minecraft ${catalog.gameVersion} · ${catalog.selected ? 'draft only' : 'existing setup unchanged'}`;
    const uploads = catalog.mods.filter(x => !x.archived).length;
    const configs = catalog.configs.filter(x => x.draft).length;
    $('widget-counts').textContent = `${uploads} ${uploads === 1 ? 'upload' : 'uploads'} · ${configs} ${configs === 1 ? 'config draft' : 'config drafts'}`;
    $('widget-count-detail').textContent = `${catalog.profiles.length} saved ${catalog.profiles.length === 1 ? 'profile' : 'profiles'} · MC ${catalog.gameVersion}`;
    const list = [...catalog.mods.map(m => ({ text: 'Uploaded ' + m.name, date: m.uploadedAt })), ...catalog.profiles.map(p => ({ text: 'Saved profile ' + p.name, date: p.savedAt })), ...catalog.configs.filter(f => f.draft).map(f => ({ text: 'Saved ' + f.name, date: f.savedAt }))]
      .filter(row => Number.isFinite(Date.parse(row.date))).sort((a,b) => Date.parse(b.date) - Date.parse(a.date)).slice(0, 3);
    const out = $('widget-activity'); out.replaceChildren();
    if (!list.length) out.append(html('p', 'sub', 'No recent draft changes recorded.'));
    for (const row of list) {
      const line = html('div', 'activity-line'), time = html('time', '', new Date(row.date).toLocaleString(undefined, { month:'short', day:'numeric', hour:'numeric', minute:'2-digit' }));
      time.dateTime = row.date;
      line.append(html('span', '', row.text), time); out.append(line);
    }
  }
  function maybeLoad() {
    if (!authed || (!['mods', 'config', 'scripts'].includes(activePane) && !(drafts && activePane === 'home'))) return;
    refresh().then(() => { if (activePane === 'scripts') fetchScriptList(); }).catch(e => { if (!authed) return; if (activePane === 'home') { $('widget-draft-detail').textContent = 'Draft workspace unavailable.'; $('widget-count-detail').textContent = 'Draft workspace unavailable.'; } else message({ mods: 'mods-feedback', config: 'config-feedback', scripts: 'script-draft-feedback' }[activePane] || 'mods-feedback', e.message, true); });
  }
  document.addEventListener('mch:pane', e => { activePane = e.detail; maybeLoad(); });
  const versionControls = Array.from(document.querySelectorAll('.draft-version-select'));
  function showVersion() { for (const el of versionControls) el.value = manageVersion || instanceVersion; }
  for (const picker of versionControls) picker.onchange = async () => {
    const value = picker.value;
    if ((dirty() || scriptDirty()) && !(await confirmAction('Discard unsaved text?', 'Changing the draft version closes this unsaved editor.', 'Change draft version'))) { showVersion(); return; }
    manageVersion = value; showVersion(); epoch++; requestSerial++; configSerial++; catalog = null;
    editor(null); showFileChoices(true); scriptTicket++; scriptEdit(null); scriptSelector.replaceChildren(); $('script-draft-list').replaceChildren();
    for (const name of ['mods-feedback', 'config-feedback', 'script-draft-feedback']) message(name, '');
    for (const [id, txt] of [['admin-profiles', 'Loading profiles…'], ['admin-mod-list', 'Loading archives…'], ['admin-config-list', 'Loading configs…']]) $(id).replaceChildren(empty(txt));
    $('launch-profile').textContent = 'Loading profiles…'; $('launch-description').textContent = '';
    $('admin-version').hidden = $('admin-baseline').hidden = $('approved-bundle').hidden = true;
    maybeLoad();
  };
  document.addEventListener('mch:login', () => { manageVersion = instanceVersion; showVersion(); maybeLoad(); });
  document.addEventListener('mch:lock', () => {
    epoch++; requestSerial++; configSerial++; catalog = null; editingProfile = null; approval = null;
    for (const el of document.querySelectorAll('dialog[open]')) el.close();
    editor(null); showFileChoices(true); scriptTicket++; scriptEdit(null); scriptSelector.replaceChildren(); $('script-draft-list').replaceChildren(); $('profile-name').value = ''; $('profile-options').replaceChildren(); $('approval-password').value = '';
    for (const id of ['admin-profiles', 'admin-mod-list', 'admin-config-list', 'approval-preview']) $(id).replaceChildren();
    for (const id of ['mods-feedback', 'config-feedback', 'profile-feedback', 'approval-feedback', 'script-draft-feedback']) message(id, '');
  });
  $('logout-button').onclick = async () => {
    if ((dirty() || scriptDirty()) && !(await confirmAction('Log out without saving?', 'The text you have not saved will be lost.', 'Log out'))) return;
    try { await post('/api/logout'); location.reload(); }
    catch { toast('Could not log out. Try again.', false); }
  };
  window.addEventListener('beforeunload', e => { if (dirty() || scriptDirty()) { e.preventDefault(); e.returnValue = ''; } });
  showVersion(); maybeLoad();
})();
