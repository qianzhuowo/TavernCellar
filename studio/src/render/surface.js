// The preview's chat surface (render-surface.html), loaded in <iframe sandbox="allow-scripts">: an opaque origin with
// its own permissive CSP, so card code in the nested frames can run inline scripts and load CDN resources the way it
// does in a tavern, while nothing in here can reach Studio, its cookie or the companion API.
// Studio formats messages (pipeline.js) and posts the HTML; this page lays it out and runs the frames (frames.js).
// Protocol, all messages { cellar: 'surface', type, ... }:
//   Studio → surface: render { shell, renderer, char, user, floors: [{ floor, name, html, message }] } · probe
//     shell: { links } the tavern's style.css and enabled extensions' stylesheets (served read-only by the companion)
//     or { css } Studio's minimal shell; plus customCss, vars (CSS custom properties on :root) and bodyClass (the
//     tavern's theme settings, theme.js)
//   surface → Studio: ready · states { states } · shell { ok, error }
import { FrameHost } from './frames.js';

const chat = /** @type {HTMLElement} */ (document.getElementById('chat'));
const links = /** @type {HTMLElement} */ (document.getElementById('tavern-links'));
const sheet = /** @type {HTMLStyleElement} */ (document.getElementById('tavern-css'));
const custom = /** @type {HTMLStyleElement} */ (document.getElementById('tavern-custom'));
const toStudio = (type, data = {}) => parent.postMessage({ cellar: 'surface', type, ...data }, '*');
const host = new FrameHost(window, (states) => toStudio('states', { states }));

/** Applies the shell; resolves once the linked stylesheets (and their @imports) loaded, so frames mount at final widths. */
let linked = '';
function applyShell(/** @type {any} */ s) {
  sheet.textContent = s.css ? String(s.css) : '';
  custom.textContent = String(s.customCss || '');
  const root = document.documentElement;
  root.removeAttribute('style');
  for (const [k, v] of Object.entries(s.vars || {})) root.style.setProperty(k, String(v));
  document.body.className = Array.isArray(s.bodyClass) ? s.bodyClass.join(' ') : '';
  const hrefs = (Array.isArray(s.links) ? s.links : []).map((h) => new URL(String(h), location.href).href);
  if (hrefs.join('\n') === linked) return Promise.resolve();
  linked = hrefs.join('\n');
  links.textContent = '';
  const failed = [];
  return Promise.all(hrefs.map((href) => new Promise((resolve) => {
    const l = document.createElement('link');
    l.rel = 'stylesheet';
    l.onload = () => resolve(undefined);
    l.onerror = () => { failed.push(href); resolve(undefined); };
    l.href = href;
    links.appendChild(l);
  }))).then(() => toStudio('shell', failed.length ? { ok: false, error: `样式表加载失败：${failed.join('、')}` } : { ok: true }));
}

let pending = Promise.resolve();
window.addEventListener('message', (e) => {
  const d = e.data;
  if (e.source !== parent || !d || d.cellar !== 'surface') return;
  if (d.type === 'probe') { host.probe(); return; }
  if (d.type !== 'render') return;
  pending = pending.then(() => render(d));
});

async function render(/** @type {any} */ d) {
  host.clear();
  chat.textContent = '';
  await applyShell(d.shell || {});
  for (const f of d.floors || []) {
    const mes = document.createElement('div');
    mes.className = 'mes';
    mes.setAttribute('mesid', String(f.floor));
    mes.innerHTML = '<div class="mes_block"><div class="ch_name"><span class="name_text"></span></div><div class="mes_text"></div></div>';
    /** @type {HTMLElement} */ (mes.querySelector('.name_text')).textContent = String(f.name || '');
    const text = /** @type {HTMLElement} */ (mes.querySelector('.mes_text'));
    text.innerHTML = String(f.html || '');
    chat.appendChild(mes);
    host.mount(text, { renderer: d.renderer, floor: f.floor, char: d.char, user: d.user, message: f.message, viewportHeight: window.innerHeight });
  }
  host.emit();
}
new ResizeObserver(() => host.probe()).observe(document.documentElement);
toStudio('ready');
