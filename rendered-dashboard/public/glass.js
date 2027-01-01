'use strict';
// Look only: tags elements for the Liquid Glass library and holds the theme setting. No app behaviour here.
(() => {
  // Appearance: graphite (black and white) unless this browser chose colour.
  const KEY = 'fieldstation.theme';
  let theme = 'graphite';
  try { if (localStorage.getItem(KEY) === 'color') theme = 'color'; } catch { /* Keeps the default. */ }
  document.documentElement.dataset.theme = theme;
  const settings = () => {
    const status = document.getElementById('connection-state');
    if (!status) return;
    const end = document.createElement('div');
    end.className = 'rail-end';
    const open = document.createElement('button');
    open.type = 'button';
    open.id = 'settings-open';
    open.className = 'glass glass-button';
    open.setAttribute('aria-label', 'Settings');
    open.setAttribute('aria-haspopup', 'dialog');
    open.title = 'Settings';
    open.innerHTML = '<svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12.22 2h-.44a2 2 0 0 0-2 2v.18a2 2 0 0 1-1 1.73l-.43.25a2 2 0 0 1-2 0l-.15-.08a2 2 0 0 0-2.73.73l-.22.38a2 2 0 0 0 .73 2.73l.15.1a2 2 0 0 1 1 1.72v.51a2 2 0 0 1-1 1.74l-.15.09a2 2 0 0 0-.73 2.73l.22.38a2 2 0 0 0 2.73.73l.15-.08a2 2 0 0 1 2 0l.43.25a2 2 0 0 1 1 1.73V20a2 2 0 0 0 2 2h.44a2 2 0 0 0 2-2v-.18a2 2 0 0 1 1-1.73l.43-.25a2 2 0 0 1 2 0l.15.08a2 2 0 0 0 2.73-.73l.22-.39a2 2 0 0 0-.73-2.73l-.15-.08a2 2 0 0 1-1-1.74v-.5a2 2 0 0 1 1-1.74l.15-.09a2 2 0 0 0 .73-2.73l-.22-.38a2 2 0 0 0-2.73-.73l-.15.08a2 2 0 0 1-2 0l-.43-.25a2 2 0 0 1-1-1.73V4a2 2 0 0 0-2-2z"/><circle cx="12" cy="12" r="3"/></svg>';
    status.before(end);
    end.append(status, open);
    const dialog = document.createElement('dialog');
    dialog.id = 'settings-dialog';
    dialog.setAttribute('aria-labelledby', 'settings-title');
    dialog.innerHTML = '<div class="settings-head"><h2 id="settings-title">Settings</h2><button type="button" id="settings-close">Done</button></div>' +
      '<fieldset><legend>Appearance</legend><div class="theme-options">' +
      '<label><input type="radio" name="theme" value="graphite"><span>Graphite</span></label>' +
      '<label><input type="radio" name="theme" value="color"><span>Color</span></label></div></fieldset>' +
      '<p class="settings-note">Saved in this browser.</p>';
    document.body.append(dialog);
    dialog.querySelector(`input[value="${theme}"]`).checked = true;
    dialog.addEventListener('change', event => {
      theme = event.target.value === 'color' ? 'color' : 'graphite';
      document.documentElement.dataset.theme = theme;
      try { localStorage.setItem(KEY, theme); } catch { /* Applies to this tab only. */ }
    });
    dialog.querySelector('#settings-close').addEventListener('click', () => dialog.close());
    dialog.addEventListener('click', event => { if (event.target === dialog) dialog.close(); });
    open.addEventListener('click', () => dialog.showModal());
  };
  settings();
  // Apple-style alert sheets in place of the browser's prompt, confirm and alert boxes.
  window.appleDialog = ({ title, message, value, ok = 'OK', cancel = 'Cancel', destructive = false }) => new Promise(resolve => {
    const dialog = document.createElement('dialog');
    dialog.className = 'apple-alert';
    const add = (parent, tag, text) => { const el = document.createElement(tag); if (text) el.textContent = text; parent.append(el); return el; };
    const form = add(dialog, 'form');
    add(form, 'h2', title).id = 'apple-alert-title';
    dialog.setAttribute('aria-labelledby', 'apple-alert-title');
    if (message) add(form, 'p', message);
    let field;
    if (value !== undefined) {
      field = add(form, 'input');
      field.type = 'text'; field.value = value; field.autocomplete = 'off'; field.spellcheck = false;
      field.setAttribute('autocapitalize', 'off'); field.setAttribute('aria-label', title);
    }
    const buttons = add(form, 'div'); buttons.className = 'alert-buttons';
    let accepted = false;
    if (cancel) { const no = add(buttons, 'button', cancel); no.type = 'button'; no.addEventListener('click', () => dialog.close()); }
    const yes = add(buttons, 'button', ok); yes.type = 'submit'; yes.className = destructive ? 'destructive' : 'primary';
    form.addEventListener('submit', event => { event.preventDefault(); accepted = true; dialog.close(); });
    dialog.addEventListener('close', () => {
      dialog.remove();
      resolve(field ? (accepted ? field.value : null) : accepted);
    });
    document.body.append(dialog);
    dialog.showModal();
    (field || (destructive ? buttons.firstChild : yes)).focus();
  });
  const surfaces = [
    ['.player-brand, #connection-state', 'glass'],
    ['.player-rail nav', 'glass glass-tabbar'],
    ['#station-body, .player-panel, .station-lower > .activity, .fleet-card, .fleet-login-card, .station-notice, .station-auth-card, #client-dialog', 'glass'],
  ];
  const tag = () => {
    for (const [selector, classes] of surfaces) {
      for (const el of document.querySelectorAll(selector)) {
        const missing = classes.split(' ').filter(name => !el.classList.contains(name));
        if (missing.length) el.classList.add(...missing);
      }
    }
  };
  let queued = false;
  tag();
  new MutationObserver(() => {
    if (queued) return;
    queued = true;
    requestAnimationFrame(() => { queued = false; tag(); });
  }).observe(document.body, { childList: true, subtree: true });
})();
