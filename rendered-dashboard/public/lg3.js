// Floating glass control layer + springs. Looks only: no app requests, no app state.
import { renderLensMap, createSpring, reducedMotion } from './lg3-engine.js';

const root = document.documentElement;
const APP = document.querySelector('.player-rail') ? 'fs' : document.querySelector('[class*="fi-body"]') ? 'pelican' : 'arcane';
const ours = () => { if (APP !== 'arcane') return true; const t = root.dataset.appTheme; return !t || t === 'default' || t.startsWith('custom-liquid'); };
// Only Chromium can bend what is behind an element; others keep the frost and rim.
const BENDS = !!navigator.userAgentData?.brands?.some((b) => b.brand === 'Chromium');

// [selector, thick]
const GLASS = {
  pelican: [['.fi-main-sidebar', true], ['.fi-topbar-start'], ['.fi-topbar-end'], ['.fi-topbar > .fi-icon-btn'], ['.fi-layout-sidebar-toggle-btn'], ['.fi-simple-main', true], ['.fi-dropdown-panel', true], ['.fi-modal-window', true], ['.fi-no-notification', true], ['.fi-global-search-results-ctn', true], ['.lg3-tabbar']],
  arcane: [["[data-slot='sidebar-inner']", true], ['.bottom-floating-nav'], ["main header.lg3-head [data-slot='arcane-button']"], ["main div.sticky[class*='desktop-layout:hidden'][class*='shadow-lg']"], ["[data-slot='dropdown-menu-content']", true], ["[data-slot='popover-content']", true], ["[data-slot='select-content']", true], ["[data-slot='context-menu-content']", true], ["[data-slot='dialog-content']", true], ["[data-slot='alert-dialog-content']", true], ["[data-slot='sheet-content']", true], ["[data-slot='drawer-content']", true]],
  fs: [['.player-brand'], ['.player-rail nav'], ['.client-action-menu', true], ['dialog', true]],
}[APP];
const GLIDE = {
  pelican: [['.fi-sidebar-nav', '.fi-sidebar-item-btn', '.fi-sidebar-item.fi-active > .fi-sidebar-item-btn'], ['.fi-tabs', '.fi-tabs-item', '.fi-tabs-item.fi-active'], ['.lg3-tabbar', 'a, button', '[aria-current]']],
  arcane: [["[data-slot='sidebar-content']", "a[href], [data-slot='sidebar-menu-button']", "[data-active='true'], [aria-current='page']"], ["[data-slot='tabs-list']", "[data-slot='tabs-trigger']", "[data-state='active']"], ["main [role='tablist']:not([data-slot='tabs-list']):not(.contents)", "[role='tab']", "[data-state='active'], [aria-selected='true']"]],
  fs: [['.player-rail nav', 'a', '[aria-current]']],
}[APP];

/* ---------- lensing ---------- */
const SVGNS = 'http://www.w3.org/2000/svg';
let defs, uid = 0;
const lensState = new WeakMap();
function el(name, attrs) { const n = document.createElementNS(SVGNS, name); for (const k in attrs) n.setAttribute(k, attrs[k]); return n; }
function lens(host) {
  if (!BENDS) return;
  const w = host.offsetWidth, h = host.offsetHeight;
  if (w < 24 || h < 24 || w * h > 700000) return;
  const radius = Math.min(parseFloat(getComputedStyle(host).borderTopLeftRadius) || 0, w / 2, h / 2);
  const thick = host.classList.contains('g-thick');
  const key = `${w}x${h}r${radius}`;
  let st = lensState.get(host);
  if (st?.key === key && st.filter.isConnected && host.style.getPropertyValue('--bf')) return;
  if (!defs?.isConnected) {
    const svg = el('svg', { width: 0, height: 0, 'aria-hidden': 'true', id: 'lg3-defs' });
    svg.style.cssText = 'position:absolute;width:0;height:0;overflow:hidden';
    defs = el('defs', {}); svg.append(defs); document.body.append(svg);
  }
  st?.filter.remove();
  const id = `lg3-lens-${++uid}`;
  const bend = Math.min(thick ? 30 : 26, Math.min(w, h) * 0.5);
  const bezel = Math.min(1, (thick ? 30 : 22) / (Math.min(w, h) / 2));
  const map = renderLensMap({ width: w, height: h, radius, bezel, curvature: 3, specular: 0 }, 1).canvas.toDataURL();
  const filter = el('filter', { id, x: 0, y: 0, width: w, height: h, filterUnits: 'userSpaceOnUse', primitiveUnits: 'userSpaceOnUse', 'color-interpolation-filters': 'sRGB' });
  filter.append(
    el('feFlood', { 'flood-color': 'rgb(128,128,128)', result: 'n' }),
    el('feImage', { href: map, x: 0, y: 0, width: w, height: h, preserveAspectRatio: 'none', result: 'm' }),
    el('feComposite', { in: 'm', in2: 'n', operator: 'over', result: 'map' }),
    el('feDisplacementMap', { in: 'SourceGraphic', in2: 'map', scale: bend * 2, xChannelSelector: 'R', yChannelSelector: 'G' }),
  );
  defs.append(filter);
  host.style.setProperty('--bf', `${thick ? 'blur(16px)' : 'blur(3px)'} url(#${id}) saturate(1.9) brightness(1.06)`);
  lensState.set(host, { key, filter });
}
const sizes = new ResizeObserver((entries) => entries.forEach((e) => lens(e.target)));

function layers() {
  for (const [selector, thick] of GLASS) {
    for (const host of document.querySelectorAll(selector)) {
      if (!host.classList.contains('g')) {
        const pos = getComputedStyle(host).position;
        host.classList.add('g');
        if (pos === 'static') host.classList.add('g-rel');
        if (getComputedStyle(host).zIndex === 'auto') host.classList.add('g-z');
        if (thick) host.classList.add('g-thick');
        sizes.observe(host);
      }
      lens(host);
    }
  }
  if (defs) for (const f of [...defs.children]) if (!document.querySelector(`[style*="#${f.id})"]`)) f.remove();
}

/* ---------- phone tab bar (Pelican pages that have a sidebar) ---------- */
function tabbar() {
  if (APP !== 'pelican') return;
  const links = [...document.querySelectorAll('.fi-sidebar-nav .fi-sidebar-item-btn[href]')].slice(0, 4);
  let bar = document.querySelector('.lg3-tabbar');
  const open = document.querySelector('.fi-layout-sidebar-toggle-btn, .fi-topbar-open-sidebar-btn, .fi-topbar-open-collapse-sidebar-btn');
  if (links.length < 2) { bar?.remove(); return; }
  // Filament also puts .fi-active on the whole group, so only look at the item itself
  const here = (a) => !!a.closest('.fi-sidebar-item')?.classList.contains('fi-active');
  const elsewhere = !links.some(here) && !!document.querySelector('.fi-sidebar-item.fi-active');
  const sig = links.map((a) => `${a.href}|${here(a) ? 1 : 0}`).join() + elsewhere;
  if (bar?.dataset.sig === sig) return;
  bar?.remove();
  bar = document.createElement('nav');
  bar.className = 'lg3-tabbar';
  bar.dataset.sig = sig;
  bar.setAttribute('aria-label', 'Sections');
  const item = (tag, label, icon) => {
    const n = document.createElement(tag);
    if (icon) n.append(icon.cloneNode(true));
    const s = document.createElement('span'); s.textContent = label; n.append(s);
    return n;
  };
  for (const a of links) {
    const n = item('a', a.querySelector('.fi-sidebar-item-label')?.textContent.trim() || a.textContent.trim(), a.querySelector('svg'));
    n.href = a.href; n.setAttribute('wire:navigate', '');
    if (here(a)) n.setAttribute('aria-current', 'page');
    bar.append(n);
  }
  if (open) {
    const dots = el('svg', { viewBox: '0 0 24 24', fill: 'currentColor' });
    for (const x of [5, 12, 19]) dots.append(el('circle', { cx: x, cy: 12, r: 2 }));
    const more = item('button', 'More', dots); more.type = 'button';
    if (elsewhere) more.setAttribute('aria-current', 'page');
    more.addEventListener('click', () => open.click());
    bar.append(more);
  }
  document.body.append(bar);
}
// iOS 26: the tab bar gets out of the way while you read down, and comes back on the way up.
let lastY = 0;
addEventListener('scroll', () => {
  const y = scrollY, bar = document.querySelector('.lg3-tabbar');
  if (bar && Math.abs(y - lastY) > 6) { bar.classList.toggle('g-min', y > lastY && y > 40); setTimeout(() => { lens(bar); }, 380); }
  lastY = y;
}, { passive: true });

/* ---------- gliding selection ---------- */
const gliders = new WeakMap();
const last = new Map();
function glider(box, item, active, key) {
  let st = gliders.get(box);
  if (st && st.pill.isConnected) return st;
  const pill = document.createElement('span');
  pill.className = 'lg3-pill';
  pill.setAttribute('aria-hidden', 'true');
  pill.setAttribute('wire:ignore', '');
  box.classList.add('lg3-glide');
  if (getComputedStyle(box).position === 'static') box.style.position = 'relative';
  box.prepend(pill);
  st = { pill, hover: null, s: {}, on: false };
  const cur = { x: 0, y: 0, w: 0, h: 0 }, vel = { x: 0, y: 0 };
  const draw = () => {
    const sx = Math.min(22, Math.abs(vel.x) * 0.035), sy = Math.min(22, Math.abs(vel.y) * 0.035);
    pill.style.width = `${Math.max(0, cur.w + sx - sy * 0.35)}px`;
    pill.style.height = `${Math.max(0, cur.h + sy - sx * 0.2)}px`;
    pill.style.transform = `translate(${cur.x - sx / 2 + sy * 0.17}px, ${cur.y - sy / 2 + sx * 0.1}px)`;
    last.set(key, { ...cur });
  };
  for (const k of ['x', 'y', 'w', 'h']) {
    cur[k] = last.get(key)?.[k] ?? 0;
    st.s[k] = createSpring(cur[k], (value, speed) => { cur[k] = value; if (k in vel) vel[k] = speed; draw(); }, { stiffness: 360, damping: 28 });
  }
  st.move = () => {
    const found = box.querySelector(active);
    const target = st.hover?.isConnected ? st.hover : found && (found.matches(item) ? found : found.querySelector(item) || found.closest(item));
    if (!target || !target.offsetWidth) { pill.style.opacity = '0'; st.on = false; return; }
    const b = box.getBoundingClientRect(), t = target.getBoundingClientRect();
    const next = { x: t.left - b.left - box.clientLeft + box.scrollLeft, y: t.top - b.top - box.clientTop + box.scrollTop, w: t.width, h: t.height };
    const first = !st.on && !last.has(key);
    for (const k in next) st.s[k].set(next[k], { immediate: first });
    pill.style.borderRadius = '999px';
    pill.style.opacity = '1';
    st.on = true;
  };
  box.addEventListener('pointerover', (e) => { if (e.pointerType === 'touch') return; const t = e.target.closest(item); if (t && t !== st.hover) { st.hover = t; st.move(); } });
  box.addEventListener('pointerleave', () => { st.hover = null; st.move(); });
  box.addEventListener('focusin', (e) => { const t = e.target.closest(item); if (t?.matches(':focus-visible')) { st.hover = t; st.move(); } });
  box.addEventListener('focusout', () => { st.hover = null; st.move(); });
  gliders.set(box, st);
  return st;
}
function glide() {
  GLIDE.forEach(([boxSel, item, active], i) => {
    document.querySelectorAll(boxSel).forEach((box, j) => { if (box.querySelector(item) && box.offsetWidth) glider(box, item, active, `${i}:${j}`).move(); });
  });
}

/* ---------- press: the control swells like gel and lights up under the finger ---------- */
const PRESS = '.fi-btn, .fi-icon-btn, [data-slot="button"], [data-slot="arcane-button"], .fieldstation button, .player-rail nav a, .lg3-tabbar > *, .bottom-floating-nav :is(a, button), .fi-toggle, [data-slot="switch"]';
const presses = new WeakMap();
function spring(node, apply) {
  let s = presses.get(node);
  if (!s) { s = createSpring(0, apply, { stiffness: 520, damping: 22 }); presses.set(node, s); }
  return s;
}
function press(e) {
  if (!ours() || e.button > 0) return;
  const target = e.target.closest?.(PRESS);
  const glass = e.target.closest?.('.g:not(.g-thick)');
  if ((!target && !glass) || target?.disabled) return;
  const node = glass && !target?.closest('.lg3-tabbar, .player-rail nav, .bottom-floating-nav') ? glass : target?.closest('.lg3-tabbar, .player-rail nav, .bottom-floating-nav') || target;
  const lit = node.classList.contains('g') ? node : null;
  if (lit) { const r = lit.getBoundingClientRect(); lit.style.setProperty('--px', `${e.clientX - r.left}px`); lit.style.setProperty('--py', `${e.clientY - r.top}px`); }
  const s = spring(node, (p) => {
    const w = node.offsetWidth || 1, h = node.offsetHeight || 1;
    node.style.scale = Math.abs(p) < 0.001 ? '' : `${1 + Math.min(0.07, 9 / w) * p} ${1 + Math.min(0.09, 4 / h) * p}`;
    if (lit) lit.style.setProperty('--glow', String(Math.max(0, p) * 0.24));
  });
  s.set(1);
  const up = () => { s.set(0); for (const t of ['pointerup', 'pointercancel', 'dragend']) removeEventListener(t, up, true); };
  for (const t of ['pointerup', 'pointercancel', 'dragend']) addEventListener(t, up, true);
}

let path = null;
function enter() {
  if (path === location.pathname + location.hash) return;
  path = location.pathname + location.hash;
  if (reducedMotion.matches) return;
  // opacity only: a transform or filter here would cut the glass off from what is behind it
  const target = document.querySelector({ pelican: '.fi-main > .fi-page', arcane: "[data-slot='shell-main'] > *:not(header), main > *:not(header)", fs: '.player-content > :not([hidden])' }[APP]);
  if (!target) { if (APP !== 'pelican') path = null; return; }
  target.animate([{ translate: '0 12px' }, { translate: '0 0' }], { duration: 460, easing: 'cubic-bezier(.22,1.15,.36,1)' });
}

// a one-line tab strip must open with the current tab on screen
const shown = new WeakSet();
// fade whichever edge still has something to swipe to
function edges(box) {
  const over = box.scrollWidth - box.clientWidth;
  box.classList.toggle('lg3-more-l', over > 2 && box.scrollLeft > 4);
  box.classList.toggle('lg3-more-r', over > 2 && box.scrollLeft < over - 4);
}
const watched = new WeakSet();
function strips() {
  for (const box of document.querySelectorAll(".fi-tabs, [role='tablist']:not(.contents), .inline-flex.flex-wrap.bg-muted")) {
    if (!watched.has(box)) { watched.add(box); box.addEventListener('scroll', () => edges(box), { passive: true }); }
    if (!shown.has(box) && box.scrollWidth > box.clientWidth + 2) {
      const on = box.querySelector(".fi-active, [data-state='active'], [aria-selected='true']");
      if (on) { box.scrollLeft = on.offsetLeft - (box.clientWidth - on.offsetWidth) / 2; shown.add(box); }
    }
    edges(box);
  }
}

function extras() {
  if (!document.getElementById('lg3-wall')) {
    const wall = document.createElement('div'); wall.id = 'lg3-wall'; wall.setAttribute('aria-hidden', 'true'); document.body.prepend(wall);
  }
  if (APP === 'arcane') document.querySelectorAll('main header').forEach((h) => { if (h.querySelector('h1')) h.classList.add('lg3-head'); });
  if (APP !== 'pelican' && !document.getElementById('lg3-credit')) {
    const host = document.querySelector(APP === 'fs' ? '.player-content' : 'main');
    if (host) {
      const p = document.createElement('p'); p.id = 'lg3-credit';
      p.innerHTML = 'Based off inspiration from the <a href="https://goattech.us" rel="noopener" target="_blank">goattech.us</a> homepage';
      host.append(p);
    }
  }
}

let queued = false;
function tick() {
  queued = false;
  const on = ours();
  const theme = root.dataset.appTheme || '';
  root.classList.toggle('lg3', on);
  root.classList.toggle('arc', on && APP === 'arcane');
  root.classList.toggle('fs', APP === 'fs');
  root.classList.toggle('mono', on && theme !== 'custom-liquid-color');
  if (!on) { document.querySelectorAll('.lg3-pill, #lg3-wall, #lg3-credit').forEach((n) => n.remove()); document.querySelectorAll('.g').forEach((n) => { n.classList.remove('g', 'g-thick', 'g-rel', 'g-z'); n.style.removeProperty('--bf'); }); return; }
  extras();
  tabbar();
  layers();
  strips();
  glide();
  enter();
}
const queue = () => { if (!queued) { queued = true; requestAnimationFrame(tick); } };
const own = (n) => n.nodeType === 1 && n.closest?.('.lg3-pill, #lg3-wall, #lg3-defs');
new MutationObserver((list) => { if (list.some((m) => !own(m.target))) queue(); })
  .observe(root, { childList: true, subtree: true, attributes: true, attributeFilter: ['class', 'data-state', 'data-active', 'data-app-theme', 'aria-current', 'hidden', 'open'] });
addEventListener('pointerdown', press, true);
addEventListener('resize', queue);
addEventListener('hashchange', queue);
addEventListener('transitionend', (e) => { if (['width', 'transform', 'translate', 'height'].includes(e.propertyName)) queue(); });
tick();

// Fieldstation: the sign-in panel opens under the cards, so bring it on screen
addEventListener('click', (e) => {
  if (APP !== 'fs' || !e.target.closest?.('#fleet-add')) return;
  setTimeout(() => document.querySelector('.fleet-login-card:not([hidden])')?.scrollIntoView({ block: 'center', behavior: reducedMotion.matches ? 'auto' : 'smooth' }), 250);
}, true);
