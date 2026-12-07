/**
 * HTTP + WebSocket server. /link is the Cellar Link WebSocket; /api/* is the control API (CLI, future editor).
 * Listens on 127.0.0.1 only. See docs/protocol.md.
 */
import { createServer } from 'node:http';
import { randomBytes, timingSafeEqual } from 'node:crypto';
import { existsSync } from 'node:fs';
import { networkInterfaces } from 'node:os';
import { cp, readdir, readFile, realpath, rm, stat } from 'node:fs/promises';
import { basename, dirname, extname, join, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { WebSocketServer } from 'ws';
import {
    CLOSE, DEFAULT_LAN_PORT, ERR, HELLO_TIMEOUT_MS, LINK_PATH, MSG, PROTOCOL_VERSION, ProtocolError, REQUEST_TIMEOUT_MS, TAVERN_HOSTS,
    errorResponse, isAllowedOrigin, isLoopbackHost, okResponse, parseMessage, request,
} from '../../shared/protocol.js';
import { TargetRegistry } from './targets.js';
import { SyncEngine } from './sync.js';
import { watchWorkspace } from './watch.js';
import { detectTaverns } from './detect.js';
import { defaultWorkspaceDir, newLanKey, saveConfig } from './config.js';
import { Workspace } from './workspace/workspace.js';
import { OFFLINE_SYNC_MODES, detectTtDataRoot, offlineSyncMode, resolveLocations } from './taverns/locations.js';
import { OfflineLink } from './taverns/offline.js';
import { placeholderPng } from './taverns/png.js';
import { AssetCache } from './assets.js';
import { previewPrompt } from './preview.js';
import { readRenderShell } from './render-shell.js';
import { RenderHost, discoverExtensions, tavernDisabledExtensions } from './render-host/host.js';
import { RENDERER_EXTENSIONS, SELF_EXTENSION } from './render-host/session.js';

/** 渲染方式 of the interface preview: the tavern's own display, 小白X, 酒馆助手. */
const PREVIEW_RENDERERS = ['none', 'lwb', 'jsr'];
import { serveTavernAssets } from './tavern-assets.js';
import { testRegex } from './regex-test.js';
import { clientStatus, installClient, installSkill, skillStatus } from './mcp/install.js';

export const SERVER_NAME = 'TavernCellar';
export const SERVER_VERSION = '0.3.0';

/**
 * How an AI client starts `cellar mcp` with this very program (docs/mcp.md §3): the running executable and this
 * package's cli.js. In the desktop app that executable is Electron, which runs as plain Node with ELECTRON_RUN_AS_NODE
 * (cli.js loads from app.asar as it is). CELLAR_HOME is passed on when set, so the server finds the same config.
 */
export function mcpLaunch() {
    const env = {};
    if (process.versions.electron) env.ELECTRON_RUN_AS_NODE = '1';
    if (process.env.CELLAR_HOME) env.CELLAR_HOME = process.env.CELLAR_HOME;
    return { command: process.execPath, args: [fileURLToPath(new URL('./cli.js', import.meta.url)), 'mcp'], env };
}
export const STUDIO_PATH = '/studio/';

/** Folder served at /studio/: the built Studio UI when present, otherwise the prototype. */
export function defaultStudioDir() {
    const studio = fileURLToPath(new URL('../../studio/', import.meta.url));
    const built = join(studio, 'dist');
    return existsSync(join(built, 'index.html')) ? built : join(studio, 'prototype');
}

const MIME = {
    '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8',
    '.css': 'text/css; charset=utf-8', '.json': 'application/json; charset=utf-8', '.svg': 'image/svg+xml',
    '.png': 'image/png', '.jpg': 'image/jpeg', '.webp': 'image/webp', '.ico': 'image/x-icon',
    '.woff2': 'font/woff2', '.woff': 'font/woff', '.map': 'application/json; charset=utf-8',
};

/** Static, read-only files for the Studio page. Returns false when the path is not a Studio path. */
const STUDIO_CSP = "default-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; connect-src 'self'; frame-src 'self' http://127.0.0.1:*; frame-ancestors 'none'";
const RENDER_SURFACE = 'render-surface.html';
const SURFACE_CSP = "default-src * data: blob: 'unsafe-inline' 'unsafe-eval'; frame-ancestors 'self'";
async function serveStudio(req, res, pathname, studioDir, extraHeaders = {}) {
    if (pathname === '/' || pathname === '/studio') {
        res.writeHead(302, { Location: STUDIO_PATH });
        res.end();
        return true;
    }
    if (!pathname.startsWith(STUDIO_PATH)) return false;
    if (req.method !== 'GET' && req.method !== 'HEAD') {
        res.writeHead(405, { Allow: 'GET, HEAD' });
        res.end();
        return true;
    }
    let rel;
    try {
        rel = decodeURIComponent(pathname.slice(STUDIO_PATH.length)) || 'index.html';
    } catch {
        rel = '\0';
    }
    const root = resolve(studioDir);
    const file = resolve(root, rel);
    if (rel.includes('\0') || (file !== root && !file.startsWith(root + sep))) {
        res.writeHead(400);
        res.end();
        return true;
    }
    try {
        const body = await readFile(file);
        // The interface preview's chat surface runs in a sandboxed (opaque-origin) frame and hosts card code: it gets
        // tavern-like freedom (inline scripts, CDN resources) and is the only page Studio may frame. Its module script
        // is requested from that opaque origin, so the static bundle allows any origin (it carries no data).
        const surface = rel === RENDER_SURFACE;
        res.writeHead(200, {
            ...extraHeaders,
            'Content-Type': MIME[extname(file).toLowerCase()] ?? 'application/octet-stream',
            'Cache-Control': 'no-cache',
            'X-Content-Type-Options': 'nosniff',
            'Content-Security-Policy': surface ? SURFACE_CSP : STUDIO_CSP,
            ...(rel.startsWith('assets/') ? { 'Access-Control-Allow-Origin': '*' } : {}),
        });
        res.end(req.method === 'HEAD' ? undefined : body);
    } catch {
        res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
        res.end('Not found');
    }
    return true;
}

function tokenMatches(expected, given) {
    if (typeof given !== 'string') return false;
    const a = Buffer.from(expected);
    const b = Buffer.from(given);
    return a.length === b.length && timingSafeEqual(a, b);
}

/** Long form of a path whose leading part exists (Windows 8.3 names such as ADMINI~1), so overlap checks compare like with like. */
async function longPath(path) {
    const rest = [];
    let head = path;
    for (;;) {
        try {
            return join(await realpath(head), ...rest);
        } catch {
            const parent = dirname(head);
            if (parent === head) return path;
            rest.unshift(basename(head));
            head = parent;
        }
    }
}

/** Number of files and total bytes under a folder (used to verify a workspace copy). */
async function folderStats(dir) {
    let files = 0;
    let bytes = 0;
    for (const entry of await readdir(dir, { withFileTypes: true, recursive: true })) {
        if (!entry.isFile()) continue;
        files++;
        bytes += (await stat(join(entry.parentPath ?? entry.path, entry.name))).size;
    }
    return { files, bytes };
}

const SESSION_COOKIE = 'cellar_session';
export const EVENTS_PATH = '/studio/events';
export const AVATAR_PATH = '/api/assets/avatar';
/** GET ?path= : the avatar kept with a card that is in no tavern yet (workspace PENDING_AVATAR). */
export const PENDING_AVATAR_PATH = '/api/assets/pending-avatar';

function readCookie(req, name) {
    for (const part of String(req.headers.cookie ?? '').split(';')) {
        const [k, ...v] = part.trim().split('=');
        if (k === name) return v.join('=');
    }
    return undefined;
}

const UI_DEFAULTS = {
    theme: 'dark', density: 'comfortable', wizardDone: false, messageLang: 'zh', font: 'sans', fontSize: 15, wordCount: true, externalEditor: 'system',
    historyAutoClean: true, historyMaxMB: 50, historyKeepDays: 30,
    aiWrite: true,
};
const UI_RULES = {
    theme: ['dark', 'light'], density: ['comfortable', 'compact'], wizardDone: [true, false], messageLang: ['zh', 'en'],
    font: ['sans', 'serif', 'mono'], fontSize: [13, 14, 15, 16, 17, 18, 20], wordCount: [true, false], externalEditor: ['system', 'vscode'],
    // 版本历史的自动清理 (docs/versioning.md §7.1)
    historyAutoClean: [true, false], historyMaxMB: [20, 50, 100, 200, 500], historyKeepDays: [7, 14, 30, 60, 90],
    // 允许 AI 修改工作区 (docs/mcp.md §6)
    aiWrite: [true, false],
};
/** Workspace writes an AI client (`cellar mcp`, header X-Cellar-Client: mcp) may make while 允许 AI 修改工作区 is on. */
const AI_WRITE_ROUTES = new Set([
    'PUT /api/item/file', 'POST /api/item/file/delete', 'POST /api/item/entries', 'POST /api/create', 'POST /api/item/undo',
    'POST /api/history/commit', 'POST /api/history/restore',
]);
/** What an AI client may call at all: reading, the writes above, regex tests. Syncing, publishing, settings are the user's. */
const AI_READ_ROUTES = new Set(['GET /api/status', 'POST /api/item', 'POST /api/item/files', 'POST /api/item/file', 'POST /api/history', 'POST /api/history/diff', 'POST /api/regex/test']);
/** Automatic history cleanup: first check a minute after start, then twice a day. */
const HISTORY_CLEAN_FIRST_MS = 60 * 1000;
const HISTORY_CLEAN_EVERY_MS = 12 * 60 * 60 * 1000;

/** Heartbeat: a frozen tavern tab keeps its socket open but runs no JavaScript, so only an app-level ping reveals it. */
const HEARTBEAT_INTERVAL_MS = 15000;
const HEARTBEAT_TIMEOUT_MS = 10000;
const UNRESPONSIVE_MESSAGE = '酒馆页面没有响应：可能被浏览器置于后台休眠。切换到酒馆页面后会自动恢复。';

/** One Cellar Link WebSocket connection. Admission is decided by Origin/Host at upgrade time (no pairing token). */
class LinkConnection {
    constructor(socket, { origin, isHostEnabled, onReady, onClose, onEvent, log }) {
        this.socket = socket;
        this.origin = origin;
        this.isHostEnabled = isHostEnabled;
        this.onReady = onReady;
        this.onClose = onClose;
        this.onEvent = onEvent;
        this.log = log;
        this.target = null;
        this.seq = 0;
        /** @type {Map<string, {resolve: Function, reject: Function, timer: NodeJS.Timeout}>} */
        this.pending = new Map();
        this.heartbeat = null;
        this.helloTimer = setTimeout(() => this.close(CLOSE.HELLO_TIMEOUT, 'hello timeout'), HELLO_TIMEOUT_MS);
        socket.on('message', data => this.#onMessage(String(data)));
        socket.on('close', () => this.#onSocketClose());
        socket.on('error', error => this.log(`link socket error: ${error.message}`));
    }

    send(msg) {
        if (this.socket.readyState === this.socket.OPEN) this.socket.send(JSON.stringify(msg));
    }

    close(code, reason) {
        try { this.socket.close(code, reason); } catch { /* already closed */ }
    }

    /** Sends a request to the plugin and resolves with its response payload. Fails at once while the page is unresponsive. */
    request(type, payload = {}, timeoutMs = REQUEST_TIMEOUT_MS) {
        if (!this.target) return Promise.reject(new ProtocolError(ERR.NOT_CONNECTED, 'Link not ready'));
        // A request made after the socket closed (e.g. the handshake follow-up of a tab that just went away) would only time out.
        if (this.socket.readyState !== this.socket.OPEN) return Promise.reject(new ProtocolError(ERR.NOT_CONNECTED, 'Link closed'));
        if (type !== MSG.PING && this.target.responsive === false) return Promise.reject(new ProtocolError(ERR.TIMEOUT, UNRESPONSIVE_MESSAGE));
        const id = `s${++this.seq}`;
        return new Promise((resolve, reject) => {
            const timer = setTimeout(() => {
                this.pending.delete(id);
                reject(new ProtocolError(ERR.TIMEOUT, type === MSG.PING ? `${type} timed out` : `${type} 超时：${UNRESPONSIVE_MESSAGE}`));
            }, timeoutMs);
            this.pending.set(id, { resolve, reject, timer });
            this.send(request(id, type, payload));
        });
    }

    #startHeartbeat() {
        const beat = async () => {
            const ok = await this.request(MSG.PING, {}, HEARTBEAT_TIMEOUT_MS).then(() => true, () => false);
            if (!this.target || ok === this.target.responsive) return;
            this.target.responsive = ok;
            this.log(ok ? `tavern responsive again: ${this.target.label}` : `tavern not responding (tab asleep?): ${this.target.label}`);
        };
        this.heartbeat = setInterval(beat, HEARTBEAT_INTERVAL_MS);
    }

    async #onMessage(text) {
        let msg;
        try {
            msg = parseMessage(text);
        } catch (error) {
            this.log(`bad frame from link: ${error.message}`);
            if (error.code === ERR.PROTOCOL_MISMATCH) this.close(CLOSE.PROTOCOL_MISMATCH, 'protocol mismatch');
            return;
        }

        if (msg.type === MSG.RESPONSE) {
            const waiter = this.pending.get(msg.id);
            if (!waiter) return;
            this.pending.delete(msg.id);
            clearTimeout(waiter.timer);
            if (msg.ok) waiter.resolve(msg.payload ?? {});
            else waiter.reject(new ProtocolError(msg.error?.code ?? ERR.HOST_ERROR, msg.error?.message ?? 'Request failed', msg.error?.details));
            return;
        }

        if (!this.target) {
            if (msg.type !== MSG.HELLO || !msg.id) {
                this.close(CLOSE.UNAUTHORIZED, 'hello required');
                return;
            }
            await this.#onHello(msg);
            return;
        }

        if (msg.id) {
            this.send(errorResponse(msg.id, new ProtocolError(ERR.BAD_REQUEST, `Unsupported request: ${msg.type}`)));
            return;
        }
        try {
            await this.onEvent(this, msg);
        } catch (error) {
            this.log(`event ${msg.type} failed: ${error.message}`);
        }
    }

    async #onHello(msg) {
        clearTimeout(this.helloTimer);
        const p = msg.payload ?? {};
        if (p.protocol !== PROTOCOL_VERSION) {
            this.send(errorResponse(msg.id, new ProtocolError(ERR.PROTOCOL_MISMATCH, `Server speaks protocol ${PROTOCOL_VERSION}, link sent ${p.protocol}`)));
            this.close(CLOSE.PROTOCOL_MISMATCH, 'protocol mismatch');
            return;
        }
        const t = p.target ?? {};
        if (typeof t.id !== 'string' || !/^[A-Za-z0-9_-]{6,64}$/.test(t.id) || !TAVERN_HOSTS.includes(t.host)) {
            this.send(errorResponse(msg.id, new ProtocolError(ERR.BAD_REQUEST, 'Invalid target descriptor')));
            this.close(CLOSE.UNAUTHORIZED, 'bad target');
            return;
        }
        if (!this.isHostEnabled(t.host)) {
            this.send(errorResponse(msg.id, new ProtocolError(ERR.TAVERN_DISABLED, `Connections from ${t.host} are turned off in the companion`)));
            this.close(CLOSE.TAVERN_DISABLED, 'tavern disabled');
            return;
        }
        this.target = { id: t.id, host: t.host, label: String(t.label ?? t.host).slice(0, 120), hostVersion: String(t.hostVersion ?? ''), origin: this.origin, responsive: true };
        this.send(okResponse(msg.id, { server: { name: SERVER_NAME, version: SERVER_VERSION, protocol: PROTOCOL_VERSION } }));
        this.#startHeartbeat();
        try {
            await this.onReady(this, p.capabilities ?? {});
        } catch (error) {
            this.log(`link ready handling failed: ${error.message}`);
        }
    }

    #onSocketClose() {
        clearTimeout(this.helloTimer);
        clearInterval(this.heartbeat);
        for (const { reject, timer } of this.pending.values()) {
            clearTimeout(timer);
            reject(new ProtocolError(ERR.NOT_CONNECTED, 'Link closed'));
        }
        this.pending.clear();
        this.onClose(this);
    }
}

async function readJsonBody(req, limit = 32 * 1024 * 1024) {
    const chunks = [];
    let size = 0;
    for await (const chunk of req) {
        size += chunk.length;
        if (size > limit) throw new ProtocolError(ERR.BAD_REQUEST, 'Request body too large');
        chunks.push(chunk);
    }
    if (!size) return {};
    try {
        return JSON.parse(Buffer.concat(chunks).toString('utf8'));
    } catch {
        throw new ProtocolError(ERR.BAD_REQUEST, 'Body is not valid JSON');
    }
}

const STATUS_BY_CODE = {
    [ERR.BAD_REQUEST]: 400, [ERR.UNAUTHORIZED]: 401, [ERR.TAVERN_DISABLED]: 403, [ERR.NOT_FOUND]: 404, [ERR.CONFLICT]: 409,
    [ERR.NOT_CONNECTED]: 503, [ERR.TIMEOUT]: 504, [ERR.HOST_ERROR]: 502, [ERR.TAVERN_RUNNING]: 423, [ERR.WAITING_FOR_TAVERN]: 423,
    [ERR.NO_CHAT]: 412, [ERR.BUSY]: 409,
};

/** Validates a locations object from the API: { st: [{dir, user?, offlineSync?}], tt: [{install?, data, offlineSync?}] }. */
function normalizeLocations(body) {
    const str = v => (typeof v === 'string' ? v.trim() : '');
    const list = (value, host) => {
        if (value === undefined) return [];
        if (!Array.isArray(value)) throw new ProtocolError(ERR.BAD_REQUEST, `${host} must be an array`);
        return value;
    };
    const mode = e => {
        if (e?.offlineSync === undefined) return {};
        if (!OFFLINE_SYNC_MODES.includes(e.offlineSync)) throw new ProtocolError(ERR.BAD_REQUEST, `offlineSync must be one of ${OFFLINE_SYNC_MODES.join(', ')}`);
        return e.offlineSync === 'write' ? { offlineSync: 'write' } : {}; // 'wait' is the default and not stored
    };
    const st = list(body.st, 'st').map(e => {
        const dir = str(e?.dir);
        if (!dir) throw new ProtocolError(ERR.BAD_REQUEST, 'st[].dir is required');
        const user = str(e?.user);
        return { ...(user ? { dir, user } : { dir }), ...mode(e) };
    });
    const tt = list(body.tt, 'tt').map(e => {
        const data = str(e?.data);
        if (!data) throw new ProtocolError(ERR.BAD_REQUEST, 'tt[].data is required');
        return { install: str(e?.install), data, ...mode(e) };
    });
    return { st, tt };
}

/**
 * @param {{config: {port:number, token:string, allowOrigins:string[], taverns:{st:boolean, tt:boolean}, stPorts?:number[], stDir?:string|null}, workspace: import('./workspace/workspace.js').Workspace, log?: Function, watch?: boolean, persistConfig?: (config: object) => Promise<void>}} options
 */
export async function startServer({ config, workspace, log: baseLog = console.log, watch = true, persistConfig = saveConfig, studioDir = defaultStudioDir() }) {
    /** Studio event stream clients (Server-Sent Events). */
    const eventClients = new Set();
    const emit = (event, data) => {
        const frame = `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
        for (const res of eventClients) res.write(frame);
    };
    // Every log line is shown in Studio and hints that status may have changed (Studio debounces and refetches).
    const log = line => {
        baseLog(line);
        emit('log', { at: new Date().toISOString(), line: String(line) });
        emit('status', { reason: 'log' });
    };
    /** Per-run secret handed to the Studio page as an HttpOnly cookie; users never see a token. */
    const sessionId = randomBytes(24).toString('hex');
    const targets = new TargetRegistry();
    const engine = new SyncEngine({ workspace, targets, log });
    const assets = new AssetCache(targets);
    engine.onHistory = () => emit('status', { reason: 'history' });
    await engine.upgradeLayouts();
    await engine.versions().catch(error => log(`version history unavailable: ${error.message}`));
    await engine.recordRemovals();
    const cleanHistory = () => {
        const ui = { ...UI_DEFAULTS, ...config.ui };
        if (!ui.historyAutoClean) return;
        engine.autoCleanHistory({ maxMB: ui.historyMaxMB, keepDays: ui.historyKeepDays }).catch(error => log(`清理历史失败：${error.message}`));
    };
    let cleanTimer;
    const scheduleClean = delay => {
        cleanTimer = setTimeout(() => { cleanHistory(); scheduleClean(HISTORY_CLEAN_EVERY_MS); }, delay);
        cleanTimer.unref?.();
    };
    scheduleClean(HISTORY_CLEAN_FIRST_MS);
    const wss = new WebSocketServer({ noServer: true, maxPayload: 64 * 1024 * 1024 });
    let port = config.port;
    let stopWatching = () => {};

    const connectedTargets = () => [...wss.clients].map(ws => ws.cellarLink?.target).filter(Boolean);

    /** Rebuilds offline links from config.locations (only taverns that are accepted and have a Cellar Link target id). */
    async function refreshOffline() {
        const locations = await resolveLocations(config.locations);
        const seen = new Set();
        const links = [];
        for (const loc of locations) {
            if (loc.error || !loc.targetId || !config.taverns[loc.host] || seen.has(loc.targetId)) continue;
            seen.add(loc.targetId);
            links.push(new OfflineLink(loc, { backupDir: () => join(workspace.root, '.cellar', 'backups') }));
        }
        targets.setOffline(links);
        return locations;
    }

    async function setLocations(body) {
        config.locations = normalizeLocations(body);
        await persistConfig(config);
        const locations = await refreshOffline();
        log(`locations: ${locations.map(l => `${l.key}=${l.error ? `error(${l.error})` : l.userDir}`).join(', ') || 'none'}`);
        return { locations: config.locations, resolved: locations };
    }

    /** body: { key: 'st:0' | 'tt:0', mode: 'wait' | 'write' } */
    async function setOfflineSync({ key, mode } = {}) {
        const [host, index] = typeof key === 'string' ? key.split(':') : [];
        const entry = TAVERN_HOSTS.includes(host) ? config.locations[host]?.[Number(index)] : undefined;
        if (!entry || !/^\d+$/.test(index ?? '')) throw new ProtocolError(ERR.NOT_FOUND, `No tavern location ${key}`);
        const locations = structuredClone(config.locations);
        locations[host][Number(index)] = { ...entry, offlineSync: mode };
        const result = await setLocations(locations); // validates mode
        await engine.flushPending(); // switching to 'write' while the tavern is closed writes pending auto-sync items now
        log(`offline sync ${key}: ${offlineSyncMode(config.locations[host][Number(index)])}`);
        return result;
    }

    async function setTaverns(body) {
        const next = { ...config.taverns };
        for (const host of TAVERN_HOSTS) {
            if (body[host] === undefined) continue;
            if (typeof body[host] !== 'boolean') throw new ProtocolError(ERR.BAD_REQUEST, `${host} must be true or false`);
            next[host] = body[host];
        }
        config.taverns = next;
        await persistConfig(config);
        await refreshOffline();
        for (const ws of wss.clients) {
            const link = ws.cellarLink;
            if (link?.target && !next[link.target.host]) link.close(CLOSE.TAVERN_DISABLED, 'tavern disabled');
        }
        log(`taverns: st=${next.st ? 'on' : 'off'} tt=${next.tt ? 'on' : 'off'}`);
        return { taverns: next };
    }

    // ---- 局域网连接 (config.lan, off by default) ----
    // A second port on all interfaces that only accepts Cellar Link WebSockets showing the connection key
    // (?key=). Studio and the control API stay on 127.0.0.1; local Links keep the Origin/Host admission.
    if (!config.lan) config.lan = { enabled: false, port: DEFAULT_LAN_PORT, key: newLanKey() };
    const lan = { server: null, error: '' };
    const lanLinks = () => [...wss.clients].filter(ws => ws.cellarLan);
    const closeLanLinks = reason => { for (const ws of lanLinks()) ws.cellarLink?.close(CLOSE.UNAUTHORIZED, reason); };
    const lanAddresses = () => Object.values(networkInterfaces()).flat()
        .filter(a => a && (a.family === 'IPv4' || a.family === 4) && !a.internal).map(a => a.address);

    function lanStatus() {
        const lanPort = lan.server ? lan.server.address().port : config.lan.port;
        const addresses = lanAddresses();
        return {
            enabled: config.lan.enabled,
            listening: Boolean(lan.server),
            port: lanPort,
            error: lan.error,
            key: config.lan.key,
            addresses,
            urls: addresses.map(a => `ws://${a}:${lanPort}${LINK_PATH}?key=${config.lan.key}`),
            connected: lanLinks().filter(ws => ws.cellarLink?.target).length,
        };
    }

    async function startLan() {
        lan.error = '';
        const lanServer = createServer((req, res) => {
            res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
            res.end('TavernCellar: this port only accepts Cellar Link connections from taverns on the local network.\n');
        });
        lanServer.on('upgrade', (req, socket, head) => {
            const url = new URL(req.url, 'http://lan');
            const origin = req.headers.origin;
            if (url.pathname !== LINK_PATH || !origin || !tokenMatches(config.lan.key, url.searchParams.get('key') ?? '')) {
                log(`rejected LAN upgrade from ${req.socket.remoteAddress ?? '-'}: path=${url.pathname} origin=${origin ?? '-'}${url.searchParams.has('key') ? ' (wrong key)' : ' (no key)'}`);
                socket.write('HTTP/1.1 403 Forbidden\r\n\r\n');
                socket.destroy();
                return;
            }
            acceptLink(req, socket, head, origin, req.socket.remoteAddress ?? 'lan');
        });
        try {
            await new Promise((resolve, reject) => {
                lanServer.once('error', reject);
                lanServer.listen(config.lan.port, '0.0.0.0', () => { lanServer.off('error', reject); resolve(); });
            });
        } catch (error) {
            lan.error = error.code === 'EADDRINUSE' ? `端口 ${config.lan.port} 已被占用` : error.message;
            log(`LAN connections unavailable: ${lan.error}`);
            return;
        }
        lanServer.on('error', error => log(`LAN server error: ${error.message}`));
        lan.server = lanServer;
        log(`LAN connections on 0.0.0.0:${lanServer.address().port} (${lanAddresses().join(', ') || 'no network address'})`);
    }

    async function stopLan() {
        lan.error = '';
        const lanServer = lan.server;
        if (!lanServer) return;
        lan.server = null;
        for (const ws of lanLinks()) ws.terminate();
        const closed = new Promise(resolve => lanServer.close(() => resolve()));
        lanServer.closeAllConnections();
        await closed;
        log('LAN connections off');
    }

    /** body: { enabled?: boolean, port?: number, newKey?: true } — takes effect at once. */
    async function setLan(body = {}) {
        const next = { ...config.lan };
        if (body.enabled !== undefined) {
            if (typeof body.enabled !== 'boolean') throw new ProtocolError(ERR.BAD_REQUEST, 'enabled must be true or false');
            next.enabled = body.enabled;
        }
        if (body.port !== undefined) {
            if (!Number.isInteger(body.port) || body.port < 1024 || body.port > 65535) throw new ProtocolError(ERR.BAD_REQUEST, '端口应为 1024–65535 的整数');
            if (body.port === port) throw new ProtocolError(ERR.BAD_REQUEST, `端口 ${port} 是本机连接用的，请换一个`);
            next.port = body.port;
        }
        if (body.newKey === true) next.key = newLanKey();
        const restart = next.enabled !== config.lan.enabled || next.port !== config.lan.port || !lan.server;
        const keyChanged = next.key !== config.lan.key;
        config.lan = next;
        await persistConfig(config);
        if (keyChanged) closeLanLinks('connection key changed');
        if (restart || !next.enabled) await stopLan();
        if (next.enabled && !lan.server) await startLan();
        if (keyChanged) log('LAN connection key changed');
        return lanStatus();
    }

    function settings() {
        return { port, workspace: workspace.root, defaultWorkspace: defaultWorkspaceDir(), ui: { ...UI_DEFAULTS, ...config.ui }, mcp: mcpLaunch() };
    }

    async function setSettings(body) {
        const ui = { ...UI_DEFAULTS, ...config.ui };
        for (const [key, value] of Object.entries(body?.ui ?? {})) {
            if (!UI_RULES[key]?.includes(value)) throw new ProtocolError(ERR.BAD_REQUEST, `ui.${key} must be one of ${(UI_RULES[key] ?? []).join(', ') || '(unknown setting)'}`);
            ui[key] = value;
        }
        config.ui = ui;
        await persistConfig(config);
        return settings();
    }

    /** Switches the workspace in place (creating it when the folder is empty); taverns stay connected. */
    async function switchWorkspace({ dir } = {}) {
        if (typeof dir !== 'string' || !dir.trim()) throw new ProtocolError(ERR.BAD_REQUEST, 'dir is required');
        let next;
        try {
            next = await Workspace.init(resolve(dir.trim()));
        } catch (error) {
            throw new ProtocolError(ERR.BAD_REQUEST, `Cannot use ${dir} as a workspace: ${error.message}`);
        }
        stopWatching();
        engine.stopSnapshots();
        workspace = next;
        engine.ws = next;
        engine.local.clear();
        engine.edits.clear();
        await engine.versions().catch(error => log(`version history unavailable: ${error.message}`));
        await engine.recordRemovals();
        stopWatching = startWatching();
        config.workspace = next.root;
        await persistConfig(config);
        for (const { id } of targets.list()) await engine.pushWatchList(id).catch(() => {});
        log(`workspace switched to ${next.root}`);
        return { workspace: next.root };
    }

    /**
     * Moves the whole workspace folder (files, version history, backups) to `dir`, then switches to it.
     * The target must be missing or empty and may not overlap the current workspace. The old folder is deleted only
     * when asked and only after the copy was verified and the switch succeeded.
     */
    async function moveWorkspace({ dir, removeOld = false } = {}) {
        if (typeof dir !== 'string' || !dir.trim()) throw new ProtocolError(ERR.BAD_REQUEST, 'dir is required');
        const from = workspace.root;
        const to = await longPath(resolve(dir.trim()));
        const inside = (a, b) => a.toLowerCase() === b.toLowerCase() || a.toLowerCase().startsWith(b.toLowerCase() + sep);
        if (inside(to, from) || inside(from, to)) throw new ProtocolError(ERR.BAD_REQUEST, '新位置不能是当前工作区本身、它的子文件夹或上级文件夹');
        const entries = await readdir(to).catch(error => (error.code === 'ENOENT' ? [] : Promise.reject(error)));
        if (entries.length) throw new ProtocolError(ERR.BAD_REQUEST, `目标文件夹不是空的：${to}`);
        await cp(from, to, { recursive: true, errorOnExist: true, force: false, preserveTimestamps: true });
        const [a, b] = await Promise.all([folderStats(from), folderStats(to)]);
        if (a.files !== b.files || a.bytes !== b.bytes) {
            throw new ProtocolError(ERR.HOST_ERROR, `复制结果不一致（原 ${a.files} 个文件 / ${a.bytes} 字节，新 ${b.files} / ${b.bytes}），已保留原工作区`);
        }
        await switchWorkspace({ dir: to });
        let removed = false;
        if (removeOld === true) {
            await rm(from, { recursive: true, force: true }).then(() => { removed = true; }, error => log(`old workspace not removed: ${error.message}`));
        }
        log(`workspace moved ${from} -> ${to}${removed ? ' (old folder removed)' : ''}`);
        return { workspace: to, from, removed, files: b.files };
    }

    /** Control API access: CLI / desktop main process with the internal token (no Origin), or the Studio page (same origin + session cookie). */
    /** AI clients reach only their tools' routes; writes also need 允许 AI 修改工作区. */
    function assertAiMayCall(route) {
        if (AI_WRITE_ROUTES.has(route)) {
            if (!{ ...UI_DEFAULTS, ...config.ui }.aiWrite) throw new ProtocolError(ERR.TAVERN_DISABLED, '用户已在 Cellar Studio 设置「AI 工具」里关闭了「允许 AI 修改工作区」；需要修改时请用户打开它');
        } else if (!AI_READ_ROUTES.has(route)) {
            throw new ProtocolError(ERR.TAVERN_DISABLED, `${route} 只能由用户在 Cellar Studio 里操作`);
        }
    }

    function authorize(req) {
        const origin = req.headers.origin;
        const bearer = /^Bearer (.+)$/.exec(req.headers.authorization ?? '')?.[1];
        if (!origin && bearer !== undefined) {
            if (tokenMatches(config.token, bearer)) return;
            throw new ProtocolError(ERR.UNAUTHORIZED, 'Missing or wrong token');
        }
        if (origin && origin !== `http://127.0.0.1:${port}` && origin !== `http://localhost:${port}`) {
            throw new ProtocolError(ERR.UNAUTHORIZED, 'Browser origins may not use the control API');
        }
        const site = req.headers['sec-fetch-site'];
        if (site && site !== 'same-origin') throw new ProtocolError(ERR.UNAUTHORIZED, 'Cross-site request');
        if (!tokenMatches(sessionId, readCookie(req, SESSION_COOKIE))) throw new ProtocolError(ERR.UNAUTHORIZED, 'Missing or wrong token');
    }

    function openEventStream(req, res) {
        res.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8', 'Cache-Control': 'no-store', Connection: 'keep-alive', 'X-Content-Type-Options': 'nosniff' });
        res.write(`retry: 2000\nevent: hello\ndata: ${JSON.stringify({ version: SERVER_VERSION })}\n\n`);
        eventClients.add(res);
        const ping = setInterval(() => res.write(': ping\n\n'), 25000);
        req.on('close', () => { clearInterval(ping); eventClients.delete(res); });
    }

    /** GET /api/assets/avatar?target=&id= : image bytes for <img src>, cached per tavern + file (see assets.js). */
    const renderHost = new RenderHost({ log });

    /**
     * High-fidelity interface preview (docs/ui-preview.md §6): the first usable local SillyTavern shows this workspace
     * card. @param {{path: string, greeting?: number, userName?: string, renderer?: string, allowExternalMedia?: boolean}} b
     */
    async function openRenderHost(b) {
        const item = engine.requireItem(String(b.path ?? ''));
        if (item.kind !== 'character') throw new ProtocolError(ERR.BAD_REQUEST, '高保真预览只支持角色卡');
        if (!PREVIEW_RENDERERS.includes(b.renderer)) throw new ProtocolError(ERR.BAD_REQUEST, `renderer must be one of ${PREVIEW_RENDERERS.join(', ')}`);
        const loc = await previewTavern();
        return renderHost.open({
            loc,
            card: await previewCard(item),
            avatar: await previewAvatar(item),
            greeting: Number.isInteger(b.greeting) ? b.greeting : 0,
            userName: typeof b.userName === 'string' ? b.userName : '',
            renderer: b.renderer,
            allowExternalMedia: b.allowExternalMedia === true,
            disabled: (await previewExtensions(loc)).filter(e => !e.enabled).map(e => e.name),
            studioOrigin: `http://127.0.0.1:${port}`,
            dir: join(workspace.root, '.cellar', 'render-host'),
        });
    }

    /** Shows the card's current workspace version (an edit in Studio) in the open preview. */
    async function updateRenderHost(b) {
        const item = engine.requireItem(String(b.path ?? ''));
        renderHost.updateSession(String(b.id ?? ''), await previewCard(item), Number.isInteger(b.greeting) ? b.greeting : 0);
        return {};
    }

    async function previewCard(item) {
        return (await engine.withLock(item.path, () => engine.encodeItem(item))).data;
    }

    async function previewTavern() {
        const loc = (await resolveLocations(config.locations ?? [])).find(l => l.host === 'st' && l.installDir && l.userDir && !l.error);
        if (!loc) throw new ProtocolError(ERR.BAD_REQUEST, '高保真预览需要本机 SillyTavern：请先在设置里填写 SillyTavern 的安装位置');
        return loc;
    }

    /**
     * The third-party extensions the preview may load, with the user's choice (config.renderHost.disabled; until the
     * user chooses, the tavern's own enabled state). The two renderers follow the preview's 渲染方式 instead.
     */
    async function previewExtensions(loc) {
        const own = new Set([...Object.values(RENDERER_EXTENSIONS), SELF_EXTENSION]);
        const all = (await discoverExtensions(loc)).filter(e => e.name.startsWith('third-party/') && !own.has(e.name));
        const chosen = Array.isArray(config.renderHost?.disabled) ? new Set(config.renderHost.disabled) : null;
        const inTavern = chosen ? null : await tavernDisabledExtensions(loc);
        return all.map(e => ({ name: e.name, enabled: !(chosen ?? inTavern).has(e.name) }));
    }

    async function renderHostExtensions() {
        const loc = await previewTavern();
        return { tavern: loc.installDir, chosen: Array.isArray(config.renderHost?.disabled), extensions: await previewExtensions(loc) };
    }

    /** @param {{disabled: string[]|null}} b null = follow the tavern again */
    async function setRenderHostExtensions(b) {
        const disabled = b?.disabled;
        if (disabled !== null && !(Array.isArray(disabled) && disabled.every(n => typeof n === 'string'))) throw new ProtocolError(ERR.BAD_REQUEST, 'disabled must be a list of extension names or null');
        config.renderHost = { ...config.renderHost, disabled };
        await persistConfig(config);
        return renderHostExtensions();
    }

    /** The card's picture: its pending avatar, else the one in the first tavern it is bound to, else a placeholder. */
    async function previewAvatar(item) {
        const pending = await engine.ws.readPendingAvatar(item.path);
        if (pending) return pending;
        for (const [targetId, binding] of Object.entries(item.bindings ?? {})) {
            const got = await assets.get(targetId, 'avatar', binding.id).catch(() => null);
            if (got?.body) return got.body;
        }
        return placeholderPng();
    }

    async function sendAvatar(req, res) {
        const query = new URL(req.url, 'http://127.0.0.1').searchParams;
        const { mime, body, etag } = await assets.get(query.get('target') ?? '', 'avatar', query.get('id') ?? '');
        const headers = { 'Cache-Control': 'private, max-age=300', ETag: etag, 'X-Content-Type-Options': 'nosniff' };
        if (req.headers['if-none-match'] === etag) {
            res.writeHead(304, headers);
            res.end();
            return;
        }
        res.writeHead(200, { ...headers, 'Content-Type': mime, 'Content-Length': body.length });
        res.end(body);
    }

    const routes = {
        'GET /api/settings': () => settings(),
        'PUT /api/settings': b => setSettings(b),
        // One-click setup of `cellar mcp` in AI clients (docs/mcp.md §3.1); not open to AI requests (not in AI_READ_ROUTES).
        'GET /api/mcp/clients': async () => ({ clients: await clientStatus(mcpLaunch()), skill: await skillStatus() }),
        'POST /api/mcp/install': async b => (b.skill ? installSkill() : installClient(String(b.client ?? ''), mcpLaunch())),
        'POST /api/workspace': b => switchWorkspace(b),
        'POST /api/workspace/move': b => moveWorkspace(b),
        'GET /api/items': async () => { await refreshOffline(); return { items: (await engine.status()).items }; },
        'GET /api/status': async () => { await refreshOffline(); return { ...await engine.status(), taverns: config.taverns }; },
        'GET /api/detect': async () => {
            await refreshOffline();
            return detectTaverns({ config, connected: connectedTargets(), offline: targets.listOffline() });
        },
        'POST /api/taverns': b => setTaverns(b),
        'GET /api/taverns/locations': async () => ({ locations: config.locations, resolved: await resolveLocations(config.locations), detectedTtDataRoot: await detectTtDataRoot() }),
        'POST /api/taverns/locations': b => setLocations(b),
        'POST /api/taverns/offline-sync': b => setOfflineSync(b),
        'POST /api/catalog': b => engine.catalog(b.target, b),
        'POST /api/checkout': b => engine.checkout(b.target, b),
        'POST /api/sync': b => engine.sync(b.path, b),
        'POST /api/pull': b => engine.pull(b.path, b),
        'POST /api/conflict': b => engine.conflictDetails(b.path, b),
        'POST /api/changes': b => engine.changeDetails(b.path, b),
            'POST /api/conflict/resolve': b => engine.resolveConflict(b.path, b),
            'POST /api/item': b => engine.readItemData(b.path),
            'PUT /api/item': b => engine.writeItemData(b.path, b),
            'POST /api/item/entries': b => engine.editEntries(b.path, b),
            'POST /api/item/files': b => engine.itemFiles(b.path),
            'POST /api/item/file': b => engine.readItemFile(b.path, b),
            'PUT /api/item/file': b => engine.writeItemFile(b.path, b),
        'POST /api/item/file/delete': b => engine.deleteItemFile(b.path, b),
        'POST /api/regex/test': b => testRegex(engine, b),
        'POST /api/auto-sync': b => engine.setAutoSync(b.path, b),
        'POST /api/unbind': b => engine.unbind(b.path, b),
        'POST /api/remove': b => engine.remove(b.path, { keepFiles: Boolean(b.keepFiles) }),
        'POST /api/bind': b => engine.bind(b.path, b),
        'POST /api/tavern/item': b => engine.readTavernItem(b.target, b),
        'POST /api/create': b => engine.createItem(b),
        'POST /api/move': b => engine.moveItem(b.path, b),
        'POST /api/rename': b => engine.renameItem(b.path, b),
        'POST /api/avatar': async b => {
            try {
                return await engine.setAvatar(b.path, b);
            } finally {
                // Also after a partial failure: some taverns may have the new image.
                for (const [targetId, binding] of Object.entries(engine.ws.getItem(b.path)?.bindings ?? {})) assets.invalidate(targetId, binding.id);
            }
        },
        'POST /api/import': b => engine.importItems(b),
        'POST /api/import/files': b => engine.importFiles(b),
        'POST /api/publish': b => engine.publish(b.path, b),
        'POST /api/layout': b => engine.setLayout(b.path, b),
        'POST /api/history': b => engine.history(b),
        'POST /api/history/describe': b => engine.describeDraft(b),
        'POST /api/history/commit': b => engine.recordVersion(b),
        'POST /api/history/tag': b => engine.tagVersion(b),
        'POST /api/history/untag': b => engine.untagVersion(b),
        'POST /api/history/diff': b => engine.diffVersions(b),
        'POST /api/history/restore': b => engine.restoreVersion(b),
        'GET /api/history/storage': () => engine.historyStorage(),
        'POST /api/history/compact': () => engine.compactHistory(),
        'POST /api/item/undo': b => engine.undo(b.path),
        'POST /api/item/redo': b => engine.redo(b.path),
        'POST /api/item/revert': b => engine.revertItem(b.path),
        'POST /api/history/item': b => engine.itemAtVersion(b),
        'POST /api/workshop/collection': () => engine.readCollection(),
        'PUT /api/workshop/collection': b => engine.writeCollection(b),
        'POST /api/push': b => engine.pushVersion(b),
        'POST /api/follow': b => engine.follow(b.path, b),
        'POST /api/preview': b => previewPrompt({ targets, workspace: () => engine.ws }, b),
        'GET /api/render/shell': () => readRenderShell(config.locations),
        'POST /api/render-host/open': b => openRenderHost(b),
        'POST /api/render-host/update': b => updateRenderHost(b),
        'GET /api/render-host/extensions': () => renderHostExtensions(),
        'PUT /api/render-host/extensions': b => setRenderHostExtensions(b),
        'POST /api/render-host/close': b => renderHost.closeSession(String(b.id ?? '')),
        'POST /api/render-host/log': b => renderHost.readLog(String(b.id ?? '')),
        'GET /api/lan': () => lanStatus(),
        'POST /api/lan': b => setLan(b),
    };

    const server = createServer(async (req, res) => {
        const send = (status, body) => {
            res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
            res.end(JSON.stringify(body));
        };
        try {
            if (!isLoopbackHost(req.headers.host, port)) throw new ProtocolError(ERR.UNAUTHORIZED, 'Unexpected Host header');
            const pathname = new URL(req.url, 'http://127.0.0.1').pathname;
            if (pathname === EVENTS_PATH) {
                authorize(req);
                openEventStream(req, res);
                return;
            }
            // Studio page: static files only; it receives the session cookie, everything it shows comes through the API.
            const cookie = `${SESSION_COOKIE}=${sessionId}; HttpOnly; SameSite=Strict; Path=/`;
            if (await serveStudio(req, res, pathname, studioDir, { 'Set-Cookie': cookie })) return;
            if (await serveTavernAssets(req, res, pathname, config.locations)) return;
            // Control API: no CORS by design. See authorize().
            authorize(req);
            const path = pathname;
            if (req.method === 'GET' && path === AVATAR_PATH) {
                await sendAvatar(req, res);
                return;
            }
            if (req.method === 'GET' && path === PENDING_AVATAR_PATH) {
                const item = engine.requireItem(new URL(req.url, 'http://127.0.0.1').searchParams.get('path') ?? '');
                const body = await engine.ws.readPendingAvatar(item.path);
                if (!body) throw new ProtocolError(ERR.NOT_FOUND, `${item.path} 没有待用头像`);
                res.writeHead(200, { 'Content-Type': 'image/png', 'Content-Length': body.length, 'Cache-Control': 'no-cache', 'X-Content-Type-Options': 'nosniff' });
                res.end(body);
                return;
            }
            const route = `${req.method} ${path}`;
            const handler = routes[route];
            if (!handler) throw new ProtocolError(ERR.NOT_FOUND, `No route ${route}`);
            const fromAi = req.headers['x-cellar-client'] === 'mcp';
            if (fromAi) assertAiMayCall(route);
            const body = req.method === 'POST' || req.method === 'PUT' ? await readJsonBody(req) : {};
            const result = await handler(body);
            if (fromAi && AI_WRITE_ROUTES.has(route)) log(`AI: ${route} ${body.path ?? ''}${body.file ? `/${body.file}` : ''}`);
            send(200, { ok: true, result });
            if (req.method !== 'GET') emit('status', { reason: path });
        } catch (error) {
            const code = error instanceof ProtocolError ? error.code : ERR.HOST_ERROR;
            send(STATUS_BY_CODE[code] ?? 500, { ok: false, error: { code, message: error.message, details: error.details } });
        }
    });

    server.on('upgrade', (req, socket, head) => {
        const path = new URL(req.url, 'http://127.0.0.1').pathname;
        const origin = req.headers.origin;
        if (path !== LINK_PATH || !isLoopbackHost(req.headers.host, port) || !isAllowedOrigin(origin, config.allowOrigins)) {
            log(`rejected upgrade: path=${path} host=${req.headers.host ?? '-'} origin=${origin ?? '-'}`);
            socket.write('HTTP/1.1 403 Forbidden\r\n\r\n');
            socket.destroy();
            return;
        }
        acceptLink(req, socket, head, origin, '');
    });

    /** Takes an admitted Cellar Link WebSocket; `remote` is the address of a tavern that came in through 局域网连接 ('' = this machine). */
    function acceptLink(req, socket, head, origin, remote) {
        wss.handleUpgrade(req, socket, head, ws => {
            if (remote) ws.cellarLan = true;
            ws.cellarLink = new LinkConnection(ws, {
                origin,
                isHostEnabled: host => config.taverns[host] === true,
                log,
                onReady: async (link, capabilities) => {
                    // Version of prompt.preview this Cellar Link supports (0: older plugin); listed in /api/status targets.
                    link.target.preview = Number.isInteger(capabilities.preview) && capabilities.preview > 0 ? capabilities.preview : 0;
                    // Version of item.create (0: older plugin, cannot create items in this tavern).
                    link.target.create = Number.isInteger(capabilities.create) && capabilities.create > 0 ? capabilities.create : 0;
                    // Version of item.rename (0: older plugin, cannot rename items in this tavern).
                    link.target.rename = Number.isInteger(capabilities.rename) && capabilities.rename > 0 ? capabilities.rename : 0;
                    // Version of item.avatar (0: older plugin, cannot change avatars in this tavern).
                    link.target.avatar = Number.isInteger(capabilities.avatar) && capabilities.avatar > 0 ? capabilities.avatar : 0;
                    // A tavern on another machine (局域网连接): only reachable while connected, never through its files.
                    if (remote) link.target.remote = remote;
                    const previous = targets.add(link.target, link);
                    if (previous) previous.link.close(CLOSE.REPLACED, 'replaced by a newer connection');
                    log(`tavern connected: ${link.target.label} [${link.target.host} ${link.target.hostVersion}] id=${link.target.id} origin=${origin}${remote ? ` from ${remote}` : ''}`);
                    emit('target', { connected: true, target: link.target });
                    await engine.onTargetConnected(link.target, capabilities, link);
                },
                onClose: link => {
                    if (!link.target) return;
                    targets.remove(link.target.id, link);
                    log(`tavern disconnected: ${link.target.label}`);
                    emit('target', { connected: false, target: link.target });
                },
                onEvent: async (link, msg) => {
                    if (msg.type === MSG.ITEM_CHANGED) {
                        if (msg.payload?.kind === 'character') assets.invalidate(link.target.id, msg.payload.id);
                        await engine.onItemChanged(link.target.id, msg.payload ?? {});
                        emit('status', { reason: 'tavern-changed', target: link.target.id });
                    }
                },
            });
        });
    }

    await new Promise((resolve, reject) => {
        server.once('error', reject);
        server.listen(config.port, '127.0.0.1', () => { server.off('error', reject); resolve(); });
    });
    port = server.address().port;
    if (config.lan.enabled) await startLan();
    await refreshOffline();
    const startWatching = () => (watch ? watchWorkspace(workspace, path => engine.onFilesChanged(path).finally(() => { engine.scheduleSnapshot(); emit('status', { reason: 'files', path }); }), log) : () => {});
    stopWatching = startWatching();
    log(`TavernCellar listening on 127.0.0.1:${server.address().port}, workspace ${workspace.root}`);

    return {
        engine,
        targets,
        port: server.address().port,
        /** Session cookie value (tests / desktop shell). */
        sessionId,
        async close() {
            clearTimeout(cleanTimer);
            stopWatching();
            engine.stopSnapshots();
            for (const res of eventClients) res.end();
            eventClients.clear();
            for (const client of wss.clients) client.terminate();
            await stopLan();
            await renderHost.close();
            const closed = new Promise(resolve => server.close(() => resolve()));
            server.closeAllConnections(); // keep-alive sockets from the Studio window would otherwise hold close() open
            await closed;
        },
    };
}
