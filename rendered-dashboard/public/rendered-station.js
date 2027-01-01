'use strict';

function createRenderedStation({ action }) {
  const node = id => document.getElementById(id);
  const switcher = node('dsmp-afk-toggle');
  const start = node('rendered-start-afk');
  const startStatus = node('rendered-start-status');
  const details = node('dsmp-afk-status');
  const camera = node('rendered-camera');
  const image = node('rendered-camera-image');
  const cameraStatus = node('rendered-camera-status');
  let current, pending = false, cycle, requestedAt = 0;

  function refreshFrame() {
    if (camera.hidden || document.hidden || !current?.cameraReady) return;
    requestedAt = Date.now();
    image.src = `/api/rendered-camera?frame=${requestedAt}&client=${encodeURIComponent(current?.id ?? "")}`;
  }
  function hideCamera() {
    clearInterval(cycle); cycle = undefined;
    image.removeAttribute('src'); image.hidden = true;
    cameraStatus.textContent = 'Waiting for an in-world frame.';
  }
  image.addEventListener('load', () => {
    if (camera.hidden || Date.now() - requestedAt > 11_000) return;
    image.hidden = false;
    cameraStatus.textContent = 'Private · In world · updates every 5 seconds';
  });
  image.addEventListener('error', () => {
    image.hidden = true;
    cameraStatus.textContent = 'Waiting for an in-world frame.';
  });
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) { image.removeAttribute('src'); image.hidden = true; }
    else refreshFrame();
  });
  start.addEventListener('click', async () => {
    if (!current || start.disabled || pending) return;
    pending = true; start.disabled = true;
    startStatus.textContent = 'Starting the rendered client and waiting for the saved aim.';
    try { await action({id:current.id,action:'rendered-start-afk'}); }
    catch { startStatus.textContent = 'Start AFK was not accepted. Check the client status.'; }
    finally { pending = false; }
  });
  switcher.addEventListener('click', async () => {
    if (pending || switcher.disabled || !current) return;
    const stop = current.afk?.active === true;
    pending = true; switcher.disabled = true;
    try { await action({ id: current.id, action: stop ? 'rendered-afk-stop' : 'rendered-afk-start' }); }
    catch { details.textContent = 'The request did not go through. Check the client and try again.'; }
    finally { pending = false; }
  });
  return {
    update(client, { showScripts = false, showCamera = false } = {}) {
      current = client?.engine === 'rendered' ? client : null;
      node('dsmp-afk-panel').hidden = !current || !showScripts;
      node('legacy-script-layout').hidden = Boolean(current);
      node('legacy-script-picker').hidden = Boolean(current);
      node('scripts-intro').textContent = current ? 'Manage the rendered client’s AFK session.' : 'Play a sequence or keep a control held.';
      start.hidden = !current;
      startStatus.hidden = !current || !showCamera;
      if (current) {
        const flow = current.afk?.flow;
        const noScript = current.connection?.scriptAvailable === false;
        const busy = noScript || ['Starting','Stopping'].includes(current.status) || flow === 'waiting-for-world-and-target';
        start.disabled = pending || busy || ['temporary-renderer-active','migration-unverified'].includes(flow) || current.afk?.active === true || current.controlAvailable === false;
        start.textContent = current.afk?.active === true ? 'AFK active' : 'Start AFK';
        const messages = { 'waiting-for-world-and-target':'Waiting for the rendered client and saved aim.',
          'saved-aim-or-world-unconfirmed':'AFK did not start. Check the saved chest aim and selected axe.',
          'stopped-before-arming':'The world disconnected. AFK did not start.', 'start-failed':'The rendered client could not start.',
          'arm-declined':'The current target or client state changed. AFK did not start.',
          'temporary-renderer-active':'The temporary renderer is still active. Use Stop before starting the managed session.',
          'migration-unverified':'The previous session could not be checked. Starting is blocked.' };
        startStatus.textContent = noScript ? 'The AFK script only runs on DonutSMP.' : messages[flow] || '';
        const active = current.afk?.active === true;
        switcher.setAttribute('aria-checked', String(active));
        switcher.disabled = pending || noScript || (!active && (current.status !== 'Running' || current.inWorld !== true || current.afk?.ready !== true));
        details.textContent = active ? 'Attack held · aim unchanged' : current.inWorld ? 'Ready when the axe and aim are in place.' : 'Join a world to start.';
      }
      const show = Boolean(current && showCamera);
      camera.hidden = !show;
      if (!show || current?.inWorld !== true || !current?.cameraReady) hideCamera();
      else if (!cycle) { refreshFrame(); cycle = setInterval(refreshFrame, 5000); }
    },
  };
}
