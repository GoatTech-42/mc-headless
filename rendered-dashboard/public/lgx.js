// Liquid Glass motion + glass layers, built on the liquidglass.dev engine (MIT). Look only.
import './lg-components.js';
import { createSpring, reducedMotion } from './lg-engine.js';

const root = document.documentElement;
const APP = document.body.classList.contains('fieldstation') || document.querySelector('.player-rail') ? 'fs'
  : document.querySelector('[class*="fi-body"]') ? 'pelican' : 'arcane';
const ours = () => { if (APP !== 'arcane') return true; const t = root.dataset.appTheme; return !t || t === 'default' || t.startsWith('custom-liquid'); };

// backdrop: 'wall' = refract the wallpaper (every engine); 'none' = bend whatever scrolls behind.
const GLASS = {
  pelican: [['.fi-topbar', 24, 'none'], ['.fi-main-sidebar', 26, 'wall'], ['.fi-simple-main', 26, 'wall']],
  arcane: [["[data-slot='sidebar-inner']", 26, 'wall'], ['.bottom-floating-nav', 28, 'none'], ["main [data-slot='card']:has(form)", 22, 'wall']],
  fs: [['.player-brand', 999, 'none'], ['.player-rail nav', 999, 'none'], ['#connection-state', 999, 'none'], ['.player-panel', 26, 'wall'], ['.fleet-card', 26, 'wall'], ['.station-lower > .activity', 26, 'wall'], ['.fs-radar', 28, 'wall']],
}[APP];
// Indicator that glides to what you point at, like the liquidglass.dev navbar.
const GLIDE = {
  pelican: [['.fi-sidebar-nav', '.fi-sidebar-item-btn', '.fi-active > .fi-sidebar-item-btn'], ['.fi-tabs', '.fi-tabs-item', '.fi-tabs-item.fi-active']],
  arcane: [["[data-slot='sidebar-content']", "[data-slot='sidebar-menu-button'], [data-slot='sidebar-menu-sub-button']", "[data-active='true'], [aria-current='page']"], ["[data-slot='tabs-list']", "[data-slot='tabs-trigger']", "[data-state='active']"]],
  fs: [['.player-rail nav', 'a', '[aria-current]']],
}[APP];

let wall;
function backdrop() {
  if (!wall || !wall.isConnected) {
    wall = document.createElement('div');
    wall.id = 'lgx-wall';
    wall.setAttribute('aria-hidden', 'true');
    document.body.prepend(wall);
  }
}

function layers() {
  for (const [selector, radius, mode] of GLASS) {
    for (const host of document.querySelectorAll(selector)) {
      if (host.querySelector(':scope > lg-panel.lgx-glass')) continue;
      host.classList.add('lgx-host');
      if (getComputedStyle(host).position === 'static') host.classList.add('lgx-rel');
      const g = document.createElement('lg-panel');
      g.className = 'lgx-glass';
      g.setAttribute('aria-hidden', 'true');
      g.setAttribute('wire:ignore', '');
      g.setAttribute('radius', String(radius));
      g.setAttribute('backdrop', mode === 'wall' ? '#lgx-wall' : 'none');
      for (const [k, v] of Object.entries({ refraction: 26, bezel: 0.35, blur: mode === 'wall' ? 3 : 14, chroma: 0.06, specular: 0.5 })) g.setAttribute(k, v);
      host.prepend(g);
    }
  }
}

/* gliding indicator */
const gliders = new WeakMap();
const last = new Map(); // where each indicator was before a page swap, so it glides instead of jumping
function glider(box, item, active, key) {
  let st = gliders.get(box);
  if (st && st.pill.isConnected) return st;
  const pill = document.createElement('span');
  pill.className = 'lgx-pill';
  pill.setAttribute('aria-hidden', 'true');
  pill.setAttribute('wire:ignore', '');
  box.classList.add('lgx-glide');
  if (getComputedStyle(box).position === 'static') box.classList.add('lgx-rel');
  box.prepend(pill);
  st = { pill, hover: null, v: {}, s: {}, on: false };
  const cur = { x: 0, y: 0, w: 0, h: 0 };
  const vel = { x: 0, y: 0 };
  const draw = () => {
    const sx = Math.min(14, Math.abs(vel.x) * 0.025), sy = Math.min(14, Math.abs(vel.y) * 0.025);
    pill.style.width = `${Math.max(0, cur.w + sx - sy * 0.3)}px`;
    pill.style.height = `${Math.max(0, cur.h + sy - sx * 0.2)}px`;
    pill.style.transform = `translate(${cur.x - sx / 2}px, ${cur.y - sy / 2}px)`;
    last.set(key, { ...cur });
  };
  for (const k of ['x', 'y', 'w', 'h']) {
    st.s[k] = createSpring(last.get(key)?.[k] ?? 0, (value, speed) => { cur[k] = value; if (k in vel) vel[k] = speed; draw(); }, { stiffness: 380, damping: 30 });
    cur[k] = last.get(key)?.[k] ?? 0;
  }
  st.move = () => {
    const found = box.querySelector(active);
    const target = st.hover?.isConnected ? st.hover : found && (found.matches(item) ? found : found.querySelector(item) || found.closest(item));
    if (!target || !target.offsetWidth) { pill.style.opacity = '0'; st.on = false; return; }
    const b = box.getBoundingClientRect(), t = target.getBoundingClientRect();
    const next = { x: t.left - b.left - box.clientLeft + box.scrollLeft, y: t.top - b.top - box.clientTop + box.scrollTop, w: t.width, h: t.height };
    const first = !st.on && !last.has(key);
    for (const k in next) st.s[k].set(next[k], { immediate: first });
    pill.style.borderRadius = getComputedStyle(target).borderRadius;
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
    document.querySelectorAll(boxSel).forEach((box, j) => { if (box.querySelector(item)) glider(box, item, active, `${i}:${j}`).move(); });
  });
}

/* press squish (liquidglass.dev button spring) */
const PRESS = '.fi-btn, .fi-icon-btn, [data-slot="button"], [data-slot="arcane-button"], .fieldstation button, .fieldstation .player-rail nav a, .fi-toggle, [data-slot="switch"]';
const presses = new WeakMap();
function press(e) {
  if (!ours() || e.button > 0) return;
  const el = e.target.closest?.(PRESS);
  if (!el || el.disabled) return;
  let s = presses.get(el);
  if (!s) {
    s = createSpring(0, (p) => {
      const w = el.offsetWidth || 1, h = el.offsetHeight || 1;
      el.style.scale = p === 0 ? '' : `${1 + Math.min(0.035, 5 / w) * p} ${1 - Math.min(0.09, 3.2 / h) * p}`;
    }, { stiffness: 600, damping: 36 });
    presses.set(el, s);
  }
  s.set(1);
  const up = () => { s.set(0); for (const t of ['pointerup', 'pointercancel', 'dragend']) removeEventListener(t, up, true); };
  for (const t of ['pointerup', 'pointercancel', 'dragend']) addEventListener(t, up, true);
}

/* one entrance per page change */
let path = null;
function enter() {
  if (path === location.pathname + location.hash) return;
  path = location.pathname + location.hash;
  if (reducedMotion.matches) return;
  const target = document.querySelector({ pelican: '.fi-main > .fi-page, .fi-simple-main', arcane: "[data-slot='shell-main'] main > *, main > *", fs: '.player-content > :not([hidden])' }[APP]);
  if (!target) { path = null; return; }
  target.animate([{ opacity: 0, translate: '0 10px' }, { opacity: 1, translate: '0 0' }], { duration: 420, easing: 'cubic-bezier(.22,1,.36,1)', fill: 'backwards' });
}

function credit() {
  if (APP === 'pelican' || document.getElementById('lgx-credit')) return;
  const host = document.querySelector(APP === 'fs' ? '.player-content' : 'main');
  if (!host) return;
  const p = document.createElement('p');
  p.id = 'lgx-credit';
  p.innerHTML = 'Based off inspiration from the <a href="https://goattech.us" rel="noopener" target="_blank">goattech.us</a> homepage';
  host.append(p);
}

let queued = false;
function tick() {
  queued = false;
  const on = ours();
  root.classList.toggle('lgx', on);
  if (!on) { document.querySelectorAll('lg-panel.lgx-glass, .lgx-pill, #lgx-wall, #lgx-credit').forEach((n) => n.remove()); return; }
  backdrop();
  layers();
  glide();
  enter();
  credit();
}
const queue = () => { if (!queued) { queued = true; requestAnimationFrame(tick); } };
const ownNode = (n) => n.nodeType === 1 && n.closest?.('lg-panel.lgx-glass, .lgx-pill, #lgx-wall, svg defs');
new MutationObserver((list) => { if (list.some((m) => !ownNode(m.target))) queue(); })
  .observe(root, { childList: true, subtree: true, attributes: true, attributeFilter: ['class', 'data-state', 'data-active', 'aria-current', 'hidden'] });
new MutationObserver(queue).observe(root, { attributes: true, attributeFilter: ['data-app-theme', 'data-theme', 'class'] });
// the wallpaper copy inside each glass layer is taken once, so rebuild it when the theme changes
let look = '';
new MutationObserver(() => {
  const next = `${root.classList.contains('dark')}|${root.dataset.theme || ''}|${root.dataset.appTheme || ''}`;
  if (next === look) return;
  if (look) document.querySelectorAll('lg-panel.lgx-glass').forEach((n) => n.remove());
  look = next;
  queue();
}).observe(root, { attributes: true, attributeFilter: ['data-app-theme', 'data-theme', 'class'] });
addEventListener('pointerdown', press, true);
addEventListener('resize', queue);
addEventListener('hashchange', queue);
addEventListener('transitionend', (e) => { if (e.propertyName === 'width' || e.propertyName === 'transform') queue(); });
look = `${root.classList.contains('dark')}|${root.dataset.theme || ''}|${root.dataset.appTheme || ''}`;
tick();
