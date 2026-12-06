<script setup>
// 界面预览 (docs/ui-preview.md §4, §6): VS Code style, the left pane edits the card (a greeting or one character regex
// script), the right pane previews the selected greeting.
//   - 近似预览: an offline rendering the way the tavern formats a message and 小白X / 酒馆助手 turn code blocks into
//     iframes. The chat surface is its own sandboxed iframe, so the tavern stylesheet never touches Studio.
//   - 高保真预览: the local SillyTavern's own frontend (render host, another loopback port = another origin) in the
//     preview pane. Edits reach it without a restart: the card is saved, the session takes the new version and the
//     page reloads its chat (the render host's BRIDGE).
import { ref, computed, watch, onMounted, onBeforeUnmount, nextTick } from 'vue';
import Icon from '../components/Icon.vue';
import Seg from '../components/Seg.vue';
import Toggle from '../components/Toggle.vue';
import { formatMessage } from '../render/pipeline.js';
import { tavernTheme } from '../render/theme.js';
import { RENDERERS } from '../render/frames.js';
import { useApp } from '../stores/app.js';
import { useUi } from '../stores/ui.js';
import { api, errorText } from '../api.js';
import { desktop } from '../lib/desktop.js';

const props = defineProps({
  /** workspace item path */
  path: { type: String, default: '' },
  char: { type: String, default: '' },
  firstMes: { type: String, default: '' },
  greetings: { type: Array, default: () => [] },
  /** character regex (data.extensions.regex_scripts); edited in place, like the 角色正则 page */
  scripts: { type: Array, default: () => [] },
  /** waits until the card's edits are written to the workspace (the high-fidelity preview reads them from there) */
  flush: { type: Function, default: () => Promise.resolve() }
});
const emit = defineEmits(['set', 'regex-edited']);

const app = useApp();
const STORE = 'cellar.renderPreview';
const saved = (() => { try { return JSON.parse(localStorage.getItem(STORE) || '{}'); } catch { return {}; } })();
const MODES = [{ value: 'approx', label: '近似预览' }, { value: 'hifi', label: '高保真预览' }];
const mode = ref(saved.mode === 'hifi' ? 'hifi' : 'approx');
const renderer = ref(RENDERERS.some((r) => r.value === saved.renderer) ? saved.renderer : 'none');
// The preview's viewport is the simulated tavern window, so the tavern's own width rules (--sheldWidth = chat_width
// vw, the ≤1000px mobile layout) apply as in the tavern. 'fit' = as wide as the preview pane (like VS Code's preview).
const width = ref(saved.width === 'mobile' || saved.width === 'custom' ? saved.width : 'fit');
const customWidth = ref(Number(saved.customWidth) || 1600);
const user = ref(saved.user || 'User');
const withGlobal = ref(saved.withGlobal !== false);
const allowMedia = ref(saved.allowMedia === true);
// Left pane: width in px (dragged at the divider) and whether it is folded away.
const editWidth = ref(Number(saved.editWidth) || 420);
const editOpen = ref(saved.editOpen !== false);
watch([mode, renderer, width, customWidth, user, withGlobal, allowMedia, editWidth, editOpen], () => {
  localStorage.setItem(STORE, JSON.stringify({ mode: mode.value, renderer: renderer.value, width: width.value, customWidth: customWidth.value, user: user.value, withGlobal: withGlobal.value, allowMedia: allowMedia.value, editWidth: editWidth.value, editOpen: editOpen.value }));
});

const WIDTHS = [{ value: 'fit', label: '适应窗口' }, { value: 'mobile', label: '手机 390' }, { value: 'custom', label: '自定义' }];
const frameStyle = computed(() => (width.value === 'fit' ? { width: '100%' } : { width: (width.value === 'mobile' ? 390 : Math.max(280, Math.min(3840, customWidth.value || 1600))) + 'px' }));
const MODE_TIP = {
  approx: '近似预览：在 Studio 里按酒馆的格式化流程渲染，秒开，不需要启动酒馆。代码块里的界面运行在隔离的 iframe 中，不能访问父页面；酒馆助手注入的 jQuery / Vue 等库与变量、MVU 接口不提供，相关调用记在左下。最终效果以真实酒馆为准。',
  hifi: '高保真预览：用本机 SillyTavern 自己的前端和扩展显示这张卡，效果与酒馆一致。不调用模型，什么都不保存到酒馆。加载哪些扩展在旁边的「扩展」里选；第一次打开要等酒馆启动。'
};

/** Drag at the divider between the edit pane and the preview. */
function startResize(/** @type {PointerEvent} */ e) {
  const el = /** @type {HTMLElement} */ (e.currentTarget);
  el.setPointerCapture(e.pointerId);
  const x0 = e.clientX;
  const w0 = editWidth.value;
  const max = Math.max(320, (el.parentElement?.clientWidth || 1200) - 240);
  const move = (/** @type {PointerEvent} */ m) => { editWidth.value = Math.round(Math.max(240, Math.min(max, w0 + m.clientX - x0))); };
  const up = () => { el.removeEventListener('pointermove', move); el.removeEventListener('pointerup', up); el.removeEventListener('pointercancel', up); dragging.value = false; };
  el.addEventListener('pointermove', move);
  el.addEventListener('pointerup', up);
  el.addEventListener('pointercancel', up);
  dragging.value = true;
}
// While dragging, the iframes would swallow the pointer; a cover keeps the events on the divider.
const dragging = ref(false);

// ---- 高保真预览加载的扩展 (GET/PUT /api/render-host/extensions; docs/ui-preview.md §6) ----
const extOpen = ref(false);
const extBtn = ref(/** @type {HTMLElement|null} */ (null));
const extPanel = ref(/** @type {HTMLElement|null} */ (null));
/** @type {import('vue').Ref<any>} */
const hostExt = ref(null);
const extLabel = (/** @type {string} */ name) => name.replace(/^third-party\//, '');
async function loadHostExt() {
  try { hostExt.value = await api.renderHostExtensions(); } catch (e) { hostExt.value = { error: errorText(e) }; }
}
let extTimer = 0;
/** @param {string[]|null} disabled null = follow the tavern */
async function saveHostExt(disabled) {
  try { hostExt.value = await api.setRenderHostExtensions(disabled); } catch (e) { useUi().toast(errorText(e), 'alert'); return; }
  // The open preview loads extensions at start: restart it once the choice settles.
  clearTimeout(extTimer);
  if (mode.value === 'hifi') extTimer = window.setTimeout(openHifi, 1200);
}
function toggleHostExt(/** @type {string} */ name, /** @type {boolean} */ on) {
  saveHostExt(hostExt.value.extensions.filter((/** @type {any} */ x) => (x.name === name ? !on : !x.enabled)).map((/** @type {any} */ x) => x.name));
}
function onExtDoc(/** @type {MouseEvent} */ e) {
  const t = /** @type {Node} */ (e.target);
  if (!extPanel.value?.contains(t) && !extBtn.value?.contains(t)) extOpen.value = false;
}
watch(extOpen, (o) => {
  if (o) { loadHostExt(); document.addEventListener('mousedown', onExtDoc, true); }
  else document.removeEventListener('mousedown', onExtDoc, true);
});
const RENDERER_TIP = '默认：酒馆原生显示，代码块保持为代码块。小白X / 酒馆助手：按该扩展的规则把代码块渲染成界面。高保真预览里只加载所选的那一个渲染扩展。';

// ---- left pane: what is being edited ----
// 开场白: greetingIndex 0 = first_mes, n = alternate_greetings[n-1]; 正则: scriptIndex into the character regex. The
// preview always shows the selected greeting, so editing a regex script shows its effect on that greeting.
const EDIT_KINDS = [{ value: 'greeting', label: '开场白' }, { value: 'regex', label: '正则' }];
const editKind = ref('greeting');
const greetingIndex = ref(0);
const scriptIndex = ref(0);
const greetingOptions = computed(() => [
  { value: 0, label: '第一条消息' },
  ...props.greetings.map((_, i) => ({ value: i + 1, label: `其他开场 ${i + 1}` }))
]);
const scriptOptions = computed(() => props.scripts.map((s, i) => ({ value: i, label: (/** @type {any} */ (s)).scriptName || `#${i + 1}` })));
watch(greetingOptions, (list) => { if (greetingIndex.value >= list.length) greetingIndex.value = 0; });
watch(scriptOptions, (list) => { if (scriptIndex.value >= list.length) scriptIndex.value = 0; });
const greetingText = computed(() => (greetingIndex.value === 0 ? props.firstMes : String(props.greetings[greetingIndex.value - 1] ?? '')));
const editedScript = computed(() => (editKind.value === 'regex' ? /** @type {any} */ (props.scripts[scriptIndex.value]) || null : null));
const editedGreeting = computed({
  get: () => greetingText.value,
  set: (v) => {
    if (greetingIndex.value === 0) emit('set', 'first_mes', v);
    else emit('set', 'alternate_greetings', props.greetings.map((g, i) => (i === greetingIndex.value - 1 ? v : g)));
  }
});
function setScript(/** @type {string} */ key, /** @type {string} */ value) {
  const s = editedScript.value;
  if (!s) return;
  s[key] = value;
  emit('regex-edited');
}

// Global regex: the workspace's single global regex item, run before the character's (tavern order). Preset regex is
// not included yet (no "current preset" outside a tavern). The high-fidelity preview uses the tavern's own.
const globalPath = computed(() => app.items.find((/** @type {any} */ i) => i.kind === 'regex')?.path || '');
const globalScripts = ref(/** @type {any[]} */ ([]));
const globalError = ref('');
async function loadGlobal() {
  globalError.value = '';
  if (!globalPath.value || !withGlobal.value) { globalScripts.value = []; return; }
  try {
    const r = await api.item(globalPath.value);
    globalScripts.value = Array.isArray(r?.data?.scripts) ? r.data.scripts : [];
  } catch (e) {
    globalScripts.value = [];
    globalError.value = `全局正则读取失败：${errorText(e)}`;
  }
}
const globalHash = computed(() => app.items.find((/** @type {any} */ i) => i.path === globalPath.value)?.hash || '');
watch([globalPath, withGlobal, globalHash], loadGlobal);

// ---- 近似预览 ----
// Tavern stylesheet (read-only, from the local SillyTavern) or the minimal built-in shell.
const shell = ref(/** @type {{source: string|null, base?: string, coreCss?: string[], customCss?: string, power?: any, extensionCss?: string[], renderers?: ('jsr'|'lwb')[]}|null} */ (null));
const shellError = ref('');
async function loadShell() {
  try { shell.value = await api.renderShell(); } catch (e) { shell.value = { source: null }; shellError.value = errorText(e); }
}
const tavernTheme_ = computed(() => (shell.value?.source ? tavernTheme(shell.value.power) : null));
const rendererNote = computed(() => {
  const s = shell.value;
  if (!s?.source) return '';
  const names = (s.renderers || []).map((r) => RENDERERS.find((x) => x.value === r)?.label || r);
  if (!names.length) return '酒馆里没有启用代码块渲染（酒馆助手、小白X 都未启用或关了渲染）。';
  if (names.length > 1) return `酒馆里 ${names.join('和')} 都开着渲染，同一个代码块可能被渲染两次。`;
  return `酒馆里由${names[0]}渲染代码块。`;
});
const shellNote = computed(() => {
  const s = shell.value;
  if (!s) return '';
  if (!s.source) return '未找到本机 SillyTavern，近似预览使用内置的最小样式。';
  return `样式与主题来自 ${s.source}（含已启用扩展的样式表）。${rendererNote.value}${tavernTheme_.value?.unknownChatDisplay ? ' 聊天样式由主题扩展用脚本切换，预览里可能与酒馆不同。' : ''}`;
});
const MINIMAL_SHELL = `body{background:#171717;color:rgb(220,220,210);font:15px/1.5 "Noto Sans",sans-serif}
.mes{padding:10px 12px;border-bottom:1px solid rgba(255,255,255,.06)}
.mes_text p{margin:0 0 10px}.mes_text p:last-child{margin-bottom:0}.mes_text q{color:rgb(225,138,36)}.mes_text q::before,.mes_text q::after{content:''}.mes_text em{color:rgb(145,145,145)}
.mes_text img{max-width:100%}.mes_text pre{white-space:pre-wrap;background:rgba(0,0,0,.3);padding:6px;overflow:auto}`;

// The chat surface is render-surface.html in a sandboxed frame (opaque origin, see src/render/surface.js): Studio
// formats the message here and posts the HTML; the surface runs the card frames and posts their states back.
const SURFACE_URL = `${import.meta.env.BASE_URL}render-surface.html`;
const surface = ref(/** @type {HTMLIFrameElement|null} */ (null));
const surfaceReady = ref(false);
const frameStates = ref(/** @type {import('../render/frames.js').FrameState[]} */ ([]));
const diag = ref(/** @type {{macros: string[], blockedMedia: string[]}|null} */ (null));
const renderError = ref('');

const toSurface = (type, data = {}) => surface.value?.contentWindow?.postMessage({ cellar: 'surface', type, ...data }, '*');

function render() {
  renderError.value = '';
  if (mode.value !== 'approx' || !surfaceReady.value || !shell.value) return;
  try {
    const scripts = [...(withGlobal.value ? globalScripts.value : []), ...props.scripts];
    const r = formatMessage(greetingText.value, { scripts, char: props.char, user: user.value, kind: 'greeting', depth: 0, allowExternalMedia: allowMedia.value });
    const s = shell.value;
    const theme = tavernTheme_.value;
    const shellMsg = s.source && theme
      ? { links: [...(s.coreCss || []), ...(s.extensionCss || [])].map((p) => s.base + p), customCss: s.customCss || '', vars: theme.vars, bodyClass: theme.bodyClass }
      : { css: MINIMAL_SHELL };
    frameStates.value = [];
    diag.value = { macros: r.macros, blockedMedia: r.blockedMedia };
    toSurface('render', { shell: shellMsg, renderer: renderer.value, char: props.char, user: user.value, floors: [{ floor: 0, html: r.html, message: greetingText.value }] });
  } catch (e) {
    renderError.value = `渲染失败：${errorText(e)}`;
  }
}
let timer = 0;
const schedule = () => { clearTimeout(timer); timer = window.setTimeout(render, 250); };
watch(() => [props.scripts, props.char, greetingText.value, renderer.value, user.value, withGlobal.value, globalScripts.value, allowMedia.value], schedule, { deep: true });
watch(frameStyle, async () => { await nextTick(); toSurface('probe'); });

const lastHeight = (/** @type {any} */ s) => (s.heights.length ? s.heights[s.heights.length - 1].h : 0);
const unmatchedNote = computed(() => (renderer.value === 'none'
  ? '「默认」渲染方式下代码块保持为代码块'
  : renderer.value === 'jsr'
    ? '没有被酒馆助手接管的代码块：酒馆助手只接管文本含 html>、<head> 或 <body 的代码块'
    : '没有被小白X 接管的代码块：小白X 接管含 <!doctype / <html / <script 或以常见 HTML 标签开头的代码块'));

// ---- 高保真预览 ----
const hifi = ref(/** @type {{id: string, url: string, origin: string, stVersion: string}|null} */ (null));
const hifiBusy = ref(false);
const hifiError = ref('');
const hifiLog = ref(/** @type {{kind: string, method: string, path: string}[]} */ ([]));
const hifiFrame = ref(/** @type {HTMLIFrameElement|null} */ (null));
const stage = ref(/** @type {HTMLElement|null} */ (null));
const syncing = ref(false);
let logTimer = 0;
let openSeq = 0;

/** (Re)opens the session for the current renderer / media setting; the iframe then loads the preview tavern. */
async function openHifi() {
  const seq = ++openSeq;
  hifiBusy.value = true;
  hifiError.value = '';
  try {
    await props.flush();
    const s = await api.renderHostOpen({ path: props.path, greeting: greetingIndex.value, userName: user.value, renderer: renderer.value, allowExternalMedia: allowMedia.value });
    if (seq !== openSeq) return;
    hifi.value = s;
    hifiLog.value = [];
    clearInterval(logTimer);
    logTimer = window.setInterval(refreshHifiLog, 2000);
  } catch (e) {
    if (seq === openSeq) hifiError.value = errorText(e);
  } finally {
    if (seq === openSeq) hifiBusy.value = false;
  }
}
async function closeHifi() {
  openSeq++;
  clearInterval(logTimer);
  const s = hifi.value;
  hifi.value = null;
  if (s) await api.renderHostClose(s.id).catch(() => {});
}
async function refreshHifiLog() {
  const s = hifi.value;
  if (!s) return;
  try {
    const r = await api.renderHostLog(s.id);
    if (hifi.value?.id !== s.id) return;
    if (!r.open) { hifi.value = null; clearInterval(logTimer); hifiError.value = '预览会话已结束，请重新加载'; return; }
    hifiLog.value = r.entries;
  } catch (e) { hifiError.value = errorText(e); }
}

// Edits: save the card, put it into the session, then ask the page to reload its chat. Done one at a time; edits made
// meanwhile are sent in the next round.
let refreshSeq = 0;
let pendingRefresh = false;
/** @type {((d: any) => void)|null} */ let refreshed = null;
async function syncHifi() {
  if (syncing.value) { pendingRefresh = true; return; }
  const s = hifi.value;
  if (!s || !hifiFrame.value?.contentWindow) return;
  syncing.value = true;
  hifiError.value = '';
  try {
    await props.flush();
    await api.renderHostUpdate({ id: s.id, path: props.path, greeting: greetingIndex.value });
    const seq = ++refreshSeq;
    const done = new Promise((resolve) => { refreshed = (d) => { if (d.seq === seq) resolve(d); }; });
    hifiFrame.value.contentWindow.postMessage({ cellar: 'render-host', type: 'refresh', seq }, s.origin);
    const d = /** @type {any} */ (await Promise.race([done, new Promise((r) => setTimeout(() => r({ ok: false, error: '预览页面没有响应（可能还在启动）' }), 15000))]));
    if (!d.ok) hifiError.value = `热更新失败：${d.error}。可以点「重新加载」。`;
  } catch (e) {
    hifiError.value = `热更新失败：${errorText(e)}`;
  } finally {
    refreshed = null;
    syncing.value = false;
    if (pendingRefresh) { pendingRefresh = false; syncHifi(); }
  }
}
function onHifiMessage(/** @type {MessageEvent} */ e) {
  const d = e.data;
  if (!hifi.value || e.origin !== hifi.value.origin || !d || d.cellar !== 'render-host' || d.type !== 'refreshed') return;
  refreshed?.(d);
}
let hifiTimer = 0;
watch(() => [props.firstMes, props.greetings, props.scripts, greetingIndex.value], () => {
  if (mode.value !== 'hifi' || !hifi.value) return;
  clearTimeout(hifiTimer);
  hifiTimer = window.setTimeout(syncHifi, 800);
}, { deep: true });
// Renderer, media and user name are part of the session's settings: they need a new page.
watch([renderer, allowMedia, user], () => { if (mode.value === 'hifi') openHifi(); });
watch(mode, (m) => { if (m === 'hifi') openHifi(); else { closeHifi(); schedule(); } });

async function capture() {
  const el = mode.value === 'hifi' ? hifiFrame.value : surface.value;
  const r = el?.getBoundingClientRect();
  const ok = !!r && await desktop.captureRect({ x: r.left, y: r.top, width: Math.min(r.width, window.innerWidth - r.left), height: Math.min(r.height, window.innerHeight - r.top) });
  useUi().toast(ok ? '已把预览截图复制到剪贴板' : '截图失败', ok ? 'copy' : 'alert');
}
function openInBrowser() { if (hifi.value) window.open(hifi.value.url, '_blank', 'noopener'); }
const hifiMissing = computed(() => hifiLog.value.filter((e) => e.kind === 'unimplemented'));
const hifiWrites = computed(() => hifiLog.value.filter((e) => e.kind === 'write'));

function onSurfaceMessage(/** @type {MessageEvent} */ e) {
  const d = e.data;
  if (!surface.value || e.source !== surface.value.contentWindow || !d || d.cellar !== 'surface') return;
  if (d.type === 'ready') { surfaceReady.value = true; render(); }
  else if (d.type === 'shell') shellError.value = d.ok ? '' : String(d.error || '样式表加载失败');
  else if (d.type === 'states' && Array.isArray(d.states)) frameStates.value = d.states;
}
onMounted(async () => {
  window.addEventListener('message', onSurfaceMessage);
  window.addEventListener('message', onHifiMessage);
  await Promise.all([loadShell(), loadGlobal()]);
  if (mode.value === 'hifi') openHifi();
  else render();
});
onBeforeUnmount(() => {
  clearTimeout(timer);
  clearTimeout(hifiTimer);
  clearTimeout(extTimer);
  document.removeEventListener('mousedown', onExtDoc, true);
  window.removeEventListener('message', onSurfaceMessage);
  window.removeEventListener('message', onHifiMessage);
  closeHifi();
});
</script>

<template>
  <div class="rp">
    <div class="rp-bar">
      <button class="btn sm icon" :title="editOpen ? '收起编辑栏' : '展开编辑栏'" @click="editOpen = !editOpen"><Icon name="panelLeft" size="sm" /></button>
      <Seg v-model="renderer" :options="RENDERERS" />
      <span class="rp-tip" :title="RENDERER_TIP"><Icon name="info" size="sm" /></span>
      <Seg v-model="width" :options="WIDTHS" />
      <input v-if="width === 'custom'" v-model.number="customWidth" class="input num" type="number" min="280" max="3840" title="模拟的酒馆窗口宽度（像素）" />
      <label class="rp-field">用户名 <input v-model.lazy="user" class="input" /></label>
      <Toggle v-if="mode === 'approx'" v-model="withGlobal" label="含全局正则" :disabled="!globalPath" :title="globalPath ? '先跑工作区的全局正则，再跑角色正则（酒馆的顺序）' : '工作区里没有全局正则'" />
      <Toggle v-model="allowMedia" label="允许外部媒体" title="显示外链图片、视频与音频（酒馆默认禁止，对应酒馆设置里的「禁止外部媒体」）" />
      <span class="grow" />
      <Seg v-model="mode" :options="MODES" />
      <span class="rp-tip" :title="MODE_TIP[mode]"><Icon name="info" size="sm" /></span>
      <span class="rp-ext">
        <button ref="extBtn" class="btn sm" :class="{ on: extOpen }" title="高保真预览加载哪些扩展" @click="extOpen = !extOpen"><Icon name="puzzle" size="sm" />扩展</button>
        <div v-if="extOpen" ref="extPanel" class="rp-ext-panel card">
          <div class="faint">高保真预览启动本机酒馆前端时加载的扩展；少加载一些启动更快、占用内存更少。小白X / 酒馆助手由「渲染方式」决定，TavernCellar 自己不加载。改动后预览会自动重新加载。</div>
          <div v-if="!hostExt" class="faint">读取中…</div>
          <div v-else-if="hostExt.error" class="rp-err">{{ hostExt.error }}</div>
          <template v-else>
            <div class="rp-ext-head">
              <span class="faint">{{ hostExt.chosen ? '已单独选择' : '跟随酒馆里启用的扩展' }}</span>
              <button v-if="hostExt.chosen" class="btn sm" title="不再单独选择，按酒馆里的启用状态加载" @click="saveHostExt(null)">跟随酒馆</button>
            </div>
            <div class="rp-ext-list">
              <label v-for="x in hostExt.extensions" :key="x.name" class="rp-ext-item" :title="x.name">
                <input type="checkbox" :checked="x.enabled" @change="toggleHostExt(x.name, /** @type {any} */ ($event.target).checked)" />
                <span>{{ extLabel(x.name) }}</span>
              </label>
              <div v-if="!hostExt.extensions.length" class="faint">没有找到可选的扩展</div>
            </div>
          </template>
        </div>
      </span>
      <button v-if="mode === 'approx'" class="btn sm" title="重新渲染" @click="render"><Icon name="undo" size="sm" />重新渲染</button>
      <button v-else class="btn sm" :disabled="hifiBusy" title="重新启动预览酒馆" @click="openHifi"><Icon name="undo" size="sm" />重新加载</button>
      <button v-if="desktop.capture" class="btn sm" title="把预览截图复制到剪贴板" @click="capture">截图</button>
      <button v-if="mode === 'hifi'" class="btn sm" :disabled="!hifi" title="在系统浏览器里打开预览酒馆" @click="openInBrowser">在浏览器中打开</button>
      <button v-if="desktop.devtools" class="btn sm" title="Chromium 开发者工具（F12），停靠在窗口右侧，元素面板可以进入预览里的 iframe" @click="desktop.openDevTools()"><Icon name="code" size="sm" />开发者工具</button>
    </div>
    <div v-if="renderError || globalError || shellError || hifiError" class="banner conflict">{{ hifiError || renderError || globalError || shellError }}</div>

    <div class="rp-main">
      <div v-show="editOpen" class="rp-edit" :style="{ width: editWidth + 'px' }">
        <div class="rp-edit-head">
          <Seg v-model="editKind" :options="EDIT_KINDS" />
          <select v-if="editKind === 'greeting'" v-model.number="greetingIndex" class="select">
            <option v-for="o in greetingOptions" :key="o.value" :value="o.value">{{ o.label }}</option>
          </select>
          <select v-else-if="scriptOptions.length" v-model.number="scriptIndex" class="select">
            <option v-for="o in scriptOptions" :key="o.value" :value="o.value">{{ o.label }}</option>
          </select>
        </div>
        <textarea v-if="editKind === 'greeting'" v-model="editedGreeting" class="textarea code rp-code" spellcheck="false" />
        <div v-else-if="!editedScript" class="faint">这张卡还没有角色正则，可以在「角色正则」页新建。</div>
        <template v-else>
          <div class="field">
            <label>查找（正则表达式）</label>
            <input class="input code" :value="editedScript.findRegex" spellcheck="false" @input="setScript('findRegex', $event.target.value)" />
          </div>
          <div class="field grow">
            <label>替换为</label>
            <textarea class="textarea code rp-code" :value="editedScript.replaceString" spellcheck="false" @input="setScript('replaceString', $event.target.value)" />
          </div>
          <div class="field">
            <label>预览的开场白</label>
            <select v-model.number="greetingIndex" class="select">
              <option v-for="o in greetingOptions" :key="o.value" :value="o.value">{{ o.label }}</option>
            </select>
          </div>
        </template>

        <div class="rp-diag">
          <template v-if="mode === 'approx'">
            <div class="faint">{{ shellNote }}</div>
            <div v-if="diag?.macros.length" class="faint">未展开的宏：{{ diag.macros.join(' ') }}</div>
            <div v-if="diag?.blockedMedia.length" class="faint">已拦截的外链媒体：{{ diag.blockedMedia.length }} 个（打开「允许外部媒体」可显示）</div>
            <div v-if="!frameStates.length" class="faint">{{ unmatchedNote }}</div>
            <div v-for="s in frameStates" :key="s.id" class="rp-frame">
              <div>iframe {{ s.id }} · 高度 {{ lastHeight(s) }}px</div>
              <div v-if="s.growing" class="rp-warn"><Icon name="alert" size="sm" />高度在持续增长：根布局可能用了 vh、height:100% 或 position:fixed</div>
              <div v-for="(l, i) in s.logs" :key="'l' + i" :class="l.level === 'error' ? 'rp-err' : 'rp-warn'" class="mono">[{{ l.kind }}] {{ l.text }}</div>
              <div v-for="(c, i) in s.calls" :key="'c' + i" class="faint mono">调用 {{ c.api }}({{ c.args }})</div>
            </div>
          </template>
          <template v-else>
            <div v-if="hifiBusy" class="faint">正在启动预览酒馆…</div>
            <div v-else-if="hifi" class="faint">SillyTavern {{ hifi.stVersion }}<template v-if="syncing"> · 正在更新…</template></div>
            <div v-if="hifiWrites.length" class="faint">酒馆前端做了 {{ hifiWrites.length }} 次保存，只写进了临时目录，关闭预览后丢弃。</div>
            <details v-if="hifiMissing.length">
              <summary class="faint">预览酒馆没有实现的接口：{{ hifiMissing.length }} 次调用（返回 501；扩展的联网、模型、保存类功能在预览里不可用）</summary>
              <div v-for="(e, i) in hifiMissing" :key="i" class="mono faint">{{ e.method }} {{ e.path }}</div>
            </details>
          </template>
        </div>
      </div>
      <div v-show="editOpen" class="rp-split" title="拖动调整宽度，双击恢复" @pointerdown.prevent="startResize" @dblclick="editWidth = 420" />
      <div ref="stage" class="rp-stage" :class="{ fit: width === 'fit' }">
        <iframe v-show="mode === 'approx'" ref="surface" class="rp-surface" :style="frameStyle" :src="SURFACE_URL" sandbox="allow-scripts" title="界面预览" />
        <iframe v-if="mode === 'hifi' && hifi" :key="hifi.id" ref="hifiFrame" class="rp-surface" :style="frameStyle" :src="hifi.url" title="高保真预览" />
        <div v-if="dragging" class="rp-cover" />
      </div>
    </div>
  </div>
</template>

<style scoped>
.rp { display: flex; flex-direction: column; height: 100%; min-height: 0; }
.rp-bar { display: flex; align-items: center; gap: var(--sp-2); padding: var(--sp-2) var(--sp-3); border-bottom: 1px solid var(--line); flex-wrap: wrap; }
.rp-tip { display: inline-flex; color: var(--fg-3, inherit); cursor: help; margin-left: -4px; }
.rp-field { display: flex; align-items: center; gap: 6px; font-size: var(--fs-sm); }
.rp-field .input { width: 110px; }
.rp-main { flex: 1; display: flex; min-height: 0; position: relative; }
.rp-edit { min-width: 240px; flex: none; display: flex; flex-direction: column; gap: var(--sp-2); padding: var(--sp-3); min-height: 0; }
.rp-edit-head { display: flex; gap: var(--sp-2); align-items: center; }
.rp-edit-head .select { flex: 1; min-width: 0; }
.rp-split { flex: none; width: 5px; cursor: col-resize; border-left: 1px solid var(--line); margin-right: -4px; z-index: 1; touch-action: none; }
.rp-split:hover { background: var(--accent-soft, rgba(127,127,255,.25)); }
.rp-cover { position: absolute; inset: 0; cursor: col-resize; }
.rp-ext { position: relative; display: inline-flex; }
.rp-ext .btn.on { background: var(--bg-3); }
.rp-ext-panel { position: absolute; top: calc(100% + 6px); right: 0; z-index: 30; width: 340px; max-height: 60vh; display: flex; flex-direction: column; gap: var(--sp-2); padding: var(--sp-3); font-size: var(--fs-sm); box-shadow: var(--shadow-lg, 0 8px 24px rgba(0,0,0,.35)); }
.rp-ext-panel > .faint { font-size: var(--fs-xs); line-height: 1.5; }
.rp-ext-head { display: flex; align-items: center; justify-content: space-between; gap: var(--sp-2); }
.rp-ext-list { overflow: auto; display: flex; flex-direction: column; gap: 2px; min-height: 0; }
.rp-ext-item { display: flex; align-items: center; gap: 6px; padding: 2px 0; min-width: 0; }
.rp-ext-item span { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.rp-edit .field.grow { flex: 1; display: flex; flex-direction: column; min-height: 0; }
.rp-code { flex: 1; min-height: 160px; resize: none; }
.rp-diag { display: flex; flex-direction: column; gap: var(--sp-1, 4px); font-size: var(--fs-xs); max-height: 35%; overflow: auto; flex: none; }
.rp-frame { display: flex; flex-direction: column; gap: 2px; padding-left: var(--sp-2); border-left: 2px solid var(--line); word-break: break-word; }
.rp-warn { color: var(--st-dirty, #d9a441); display: flex; gap: 4px; align-items: center; }
.rp-err { color: var(--st-conflict); }
.rp-stage { flex: 1; min-width: 0; overflow: auto; display: flex; background: var(--bg-3); padding: var(--sp-3); }
/* Fixed widths wider than the pane scroll; margin auto centres narrower ones without cutting off the left edge. */
.rp-stage > .rp-surface { margin: 0 auto; }
.rp-stage.fit { padding: 0; overflow: hidden; }
.rp-stage.fit > .rp-surface { border: 0; }
.rp-surface { height: 100%; min-height: 400px; border: 1px solid var(--line); background: #171717; flex: none; }
.grow { flex: 1; }
</style>
