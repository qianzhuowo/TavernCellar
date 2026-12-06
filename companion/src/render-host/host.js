// Preview tavern (docs/ui-preview.md §6): serves a local SillyTavern's own frontend on its own loopback port, with a
// minimal server that shows the workspace card. The port is a different origin from Studio's, so card code, which
// runs with the same rights as in a real tavern, cannot reach the companion's API.
//   - Static files: the tavern's public/ folder, its built /lib.js, and the user's folders (avatars, backgrounds,
//     user files, user extensions), read only.
//   - API: the endpoints the frontend needs to start and show one chat (§6.3). Writes succeed and land in the
//     session folder; everything else answers 501. Both are listed in the session log.
// One session at a time: opening a preview replaces the previous one.
import { createServer } from 'node:http';
import { readFile, readdir, stat } from 'node:fs/promises';
import { extname, join, resolve, sep } from 'node:path';
import { PREVIEW_AVATAR, RenderSession, SUPPORTED_ST } from './session.js';

const COOKIE = 'cellar_preview';

const TYPES = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.json': 'application/json; charset=utf-8', '.map': 'application/json; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8', '.md': 'text/markdown; charset=utf-8', '.yaml': 'text/yaml; charset=utf-8',
  '.woff2': 'font/woff2', '.woff': 'font/woff', '.ttf': 'font/ttf', '.otf': 'font/otf',
  '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp', '.gif': 'image/gif',
  '.svg': 'image/svg+xml', '.ico': 'image/x-icon', '.avif': 'image/avif', '.bmp': 'image/bmp',
  '.mp3': 'audio/mpeg', '.ogg': 'audio/ogg', '.wav': 'audio/wav', '.m4a': 'audio/mp4', '.flac': 'audio/flac',
  '.mp4': 'video/mp4', '.webm': 'video/webm', '.wasm': 'application/wasm',
};
const IMAGE = /\.(png|jpe?g|webp|gif|avif|bmp|svg)$/i;
const BACKGROUND = /\.(png|jpe?g|webp|gif|avif|bmp|svg|mp4|webm)$/i;

/** User-folder URL prefixes the tavern serves (users.js), mapped to folders of the user directory. */
const USER_FOLDERS = [
  ['/characters/', 'characters'],
  ['/User Avatars/', 'User Avatars'],
  ['/backgrounds/', 'backgrounds'],
  ['/assets/', 'assets'],
  ['/user/images/', join('user', 'images')],
  ['/user/files/', join('user', 'files')],
];

/** Presets the settings endpoint returns as file texts plus names (settings.js readPresetsFromDirectory). */
const PRESET_DIRS = {
  koboldai: 'KoboldAI Settings', novelai: 'NovelAI Settings', openai: 'OpenAI Settings', textgen: 'TextGen Settings',
};

export class RenderHost {
  /** @param {{ log?: (msg: string) => void }} [o] */
  constructor({ log = () => {} } = {}) {
    this.logLine = log;
    /** @type {RenderSession|null} */
    this.session = null;
    /** @type {import('node:http').Server|null} */
    this.server = null;
    this.port = 0;
  }

  /**
   * Starts a session for a workspace card and returns the URL that opens it.
   * @param {{ loc: any, card: any, avatar: Buffer|null, greeting: number, userName?: string, dir: string,
   *   renderer: import('./session.js').Renderer, allowExternalMedia: boolean, disabled: string[], studioOrigin: string }} o
   *   loc: a resolved SillyTavern location (taverns/locations.js); dir: parent folder for session folders;
   *   studioOrigin: the only page allowed to tell the preview to show a new version of the card (see BRIDGE)
   */
  async open(o) {
    if (o.loc?.host !== 'st' || !o.loc.installDir || !o.loc.userDir || o.loc.error) throw new Error('高保真预览需要一个可用的本机 SillyTavern 位置');
    const stVersion = JSON.parse(await readFile(join(o.loc.installDir, 'package.json'), 'utf8')).version;
    if (!SUPPORTED_ST.test(stVersion)) throw new Error(`高保真预览只支持 SillyTavern 1.15 与 1.19，这里是 ${stVersion}`);
    const lib = await findLib(o.loc.dataRoot);
    const session = new RenderSession({ ...o, userName: o.userName || 'User', stVersion });
    await session.open();
    session.lib = lib;
    session.studioOrigin = o.studioOrigin;
    await this.closeSession();
    this.session = session;
    await this.listen();
    this.logLine(`render host: session ${session.id} for ${o.loc.label || o.loc.installDir} (SillyTavern ${stVersion})`);
    return { id: session.id, url: `http://127.0.0.1:${this.port}/?${COOKIE}=${session.token}`, origin: `http://127.0.0.1:${this.port}`, stVersion };
  }

  /**
   * Replaces the card of the open session (an edit in Studio). The page then reloads the chat through BRIDGE.
   * @param {string} id @param {any} card @param {number} greeting
   */
  updateSession(id, card, greeting) {
    const s = this.session;
    if (!s || s.id !== id) throw new Error('预览已关闭');
    s.setCard(card, greeting);
  }

  /** @param {string} [id] closes only this session when given */
  async closeSession(id) {
    const s = this.session;
    if (!s || (id && s.id !== id)) return;
    this.session = null;
    await s.close();
  }

  /** @param {string} id */
  readLog(id) {
    const s = this.session;
    if (!s || s.id !== id) return { open: false, entries: [] };
    return { open: true, entries: [...s.log] };
  }

  async close() {
    await this.closeSession();
    if (!this.server) return;
    const server = this.server;
    this.server = null;
    const closed = new Promise((r) => server.close(() => r()));
    server.closeAllConnections();
    await closed;
  }

  async listen() {
    if (this.server) return;
    const server = createServer((req, res) => {
      this.handle(req, res).catch((error) => {
        this.logLine(`render host: ${req.method} ${req.url} failed: ${error.message}`);
        if (!res.headersSent) res.writeHead(500, { 'Content-Type': 'text/plain; charset=utf-8' });
        res.end(error.message);
      });
    });
    await new Promise((ok, fail) => { server.once('error', fail); server.listen(0, '127.0.0.1', () => { server.off('error', fail); ok(); }); });
    this.server = server;
    this.port = /** @type {any} */ (server.address()).port;
  }

  /** @param {import('node:http').IncomingMessage} req @param {import('node:http').ServerResponse} res */
  async handle(req, res) {
    const host = req.headers.host ?? '';
    if (host !== `127.0.0.1:${this.port}` && host !== `localhost:${this.port}`) return plain(res, 403, 'Unexpected Host header');
    const s = this.session;
    if (!s) return plain(res, 410, '预览已关闭');
    const url = new URL(req.url ?? '/', 'http://127.0.0.1');
    const headers = {};
    // The preview opens /?cellar_preview=<token>: the cookie then admits the page's own requests, and the page is sent
    // on to the bare URL. The frontend must run at a URL without a query, as in the tavern: with <base href="/">,
    // jQuery UI tabs take an anchor like #bg_chat_tab for a remote tab when the page URL differs from "/", and load
    // the whole page into the panel again (the preview then flashes and runs everything twice).
    if (url.searchParams.get(COOKIE) === s.token) {
      url.searchParams.delete(COOKIE);
      res.writeHead(303, { 'Set-Cookie': `${COOKIE}=${s.token}; HttpOnly; SameSite=Strict; Path=/`, Location: url.pathname + url.search, 'Cache-Control': 'no-store' });
      return res.end();
    }
    if (cookie(req.headers.cookie, COOKIE) !== s.token) return plain(res, 403, '预览会话无效');
    let path;
    try { path = decodeURIComponent(url.pathname); } catch { return plain(res, 400, 'Bad path'); }
    if (path.includes('\0')) return plain(res, 400, 'Bad path');

    if (req.method === 'POST' || path.startsWith('/api/') || path === '/csrf-token' || path === '/version' || path === '/thumbnail') {
      return this.api(s, req, res, path, url);
    }
    if (req.method !== 'GET' && req.method !== 'HEAD') return plain(res, 405, '');
    if (path === '/lib.js') return sendFile(res, s.lib, headers);
    if (path === '/' || path === '/index.html') {
      const html = await readFile(join(s.loc.installDir, 'public', 'index.html'), 'utf8');
      const boot = `<script>(${BRIDGE.toString()})(${JSON.stringify({ studio: s.studioOrigin, avatar: PREVIEW_AVATAR })});</script>`;
      return send(res, 200, html.replace(/<head[^>]*>/i, (m) => m + boot), TYPES['.html'], headers);
    }
    if (path === '/css/user.css' && s.stVersion.startsWith('1.19.')) {
      // 1.19 serves data/_css/user.css in place of the public one when it exists (middleware/userCss.js).
      const custom = join(s.loc.dataRoot, '_css', 'user.css');
      if (await isFile(custom)) return sendFile(res, custom, headers);
    }
    if (path === `/characters/${PREVIEW_AVATAR}`) return sendAvatar(res, s);
    if (path.startsWith('/user/files/') && s.files.has(path.slice('/user/files/'.length))) {
      return send(res, 200, s.files.get(path.slice('/user/files/'.length)), typeOf(path), headers);
    }
    // Same order as the tavern: public/ first, then the user's folders (and the user's own extensions).
    const pub = resolve(s.loc.installDir, 'public');
    const file = path === '/' ? join(pub, 'index.html') : inside(pub, path);
    if (file && await isFile(file)) return sendFile(res, file, headers);
    for (const [prefix, folder] of USER_FOLDERS) {
      if (!path.startsWith(prefix)) continue;
      const f = inside(join(s.loc.userDir, folder), path.slice(prefix.length));
      if (f && await isFile(f)) return sendFile(res, f, headers);
    }
    if (path.startsWith('/scripts/extensions/third-party/')) {
      const f = inside(join(s.loc.userDir, 'extensions'), path.slice('/scripts/extensions/third-party/'.length));
      if (f && await isFile(f)) return sendFile(res, f, headers);
    }
    return plain(res, 404, '');
  }

  /** The tavern's API as far as the preview needs it (§6.3). */
  async api(s, req, res, path, url) {
    const route = `${req.method} ${path}`;
    const body = req.method === 'POST' ? await readBody(req) : null;
    const json = () => { try { return body?.length ? JSON.parse(body.toString('utf8')) : {}; } catch { return {}; } };
    const ok = (data) => send(res, 200, JSON.stringify(data), TYPES['.json']);
    const written = async (name, data) => { s.note('write', req.method, path); await s.write(name, data); return ok({ result: 'ok' }); };
    const user = s.loc.userDir;
    switch (route) {
      case 'GET /csrf-token': return ok({ token: 'cellar-preview' });
      case 'GET /version': return ok({ agent: `SillyTavern:${s.stVersion}:Cohee#1207`, pkgVersion: s.stVersion, gitRevision: null, gitBranch: null, commitDate: null, isLatest: true });
      case 'POST /api/settings/get': return ok(await settingsResponse(s));
      case 'POST /api/secrets/read': return ok({});
      case 'GET /api/extensions/discover': return ok(await discoverExtensions(s.loc));
      case 'POST /api/avatars/get': return ok((await listFiles(join(user, 'User Avatars'))).filter((f) => IMAGE.test(f)));
      case 'POST /api/groups/all': return ok([]);
      case 'POST /api/characters/all': return ok([s.character]);
      case 'POST /api/characters/get': return json().avatar_url === PREVIEW_AVATAR ? ok(s.character) : plain(res, 404, '');
      case 'POST /api/chats/get': return ok(json().avatar_url === PREVIEW_AVATAR ? s.chat : {});
      case 'POST /api/backgrounds/all': return ok(await backgroundsResponse(s));
      case 'GET /thumbnail': return thumbnail(res, s, url);
      case 'POST /api/settings/save': return written('settings.json', json());
      case 'POST /api/chats/save': {
        const b = json();
        if (b.avatar_url === PREVIEW_AVATAR && Array.isArray(b.chat)) s.chat = b.chat;
        return written('chat.json', b);
      }
      case 'POST /api/files/upload': {
        const b = json();
        const name = String(b.name ?? '');
        if (!/^[\w.\- ]+$/.test(name)) return plain(res, 400, 'Bad file name');
        s.files.set(name, Buffer.from(String(b.data ?? ''), 'base64'));
        s.note('write', req.method, `${path} ${name}`);
        return ok({ path: `/user/files/${name}` });
      }
      default:
        s.note('unimplemented', req.method, path);
        return plain(res, 501, `预览酒馆没有实现 ${route}`);
    }
  }
}

/**
 * Runs first in the preview page (injected into index.html). When Studio says the card changed, it loads the new
 * version from the preview server into the frontend's character list and reopens the chat, so the extensions render
 * it through their usual chat-changed path, without restarting the whole frontend.
 * Messages from any other window or origin are ignored; the outcome is posted back to Studio.
 */
function BRIDGE(o) {
  window.addEventListener('message', async (e) => {
    const d = e.data;
    if (e.origin !== o.studio || e.source !== window.parent || !d || d.cellar !== 'render-host' || d.type !== 'refresh') return;
    const reply = (ok, error) => window.parent.postMessage({ cellar: 'render-host', type: 'refreshed', seq: d.seq, ok, error }, o.studio);
    try {
      const ctx = window.SillyTavern?.getContext?.();
      if (!ctx) throw new Error('酒馆前端还没有启动完');
      const i = ctx.characters.findIndex((c) => c.avatar === o.avatar);
      if (i < 0) throw new Error('预览角色不在角色列表里');
      const r = await fetch('/api/characters/get', { method: 'POST', headers: { ...ctx.getRequestHeaders(), 'Content-Type': 'application/json' }, body: JSON.stringify({ avatar_url: o.avatar }) });
      if (!r.ok) throw new Error(`读取角色失败：${r.status}`);
      const fresh = await r.json();
      const c = ctx.characters[i];
      for (const k of Object.keys(c)) delete c[k];
      Object.assign(c, fresh);
      await ctx.reloadCurrentChat();
      reply(true);
    } catch (error) {
      reply(false, String(error?.message || error));
    }
  });
}

/** The tavern's built frontend library: data/_webpack/<version or hash>/output/lib.js (webpack.config.js). */
async function findLib(dataRoot) {
  const root = join(dataRoot, '_webpack');
  const found = [];
  for (const d of await readdir(root).catch(() => [])) {
    const f = join(root, d, 'output', 'lib.js');
    const st = await stat(f).catch(() => null);
    if (st?.isFile()) found.push({ f, t: st.mtimeMs });
  }
  if (!found.length) throw new Error(`${root} 里没有构建好的 lib.js，请先启动一次 SillyTavern`);
  return found.sort((a, b) => b.t - a.t)[0].f;
}

async function settingsResponse(s) {
  const user = s.loc.userDir;
  const presets = async (dir) => {
    const names = [], texts = [];
    for (const f of (await listFiles(join(user, dir))).filter((x) => extname(x) === '.json').sort((a, b) => a.localeCompare(b))) {
      try { const t = await readFile(join(user, dir, f), 'utf8'); JSON.parse(t); texts.push(t); names.push(f.replace(/\.[^/.]+$/, '')); } catch { /* the tavern skips invalid files too */ }
    }
    return [texts, names];
  };
  const parsed = async (dir) => {
    const out = [];
    for (const f of (await listFiles(join(user, dir))).filter((x) => extname(x) === '.json').sort()) {
      try { out.push(JSON.parse(await readFile(join(user, dir, f), 'utf8'))); } catch { /* skipped, as in the tavern */ }
    }
    return out;
  };
  const [koboldai_settings, koboldai_setting_names] = await presets(PRESET_DIRS.koboldai);
  const [novelai_settings, novelai_setting_names] = await presets(PRESET_DIRS.novelai);
  const [openai_settings, openai_setting_names] = await presets(PRESET_DIRS.openai);
  const [textgenerationwebui_presets, textgenerationwebui_preset_names] = await presets(PRESET_DIRS.textgen);
  const out = {
    settings: await s.settingsText(),
    koboldai_settings, koboldai_setting_names,
    world_names: (await listFiles(join(user, 'worlds'))).filter((f) => extname(f).toLowerCase() === '.json').sort((a, b) => a.localeCompare(b)).map((f) => f.slice(0, -5)),
    novelai_settings, novelai_setting_names, openai_settings, openai_setting_names,
    textgenerationwebui_presets, textgenerationwebui_preset_names,
    themes: await parsed('themes'),
    movingUIPresets: await parsed('movingUI'),
    quickReplyPresets: await parsed('QuickReplies'),
    instruct: await parsed('instruct'),
    context: await parsed('context'),
    sysprompt: await parsed('sysprompt'),
    reasoning: await parsed('reasoning'),
    enable_extensions: true,
    enable_extensions_auto_update: false,
    enable_accounts: false,
  };
  // 1.19 compresses request bodies when the server offers it; the preview server reads plain JSON only.
  if (s.stVersion.startsWith('1.19.')) out.request_compression = { enabled: false };
  return out;
}

/** /api/extensions/discover (extensions.js): system extensions, the user's (local) and the shared (global) ones. */
export async function discoverExtensions(loc) {
  const base = join(loc.installDir, 'public', 'scripts', 'extensions');
  const withManifest = async (dir) => {
    const out = [];
    for (const d of await readdir(dir, { withFileTypes: true }).catch(() => [])) {
      if (d.isDirectory() && await isFile(join(dir, d.name, 'manifest.json'))) out.push(d.name);
    }
    return out;
  };
  const system = (await withManifest(base)).filter((n) => n !== 'third-party').map((name) => ({ type: 'system', name }));
  const local = (await withManifest(join(loc.userDir, 'extensions'))).map((n) => ({ type: 'local', name: `third-party/${n}` }));
  const taken = new Set(local.map((e) => e.name));
  const global = (await withManifest(join(base, 'third-party'))).map((n) => ({ type: 'global', name: `third-party/${n}` })).filter((e) => !taken.has(e.name));
  return [...system, ...local, ...global];
}

/** Extensions switched off in the tavern itself (settings.json extension_settings.disabledExtensions). */
export async function tavernDisabledExtensions(loc) {
  const settings = JSON.parse(await readFile(join(loc.userDir, 'settings.json'), 'utf8'));
  return new Set(settings.extension_settings?.disabledExtensions ?? []);
}

/** /api/backgrounds/all. The only response whose shape differs between the supported versions. */
async function backgroundsResponse(s) {
  const files = (await listFiles(join(s.loc.userDir, 'backgrounds'))).filter((f) => BACKGROUND.test(f)).sort((a, b) => a.localeCompare(b));
  const images = s.stVersion.startsWith('1.19.') ? files.map((filename) => ({ filename, isAnimated: /\.(gif|mp4|webm)$/i.test(filename) })) : files;
  return { images, config: { width: 160, height: 90 } };
}

/** /thumbnail?type=avatar|persona|bg&file=…: the original picture (the tavern does the same with thumbnails off). */
async function thumbnail(res, s, url) {
  const type = url.searchParams.get('type');
  const name = url.searchParams.get('file') ?? '';
  if (type === 'avatar' && name === PREVIEW_AVATAR) return sendAvatar(res, s);
  const folder = { avatar: 'characters', persona: 'User Avatars', bg: 'backgrounds' }[type ?? ''];
  const f = folder && inside(join(s.loc.userDir, folder), name);
  if (f && await isFile(f)) return sendFile(res, f, {});
  return plain(res, 404, '');
}

function sendAvatar(res, s) {
  if (!s.avatar) return plain(res, 404, '');
  return send(res, 200, s.avatar, 'image/png');
}

// ---- small helpers ----

function inside(root, rel) {
  const r = resolve(root);
  const f = resolve(r, `.${sep}${rel}`);
  return f.startsWith(r + sep) ? f : null;
}
async function isFile(f) { return (await stat(f).catch(() => null))?.isFile() ?? false; }
async function listFiles(dir) { return (await readdir(dir, { withFileTypes: true }).catch(() => [])).filter((d) => d.isFile()).map((d) => d.name); }
function typeOf(path) { return TYPES[extname(path).toLowerCase()] ?? 'application/octet-stream'; }
async function sendFile(res, file, headers) { send(res, 200, await readFile(file), typeOf(file), headers); }
function send(res, status, body, type, headers = {}) {
  res.writeHead(status, { 'Content-Type': type, 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', ...headers });
  res.end(body);
}
function plain(res, status, text) { send(res, status, text, 'text/plain; charset=utf-8'); }
function cookie(header, name) {
  for (const part of String(header ?? '').split(';')) {
    const [k, ...v] = part.trim().split('=');
    if (k === name) return v.join('=');
  }
  return null;
}
async function readBody(req) {
  const chunks = [];
  for await (const c of req) chunks.push(c);
  return Buffer.concat(chunks);
}
