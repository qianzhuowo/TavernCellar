<script setup>
// 界面预览 (docs/ui-preview.md §4): an offline, approximate rendering of greetings and a sample reply, the way the
// tavern formats a message and 酒馆助手 / 小白X turn code blocks into iframes. The chat surface is its own iframe so the
// tavern stylesheet never touches Studio; card code only runs in the nested sandboxed frames (no same-origin).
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
  /** workspace item path (needed for the high-fidelity preview) */
  path: { type: String, default: '' },
  char: { type: String, default: '' },
  firstMes: { type: String, default: '' },
  greetings: { type: Array, default: () => [] },
  /** character regex (data.extensions.regex_scripts) */
  scripts: { type: Array, default: () => [] }
});

const app = useApp();
const STORE = 'cellar.renderPreview';
const saved = (() => { try { return JSON.parse(localStorage.getItem(STORE) || '{}'); } catch { return {}; } })();
const renderer = ref(saved.renderer === 'lwb' ? 'lwb' : 'jsr');
// The surface's viewport is the simulated tavern window, so the tavern's own width rules (--sheldWidth = chat_width
// vw, the ≤1000px mobile layout) apply as in the tavern.
const width = ref(saved.width === 'mobile' || saved.width === 'custom' ? saved.width : 'desktop');
const customWidth = ref(Number(saved.customWidth) || 1600);
const user = ref(saved.user || 'User');
const withGlobal = ref(saved.withGlobal !== false);
const greetingIndex = ref(0);
const sample = ref('');
watch([renderer, width, customWidth, user, withGlobal], () => {
  localStorage.setItem(STORE, JSON.stringify({ renderer: renderer.value, width: width.value, customWidth: customWidth.value, user: user.value, withGlobal: withGlobal.value }));
});

const WIDTHS = [{ value: 'mobile', label: '手机 390' }, { value: 'desktop', label: '桌面 1280' }, { value: 'custom', label: '自定义' }];
const frameWidth = computed(() => (width.value === 'mobile' ? 390 : width.value === 'desktop' ? 1280 : Math.max(280, Math.min(3840, customWidth.value || 1600))));
const greetingOptions = computed(() => [
  { value: 0, label: '第一条消息' },
  ...props.greetings.map((_, i) => ({ value: i + 1, label: `其他开场 ${i + 1}` }))
]);
const greetingText = computed(() => (greetingIndex.value === 0 ? props.firstMes : String(props.greetings[greetingIndex.value - 1] ?? '')));

// 高保真预览 (docs/ui-preview.md §6): the local SillyTavern's own frontend with this card, in its own window (desktop)
// or a browser tab. Nothing it does is saved; writes and endpoints the preview tavern lacks show up in its log.
const hifi = ref(/** @type {{id: string, url: string, stVersion: string}|null} */ (null));
const hifiBusy = ref(false);
const hifiError = ref('');
const hifiLog = ref(/** @type {{kind: string, method: string, path: string}[]} */ ([]));
let hifiTimer = 0;
async function openHifi(/** @type {'window'|'browser'} */ where) {
  hifiBusy.value = true;
  hifiError.value = '';
  try {
    const s = await api.renderHostOpen({ path: props.path, greeting: greetingIndex.value, sample: sample.value.trim() ? sample.value : '', userName: user.value });
    hifi.value = s;
    hifiLog.value = [];
    clearInterval(hifiTimer);
    hifiTimer = window.setInterval(refreshHifiLog, 2000);
    if (where === 'browser') window.open(s.url, '_blank', 'noopener');
    else desktop.openRenderHost(s.url, frameWidth.value, 900).then(() => closeHifi(s.id));
  } catch (e) {
    hifiError.value = errorText(e);
  } finally {
    hifiBusy.value = false;
  }
}
async function refreshHifiLog() {
  const s = hifi.value;
  if (!s) return;
  try {
    const r = await api.renderHostLog(s.id);
    if (hifi.value?.id !== s.id) return;
    if (!r.open) { hifi.value = null; clearInterval(hifiTimer); return; }
    hifiLog.value = r.entries;
  } catch (e) { hifiError.value = errorText(e); }
}
async function closeHifi(/** @type {string} */ id) {
  if (hifi.value?.id !== id) return;
  clearInterval(hifiTimer);
  hifi.value = null;
  try { await api.renderHostClose(id); } catch (e) { hifiError.value = errorText(e); }
}
async function captureHifi() {
  useUi().toast(await desktop.captureRenderHost() ? '已把预览窗口截图复制到剪贴板' : '截图失败：预览窗口已关闭', 'copy');
}
const hifiMissing = computed(() => hifiLog.value.filter((e) => e.kind === 'unimplemented'));
const hifiWrites = computed(() => hifiLog.value.filter((e) => e.kind === 'write'));
onBeforeUnmount(() => { if (hifi.value) closeHifi(hifi.value.id); });

// Global regex: the workspace's single global regex item, run before the character's (tavern order). Preset regex is
// not included yet (no "current preset" outside a tavern).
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

// Tavern stylesheet (read-only, from the local SillyTavern) or the minimal built-in shell.
const shell = ref(/** @type {{source: string|null, base?: string, coreCss?: string[], customCss?: string, power?: any, extensionCss?: string[], renderers?: ('jsr'|'lwb')[]}|null} */ (null));
const shellError = ref('');
async function loadShell() {
  try { shell.value = await api.renderShell(); } catch (e) { shell.value = { source: null }; shellError.value = errorText(e); }
  // Follow the renderer the tavern actually uses; the user can still switch for this session.
  const active = shell.value?.renderers || [];
  if (active.length && !active.includes(/** @type {any} */ (renderer.value))) renderer.value = active[0];
}
const tavernTheme_ = computed(() => (shell.value?.source ? tavernTheme(shell.value.power) : null));
const rendererNote = computed(() => {
  const s = shell.value;
  if (!s?.source) return '';
  const names = (s.renderers || []).map((r) => RENDERERS.find((x) => x.value === r)?.label || r);
  if (!names.length) return '酒馆里没有启用代码块渲染（酒馆助手、小白X 都未启用或关了渲染），代码块在酒馆里会显示为原文。';
  if (names.length > 1) return `酒馆里 ${names.join('和')} 都开着渲染，同一个代码块可能被渲染两次。`;
  return `酒馆里由${names[0]}渲染代码块。`;
});
const MINIMAL_SHELL = `body{background:#171717;color:rgb(220,220,210);font:15px/1.5 "Noto Sans",sans-serif}
.mes{padding:10px 12px;border-bottom:1px solid rgba(255,255,255,.06)}.ch_name{font-weight:600;margin-bottom:4px}
.mes_text p{margin:0 0 10px}.mes_text p:last-child{margin-bottom:0}.mes_text q{color:rgb(225,138,36)}.mes_text q::before,.mes_text q::after{content:''}.mes_text em{color:rgb(145,145,145)}
.mes_text img{max-width:100%}.mes_text pre{white-space:pre-wrap;background:rgba(0,0,0,.3);padding:6px;overflow:auto}`;

// The chat surface is render-surface.html in a sandboxed frame (opaque origin, see src/render/surface.js): Studio
// formats the messages here and posts the HTML; the surface runs the card frames and posts their states back.
const SURFACE_URL = `${import.meta.env.BASE_URL}render-surface.html`;
const surface = ref(/** @type {HTMLIFrameElement|null} */ (null));
const surfaceReady = ref(false);
const frameStates = ref(/** @type {import('../render/frames.js').FrameState[]} */ ([]));
const floors = ref(/** @type {{floor: number, title: string, macros: string[], blockedMedia: string[]}[]} */ ([]));
const renderError = ref('');

const toSurface = (type, data = {}) => surface.value?.contentWindow?.postMessage({ cellar: 'surface', type, ...data }, '*');
function onSurfaceMessage(/** @type {MessageEvent} */ e) {
  const d = e.data;
  if (!surface.value || e.source !== surface.value.contentWindow || !d || d.cellar !== 'surface') return;
  if (d.type === 'ready') { surfaceReady.value = true; render(); }
  else if (d.type === 'shell') shellError.value = d.ok ? '' : String(d.error || '样式表加载失败');
  else if (d.type === 'states' && Array.isArray(d.states)) frameStates.value = d.states;
}

function render() {
  renderError.value = '';
  if (!surfaceReady.value || !shell.value) return;
  try {
    const scripts = [...(withGlobal.value ? globalScripts.value : []), ...props.scripts];
    const list = [{ title: greetingOptions.value[greetingIndex.value]?.label || '第一条消息', text: greetingText.value, kind: 'greeting' }];
    if (sample.value.trim()) list.push({ title: '样例回复', text: sample.value, kind: 'reply' });
    const info = [];
    const out = list.map((m, floor) => {
      const r = formatMessage(m.text, { scripts, char: props.char, user: user.value, kind: /** @type {any} */ (m.kind), depth: list.length - 1 - floor });
      info.push({ floor, title: m.title, macros: r.macros, blockedMedia: r.blockedMedia });
      return { floor, name: props.char || '角色', html: r.html, message: m.text };
    });
    const s = shell.value;
    const theme = tavernTheme_.value;
    const shellMsg = s.source && theme
      ? { links: [...(s.coreCss || []), ...(s.extensionCss || [])].map((p) => s.base + p), customCss: s.customCss || '', vars: theme.vars, bodyClass: theme.bodyClass }
      : { css: MINIMAL_SHELL };
    frameStates.value = [];
    floors.value = info;
    toSurface('render', { shell: shellMsg, renderer: renderer.value, char: props.char, user: user.value, floors: out });
  } catch (e) {
    renderError.value = `渲染失败：${errorText(e)}`;
  }
}

let timer = 0;
const schedule = () => { clearTimeout(timer); timer = window.setTimeout(render, 250); };
watch(() => [props.firstMes, props.greetings, props.scripts, props.char, greetingText.value, sample.value, renderer.value, user.value, withGlobal.value, globalScripts.value], schedule, { deep: true });
watch(frameWidth, async () => { await nextTick(); toSurface('probe'); });

onMounted(async () => {
  window.addEventListener('message', onSurfaceMessage);
  await Promise.all([loadShell(), loadGlobal()]);
  render();
});
onBeforeUnmount(() => { clearTimeout(timer); window.removeEventListener('message', onSurfaceMessage); });

const statesOf = (/** @type {number} */ floor) => frameStates.value.filter((s) => s.floor === floor);
const lastHeight = (/** @type {any} */ s) => (s.heights.length ? s.heights[s.heights.length - 1].h : 0);
const unmatchedNote = computed(() => (renderer.value === 'jsr'
  ? '酒馆助手只接管文本含 html>、<head> 或 <body 的代码块'
  : '小白X 接管含 <!doctype / <html / <script 或以常见 HTML 标签开头的代码块'));
</script>

<template>
  <div class="rp">
    <div class="rp-bar">
      <Seg v-model="renderer" :options="RENDERERS" />
      <Seg v-model="width" :options="WIDTHS" />
      <input v-if="width === 'custom'" v-model.number="customWidth" class="input num" type="number" min="280" max="3840" title="模拟的酒馆窗口宽度（像素）" />
      <label class="rp-field">用户名 <input v-model="user" class="input" /></label>
      <Toggle v-model="withGlobal" label="含全局正则" :disabled="!globalPath" :title="globalPath ? '先跑工作区的全局正则，再跑角色正则（酒馆的顺序）' : '工作区里没有全局正则'" />
      <span class="grow" />
      <button class="btn sm" title="重新渲染" @click="render"><Icon name="undo" size="sm" />重新渲染</button>
      <button v-if="desktop.devtools" class="btn sm" title="Chromium 开发者工具（F12），元素面板可以进入预览里的 iframe" @click="desktop.openDevTools()"><Icon name="code" size="sm" />开发者工具</button>
    </div>
    <div class="rp-bar">
      <b>高保真预览</b>
      <span class="faint">用本机 SillyTavern 自己的前端和已启用的扩展显示这张卡（当前开场白与样例回复），不调用模型，什么都不保存到酒馆。</span>
      <span class="grow" />
      <button v-if="desktop.renderHostWindow" class="btn sm primary" :disabled="hifiBusy || !path" @click="openHifi('window')">在新窗口打开</button>
      <button class="btn sm" :disabled="hifiBusy || !path" @click="openHifi('browser')">在浏览器中打开</button>
      <button v-if="hifi && desktop.renderHostWindow" class="btn sm" title="把预览窗口截图复制到剪贴板" @click="captureHifi">截图</button>
      <button v-if="hifi" class="btn sm" @click="closeHifi(hifi.id)">关闭预览</button>
    </div>
    <div v-if="hifiError" class="banner conflict">{{ hifiError }}</div>
    <div v-if="hifi" class="rp-note faint rp-hifi">
      <div>预览中：SillyTavern {{ hifi.stVersion }}。重新打开才会用上新改的卡。</div>
      <div v-if="hifiWrites.length">酒馆前端做了 {{ hifiWrites.length }} 次保存，只写进了临时目录，关闭预览后丢弃。</div>
      <details v-if="hifiMissing.length">
        <summary>预览酒馆没有实现的接口：{{ hifiMissing.length }} 次调用（返回 501；扩展的联网、模型、保存类功能在预览里不可用）</summary>
        <div v-for="(e, i) in hifiMissing" :key="i" class="mono">{{ e.method }} {{ e.path }}</div>
      </details>
    </div>
    <div class="rp-note faint">
      <Icon name="alert" size="sm" />
      近似预览：按酒馆的格式化流程在本地渲染，代码块里的界面运行在隔离的 iframe 中，不能访问父页面；酒馆助手注入的 jQuery / Vue 等库与变量、MVU 接口不提供，相关调用记在下方。最终效果以真实酒馆为准。
      <template v-if="shell && !shell.source"> 未找到本机 SillyTavern，正在使用内置的最小样式。</template>
      <template v-else-if="shell && shell.source"> 样式与主题来自 {{ shell.source }}（含已启用扩展的样式表）。{{ rendererNote }}<template v-if="tavernTheme_?.unknownChatDisplay"> 聊天样式由主题扩展用脚本切换，预览里可能与酒馆不同。</template></template>
    </div>
    <div v-if="renderError || globalError || shellError" class="banner conflict">{{ renderError || globalError || shellError }}</div>

    <div class="rp-main">
      <div class="rp-inputs">
        <div class="field">
          <label>开场白</label>
          <select v-model.number="greetingIndex" class="select">
            <option v-for="o in greetingOptions" :key="o.value" :value="o.value">{{ o.label }}</option>
          </select>
        </div>
        <div class="field grow">
          <label>样例回复 <span class="hint">· 一段 AI 回复原文，按收到消息的流程跑正则（不保存）</span></label>
          <textarea v-model="sample" class="textarea code" spellcheck="false" placeholder="例如带 <status>…</status> 的结构化正文" />
        </div>
        <div class="rp-diag">
          <div v-for="f in floors" :key="f.floor" class="rp-floor">
            <div class="rp-floor-head"><b>#{{ f.floor }} {{ f.title }}</b></div>
            <div v-if="f.macros.length" class="faint">未展开的宏：{{ f.macros.join(' ') }}</div>
            <div v-if="f.blockedMedia.length" class="faint">已拦截的外链媒体（酒馆默认禁止）：{{ f.blockedMedia.length }} 个</div>
            <div v-if="!statesOf(f.floor).length" class="faint">没有被{{ renderer === 'jsr' ? '酒馆助手' : '小白X' }}接管的代码块（{{ unmatchedNote }}）</div>
            <div v-for="s in statesOf(f.floor)" :key="s.id" class="rp-frame">
              <div>iframe {{ s.id }} · 高度 {{ lastHeight(s) }}px</div>
              <div v-if="s.growing" class="rp-warn"><Icon name="alert" size="sm" />高度在持续增长：根布局可能用了 vh、height:100% 或 position:fixed</div>
              <div v-for="(l, i) in s.logs" :key="'l' + i" :class="l.level === 'error' ? 'rp-err' : 'rp-warn'" class="mono">[{{ l.kind }}] {{ l.text }}</div>
              <div v-for="(c, i) in s.calls" :key="'c' + i" class="faint mono">调用 {{ c.api }}({{ c.args }})</div>
            </div>
          </div>
        </div>
      </div>
      <div class="rp-stage">
        <iframe ref="surface" class="rp-surface" :style="{ width: frameWidth + 'px' }" :src="SURFACE_URL" sandbox="allow-scripts" title="界面预览" />
      </div>
    </div>
  </div>
</template>

<style scoped>
.rp { display: flex; flex-direction: column; height: 100%; min-height: 0; }
.rp-bar { display: flex; align-items: center; gap: var(--sp-2); padding: var(--sp-2) var(--sp-3); border-bottom: 1px solid var(--line); flex-wrap: wrap; }
.rp-field { display: flex; align-items: center; gap: 6px; font-size: var(--fs-sm); }
.rp-field .input { width: 110px; }
.rp-note { display: flex; gap: 6px; align-items: flex-start; padding: var(--sp-2) var(--sp-3); font-size: var(--fs-xs); }
.rp-main { flex: 1; display: flex; min-height: 0; }
.rp-inputs { width: 360px; flex: none; display: flex; flex-direction: column; gap: var(--sp-3); padding: var(--sp-3); border-right: 1px solid var(--line); overflow: auto; }
.rp-inputs .textarea { min-height: 140px; }
.rp-diag { display: flex; flex-direction: column; gap: var(--sp-2); font-size: var(--fs-xs); }
.rp-hifi { flex-direction: column; }
.rp-floor { display: flex; flex-direction: column; gap: 4px; padding: var(--sp-2); background: var(--bg-2); border-radius: var(--r-md); }
.rp-frame { display: flex; flex-direction: column; gap: 2px; padding-left: var(--sp-2); border-left: 2px solid var(--line); word-break: break-word; }
.rp-warn { color: var(--st-dirty, #d9a441); display: flex; gap: 4px; align-items: center; }
.rp-err { color: var(--st-conflict); }
.rp-stage { flex: 1; min-width: 0; overflow: auto; display: flex; justify-content: center; background: var(--bg-3); padding: var(--sp-3); }
.rp-surface { height: 100%; min-height: 400px; border: 1px solid var(--line); background: #171717; flex: none; }
.grow { flex: 1; }
</style>
