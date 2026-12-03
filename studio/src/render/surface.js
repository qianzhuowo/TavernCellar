// The preview's chat surface (render-surface.html), loaded in <iframe sandbox="allow-scripts">: an opaque origin with
// its own permissive CSP, so card code in the nested frames can run inline scripts and load CDN resources the way it
// does in a tavern, while nothing in here can reach Studio, its cookie or the companion API.
// Studio formats messages (pipeline.js) and posts the HTML; this page lays it out and runs the frames (frames.js).
// Protocol, all messages { cellar: 'surface', type, ... }:
//   Studio → surface: render { css, renderer, char, user, floors: [{ floor, name, html, message }] } · probe
//   surface → Studio: ready · states { states }
import { FrameHost } from './frames.js';

const chat = /** @type {HTMLElement} */ (document.getElementById('chat'));
const sheet = /** @type {HTMLStyleElement} */ (document.getElementById('tavern-css'));
const toStudio = (type, data = {}) => parent.postMessage({ cellar: 'surface', type, ...data }, '*');
const host = new FrameHost(window, (states) => toStudio('states', { states }));

window.addEventListener('message', (e) => {
  const d = e.data;
  if (e.source !== parent || !d || d.cellar !== 'surface') return;
  if (d.type === 'probe') { host.probe(); return; }
  if (d.type !== 'render') return;
  host.clear();
  sheet.textContent = String(d.css || '');
  chat.textContent = '';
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
});
new ResizeObserver(() => host.probe()).observe(document.documentElement);
toStudio('ready');
