// Shows whether each saved Microsoft account can still sign in (checked by the host, see /api/session-health).
(() => {
  const banner = document.getElementById('session-alert');
  const list = document.getElementById('session-alert-list');
  const checks = document.getElementById('session-checks');
  if (!banner || !list || !checks) return;
  let shown = '';
  const line = (tag, text) => Object.assign(document.createElement(tag), { textContent: text });
  function render(report) {
    const rows = report.accounts ?? [];
    const stale = report.updated && Date.now() / 1000 - report.updated > 600;
    const alerts = rows.filter(row => row.alert).map(row => `${row.name}: ${row.alert}`);
    if (stale) alerts.push('Session checks have stopped updating.');
    const facts = rows.map(row => [row.name, row.needsOwner ? 'Sign in again'
      : row.ok === false ? 'Check failing'
      : row.checked ? `Session OK · checked ${new Date(row.checked * 1000).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}` : 'Not checked yet']);
    const next = JSON.stringify([alerts, facts]);
    if (next === shown) return;
    shown = next;
    banner.hidden = !alerts.length;
    list.replaceChildren(...alerts.map(text => line('li', text)));
    checks.replaceChildren(...facts.map(([name, text]) => {
      const row = document.createElement('div');
      row.append(line('dt', name), line('dd', text));
      return row;
    }));
  }
  async function poll() {
    try {
      const response = await fetch('/api/session-health', { credentials: 'same-origin' });
      if (response.ok) render(await response.json());
    } catch { /* the dashboard already reports a lost connection */ }
    setTimeout(poll, 15_000);
  }
  poll();
})();
