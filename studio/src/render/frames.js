// Code blocks → sandboxed iframes, imitating how 酒馆助手 (JSR) or 小白X (LWB) take over a formatted message, plus the
// parent-side bookkeeping (one state per iframe). Detection and shell rules: .agents/skills/card-ui/references/rendering.md
// §5–6; this is our own implementation of the described behaviour, not their code (docs/ui-preview.md §10).
import { frameBootstrap } from './bootstrap.js';

/** @typedef {'jsr'|'lwb'} Renderer */
export const RENDERERS = [
  { value: 'jsr', label: '酒馆助手' },
  { value: 'lwb', label: '小白X' },
];

/** Whether the renderer would take over this `<pre>`'s text. */
export function detects(renderer, code) {
  if (renderer === 'jsr') return code.includes('html>') || code.includes('<head>') || code.includes('<body');
  const t = code.trim();
  if (/<!doctype|<html|<script/i.test(t)) return true;
  if (/^<(div|style|svg|table|button|details|section|main|article|span|p|ul|ol|canvas|form|header|footer|nav|img)\b/i.test(t)) return true;
  return /^https?:\/\/\S+$/i.test(t) || /<!--\s*xb-src:/i.test(t);
}

/** Viewport-unit rewrites each renderer applies before the document runs. */
function rewriteVh(renderer, code, viewportHeight) {
  if (renderer === 'jsr') {
    return code.replace(/min-height\s*:\s*([\d.]+)vh/gi, (_, n) => `min-height: calc(var(--TH-viewport-height) * ${Number(n) / 100})`);
  }
  return code
    .replace(/style\s*=\s*(["'])([^"']*?)\1/gi, (m, q, css) => (/100vh/i.test(css) ? `style=${q}${css.replace(/(?:min-|max-)?height\s*:\s*100vh\s*;?/gi, '')};height:auto;min-height:600px${q}` : m))
    .replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, (block) => block.replace(/((?:min-|max-)?height\s*:\s*)[\d.]+vh/gi, '$1auto'));
}

const SHELL = {
  jsr: 'html,body{margin:0!important;padding:0;overflow:hidden!important;max-width:100%!important;box-sizing:border-box}',
  lwb: 'html,body{height:auto!important;min-height:0!important;max-height:none!important;margin:0;padding:0;overflow:hidden}',
};

/**
 * Build the srcdoc for one code block.
 * @param {{ renderer: Renderer, code: string, id: string, char: string, user: string, message: string, viewportHeight: number }} o
 */
export function buildSrcdoc(o) {
  const boot = `<script>(${frameBootstrap.toString()})(${JSON.stringify({ id: o.id, renderer: o.renderer, char: o.char, user: o.user, message: o.message }).replace(/</g, '\\u003c')});</script>`;
  const head = `<meta charset="utf-8"><style>:root{--TH-viewport-height:${o.viewportHeight}px}${SHELL[o.renderer]}</style>${boot}`;
  const code = rewriteVh(o.renderer, o.code, o.viewportHeight);
  if (/<head[^>]*>/i.test(code)) return code.replace(/<head[^>]*>/i, (m) => m + head);
  if (/<html[^>]*>/i.test(code)) return code.replace(/<html[^>]*>/i, (m) => `${m}<head>${head}</head>`);
  return `<!DOCTYPE html><html><head>${head}</head><body>${code}</body></html>`;
}

/**
 * @typedef {{ level: string, kind: string, text: string }} FrameLog
 * @typedef {{ id: string, floor: number, heights: {t: number, h: number}[], logs: FrameLog[], calls: {api: string, args: string}[], growing: boolean }} FrameState
 */

/** Parent side: routes messages by `event.source`, applies heights per frame in rAF, flags runaway growth.
 *  `win` is the window the frames live in (the preview's chat document), which is where they post to. */
export class FrameHost {
  /** @param {Window} win @param {(states: FrameState[]) => void} onChange */
  constructor(win, onChange) {
    this.win = win;
    this.onChange = onChange;
    /** @type {Map<Window, { el: HTMLIFrameElement, state: FrameState, pending: number|null }>} */
    this.frames = new Map();
    this.raf = 0;
    this.listener = (/** @type {MessageEvent} */ e) => this.receive(e);
    win.addEventListener('message', this.listener);
  }

  /**
   * Replace detected `<pre>` blocks inside `root` (already in `win`'s document) with iframes.
   * @param {HTMLElement} root formatted message container (.mes_text)
   * @param {{ renderer: Renderer, floor: number, char: string, user: string, message: string, viewportHeight: number }} o
   */
  mount(root, o) {
    let n = 0;
    for (const pre of Array.from(root.querySelectorAll('pre'))) {
      const code = pre.textContent || '';
      if (!detects(o.renderer, code)) continue;
      const id = `f${o.floor}-${n++}`;
      const el = root.ownerDocument.createElement('iframe');
      el.setAttribute('sandbox', 'allow-scripts');
      el.className = 'cellar-frame';
      el.style.cssText = 'width:100%;border:0;display:block;height:0';
      el.srcdoc = buildSrcdoc({ ...o, id, code });
      pre.replaceWith(el);
      const state = { id, floor: o.floor, heights: [], logs: [], calls: [], growing: false };
      // contentWindow exists once the element is connected.
      if (el.contentWindow) this.frames.set(el.contentWindow, { el, state, pending: null });
    }
    this.emit();
  }

  receive(e) {
    const entry = e.source && this.frames.get(/** @type {Window} */ (e.source));
    const d = e.data;
    if (!entry || !d || d.cellar !== 'frame' || d.id !== entry.state.id) return;
    const s = entry.state;
    if (d.type === 'height') {
      s.heights.push({ t: this.win.performance.now(), h: d.height });
      if (s.heights.length > 60) s.heights.shift();
      s.growing = isGrowing(s.heights);
      entry.pending = d.height;
      if (!this.raf) this.raf = this.win.requestAnimationFrame(() => this.apply());
    } else if (d.type === 'log') {
      if (s.logs.length < 200) s.logs.push({ level: String(d.level), kind: String(d.kind), text: String(d.text) });
    } else if (d.type === 'call') {
      if (s.calls.length < 200) s.calls.push({ api: String(d.api), args: String(d.args) });
    }
    this.emit();
  }

  apply() {
    this.raf = 0;
    for (const f of this.frames.values()) {
      if (f.pending === null) continue;
      f.el.style.height = f.pending + 'px';
      f.pending = null;
    }
  }

  /** Ask every frame to re-measure (after a width change). */
  probe() { for (const w of this.frames.keys()) w.postMessage({ cellar: 'probe' }, '*'); }

  states() { return [...this.frames.values()].map((f) => f.state); }

  emit() { this.onChange(this.states()); }

  /** Forget all frames (before re-rendering). */
  clear() { this.frames.clear(); if (this.raf) this.win.cancelAnimationFrame(this.raf); this.raf = 0; }

  dispose() { this.clear(); this.win.removeEventListener('message', this.listener); }
}

/** Height kept rising: at least 6 increases in a row, spanning ≥1s and ≥40px. A stable layout settles quickly. */
export function isGrowing(heights) {
  if (heights.length < 7) return false;
  const tail = heights.slice(-7);
  for (let i = 1; i < tail.length; i++) if (tail[i].h <= tail[i - 1].h) return false;
  return tail[tail.length - 1].t - tail[0].t >= 1000 && tail[tail.length - 1].h - tail[0].h >= 40;
}
