// Runs first inside every preview iframe (sandbox="allow-scripts", opaque origin). Serialized with Function#toString,
// so it must stay self-contained: no imports, no closures over module scope.
// Protocol (all messages carry { cellar: 'frame', id }):
//   frame → parent: height {height} · log {level, kind, text} · call {api, args}
//   parent → frame: probe (re-measure now)
// The renderer-specific parts (height algorithm, mocked APIs) follow docs/ui-preview.md §4.3–4.5.

/** @param {{ id: string, renderer: 'jsr'|'lwb', char: string, user: string, message: string }} cfg */
export function frameBootstrap(cfg) {
  const post = (type, data) => { try { parent.postMessage({ cellar: 'frame', id: cfg.id, type, ...data }, '*'); } catch { /* parent gone */ } };
  const LIMIT = 2000;
  const text = (v) => {
    try {
      if (v instanceof Error) return String(v.stack || v.message || v);
      if (typeof v === 'string') return v;
      if (v === null || typeof v !== 'object') return String(v);
      return Object.prototype.toString.call(v);
    } catch { return '[unprintable]'; }
  };
  const clip = (s) => (s.length > LIMIT ? s.slice(0, LIMIT) + '…' : s);
  let logs = 0;
  const log = (level, kind, parts) => { if (++logs > 200) return; post('log', { level, kind, text: clip(parts.map(text).join(' ')) }); };

  addEventListener('error', (e) => {
    const t = /** @type {any} */ (e.target);
    if (t && t !== window && (t.src || t.href)) log('error', 'resource', ['加载失败', t.tagName, t.src || t.href]);
    else log('error', 'exception', [e.error || e.message, e.filename ? `(${e.filename}:${e.lineno})` : '']);
  }, true);
  addEventListener('unhandledrejection', (e) => log('error', 'rejection', [e.reason]));
  for (const level of ['error', 'warn']) {
    const orig = console[level].bind(console);
    console[level] = (...args) => { log(level, 'console', args); orig(...args); };
  }

  // Mocked tavern APIs: every call is reported; nothing pretends to succeed.
  const call = (api, args) => post('call', { api, args: clip(args.map(text).join(', ')) });
  class PreviewUnsupported extends Error { constructor(api) { super(`预览不支持 ${api}（只在真实酒馆中可用）`); this.name = 'PreviewUnsupported'; } }
  if (cfg.renderer === 'lwb') {
    const stscript = async (...a) => { call('STscript', a); return ''; };
    const gen = async (...a) => { call('callGenerate', a); return '[预览：未调用模型]'; };
    Object.assign(window, { STscript: stscript, stscript, callGenerate: gen, CallGenerate: gen });
    addEventListener('DOMContentLoaded', () => post('ready', {}));
  } else {
    const ctx = { name1: cfg.user, name2: cfg.char, chat: [{ name: cfg.char, is_user: false, mes: cfg.message }], characterId: 0 };
    /** @type {any} */ (window).SillyTavern = { getContext: () => { call('SillyTavern.getContext', []); return ctx; } };
    const helper = new Proxy({}, {
      get: (_, name) => {
        if (typeof name !== 'string') return undefined;
        return (...a) => {
          call('TavernHelper.' + name, a);
          if (name === 'getChatMessages') return [{ message_id: 0, name: cfg.char, role: 'assistant', message: cfg.message }];
          if (name === 'getCurrentMessageId' || name === 'getLastMessageId') return 0;
          if (/^get/.test(name)) return name.endsWith('s') ? {} : undefined;
          throw new PreviewUnsupported('TavernHelper.' + name);
        };
      },
    });
    /** @type {any} */ (window).TavernHelper = helper;
    for (const name of ['getVariables', 'getChatMessages', 'getCurrentMessageId', 'getLastMessageId', 'replaceVariables', 'insertOrAssignVariables', 'updateVariablesWith', 'triggerSlash', 'eventOn', 'eventEmit', 'setChatMessages', 'createChatMessages', 'generate']) {
      /** @type {any} */ (window)[name] = helper[name];
    }
  }

  // Height. 酒馆助手: body.scrollHeight. 小白X: the lowest edge among body and its visible direct children, from the
  // top of the page (body's top margin counts, its bottom margin does not).
  const measure = () => {
    const b = document.body;
    if (!b) return 0;
    if (cfg.renderer === 'jsr') return b.scrollHeight;
    const br = b.getBoundingClientRect();
    let top = br.top, bottom = br.bottom;
    for (const el of Array.from(b.children)) {
      const cs = getComputedStyle(el);
      if (cs.display === 'none' || cs.visibility === 'hidden') continue;
      if (!(/** @type {HTMLElement} */ (el)).offsetParent && cs.position !== 'fixed') continue;
      const r = el.getBoundingClientRect();
      top = Math.min(top, r.top);
      bottom = Math.max(bottom, r.bottom);
    }
    return Math.ceil(bottom - Math.min(top, 0)) || b.scrollHeight;
  };
  // 小白X also rewrites viewport units in stylesheet rules once the page settled (inline styles are left alone).
  if (cfg.renderer === 'lwb') {
    setTimeout(() => {
      for (const sheet of Array.from(document.styleSheets)) {
        let rules;
        try { rules = sheet.cssRules; } catch { continue; }
        for (const rule of Array.from(rules || [])) {
          const st = /** @type {CSSStyleRule} */ (rule).style;
          if (!st) continue;
          if (/vh/.test(st.height)) st.setProperty('height', 'auto', st.getPropertyPriority('height'));
          if (/vh/.test(st.minHeight)) st.setProperty('min-height', '0', st.getPropertyPriority('min-height'));
          if (/vh/.test(st.maxHeight)) st.setProperty('max-height', 'none', st.getPropertyPriority('max-height'));
        }
      }
    }, 50);
  }
  let last = -1, queued = false;
  const report = (force) => {
    queued = false;
    const h = measure();
    if (force || Math.abs(h - last) >= 2) { last = h; post('height', { height: h }); }
  };
  const schedule = () => { if (!queued) { queued = true; requestAnimationFrame(() => report(false)); } };
  addEventListener('message', (e) => { if (e.source === parent && e.data && e.data.cellar === 'probe') report(true); });
  const start = () => {
    new ResizeObserver(schedule).observe(document.documentElement);
    if (document.body) new ResizeObserver(schedule).observe(document.body);
    for (const ev of ['load', 'transitionend', 'animationend']) addEventListener(ev, schedule, true);
    if (document.fonts) document.fonts.ready.then(schedule);
    report(true);
  };
  if (document.readyState === 'loading') addEventListener('DOMContentLoaded', start); else start();
}
