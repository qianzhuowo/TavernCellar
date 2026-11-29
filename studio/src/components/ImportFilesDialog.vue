<script setup>
// 「导入文件」: tavern files (character card .png / .json, lorebook, preset, regex scripts) dropped on the window or
// picked from 「+」 become workspace items (POST /api/import/files). The companion reads every file; this dialog only
// shows what it found (inspect), lets the user fix a name or a preset type, then imports. Opened by ui.importFiles.
import { ref, computed, onMounted, onBeforeUnmount } from 'vue';
import Icon from './Icon.vue';
import { useApp } from '../stores/app.js';
import { useUi } from '../stores/ui.js';
import { api, errorText } from '../api.js';
import { projectFolders } from '../lib/kinds.js';
import { PRESET_TYPES } from '../lib/status.js';

const app = useApp();
const ui = useUi();
const KIND_TITLE = /** @type {Record<string, string>} */ ({ character: '角色卡', lorebook: '世界书', preset: '预设', regex: '正则' });
const KIND_ICON = /** @type {Record<string, string>} */ ({ character: 'user', lorebook: 'book', preset: 'sliders', regex: 'regex' });

/**
 * @typedef {{ key: number, file: File, content: string, kind: string, apiId: string, as: string,
 *   info: any, error: string, checking: boolean, path: string }} Row
 */
/** @type {import('vue').Ref<Row[]>} */
const rows = ref([]);
const folder = ref(ui.importFiles?.folder || '');
const folders = computed(() => projectFolders(app.items));
const busy = ref(false);
const finished = ref(false);
const isJson = (/** @type {Row} */ r) => /\.json$/i.test(r.file.name);
const ready = computed(() => rows.value.filter((r) => r.info && !r.error && !r.path));
const checking = computed(() => rows.value.some((r) => r.checking));

/** @param {File} file @returns {Promise<string>} base64 content */
function readBase64(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => { const s = String(reader.result); resolve(s.slice(s.indexOf(',') + 1)); };
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(file);
  });
}

/** What the companion gets for a row: the file plus the user's choices. @param {Row} r */
const payload = (r) => ({ name: r.file.name, content: r.content, ...(r.kind ? { kind: r.kind } : {}), ...(r.apiId ? { apiId: r.apiId } : {}), ...(r.as.trim() ? { as: r.as.trim() } : {}) });

/** Asks the companion what the file is (nothing written). @param {Row} r */
async function inspect(r) {
  r.checking = true;
  r.error = '';
  try {
    const x = /** @type {any} */ (await api.importFiles([payload(r)], folder.value.trim(), true)).items[0];
    r.info = x;
    r.error = x.error || '';
    if (!r.as && x.name) r.as = x.name;
    if (!r.apiId && x.apiId) r.apiId = x.apiId;
  } catch (e) {
    r.info = null;
    r.error = errorText(e);
  } finally { r.checking = false; }
}

/** @param {Row} r @param {string} kind */
function setKind(r, kind) { r.kind = kind; r.apiId = ''; r.as = ''; inspect(r); }
/** @param {Row} r @param {string} apiId */
function setApi(r, apiId) { r.apiId = apiId; r.kind = 'preset'; inspect(r); }

async function run() {
  if (busy.value || !ready.value.length) return;
  busy.value = true;
  const opened = [];
  try {
    for (const r of ready.value) {
      try {
        const x = /** @type {any} */ (await api.importFiles([payload(r)], folder.value.trim())).items[0];
        if (x.error) r.error = x.error;
        else { r.path = x.path; opened.push(x.path); }
      } catch (e) { r.error = errorText(e); }
    }
    await app.refreshStatus();
  } finally { busy.value = false; }
  const failed = rows.value.filter((r) => r.error);
  if (!failed.length) {
    ui.importFiles = null;
    if (opened.length === 1) ui.openItem(opened[0]);
    ui.toast('已导入 ' + opened.length + ' 个文件' + (opened.length ? '，可在检查栏发布到酒馆' : ''));
  } else {
    finished.value = true;
  }
}

function close() { if (!busy.value) ui.importFiles = null; }
const onKey = (/** @type {KeyboardEvent} */ ev) => { if (ev.key === 'Escape') close(); };
onMounted(async () => {
  document.addEventListener('keydown', onKey);
  let key = 0;
  for (const file of ui.importFiles?.files || []) {
    /** @type {Row} */
    const r = { key: key++, file, content: '', kind: '', apiId: '', as: '', info: null, error: '', checking: true, path: '' };
    rows.value.push(r);
  }
  for (const r of rows.value) {
    try {
      r.content = await readBase64(r.file);
    } catch (e) {
      r.checking = false;
      r.error = '无法读取这个文件';
      continue;
    }
    await inspect(r);
  }
});
onBeforeUnmount(() => document.removeEventListener('keydown', onKey));
</script>

<template>
  <Teleport to="body">
    <div class="drawer-scrim qo-scrim" @click="close" />
    <form class="dlg if-dlg" role="dialog" aria-modal="true" aria-labelledby="if-dlg-title" @submit.prevent="run">
      <h3 id="if-dlg-title"><Icon name="download" />导入文件</h3>
      <p class="faint">酒馆的角色卡（PNG / JSON）、世界书、预设和正则脚本都可以导入。导入后是还没绑定酒馆的项，可在检查栏发布；正则脚本加进工作区的全局正则。</p>
      <ul class="if-rows">
        <li v-for="r in rows" :key="r.key" class="if-row" :class="{ err: r.error, done: r.path }">
          <Icon class="if-kind" :name="r.checking ? 'spin' : r.path ? 'check' : r.error ? 'alert' : KIND_ICON[r.info?.kind] || 'file'" size="sm" />
          <div class="if-main">
            <div class="if-file mono" :title="r.file.name">{{ r.file.name }}</div>
            <div v-if="r.path" class="if-note faint">已导入为 {{ r.path }}</div>
            <div v-else-if="r.error" class="if-note if-error">{{ r.error }}</div>
            <div v-else-if="r.info" class="if-note faint">
              {{ KIND_TITLE[r.info.kind] }}<template v-if="r.info.kind === 'preset'"> · {{ PRESET_TYPES[r.info.apiId] || r.info.apiId }}</template>
              <template v-if="r.info.kind === 'regex'"> · {{ r.info.count }} 条脚本，加到全局正则</template>
              <template v-if="r.info.kind === 'lorebook'"> · {{ r.info.count }} 个条目</template>
              <template v-if="r.info.avatar"> · 带头像图片</template>
            </div>
          </div>
          <template v-if="!r.path && !r.checking">
            <select v-if="isJson(r)" class="select if-sel" :value="r.kind" :disabled="busy" title="文件类型" aria-label="文件类型" @change="setKind(r, /** @type {any} */ ($event.target).value)">
              <option value="">自动识别</option>
              <option v-for="(t, k) in KIND_TITLE" :key="k" :value="k">{{ t }}</option>
            </select>
            <select v-if="r.info?.kind === 'preset' || r.info?.needsType" class="select if-sel" :value="r.apiId" :disabled="busy" title="预设类型" aria-label="预设类型" @change="setApi(r, /** @type {any} */ ($event.target).value)">
              <option v-if="!r.apiId" value="" disabled>选择预设类型</option>
              <option v-for="(t, k) in PRESET_TYPES" :key="k" :value="k">{{ t }}</option>
            </select>
            <input v-if="r.info?.kind && r.info.kind !== 'regex'" v-model="r.as" class="input if-name" :disabled="busy" :placeholder="r.info.name" aria-label="名称" title="工作区里的名称（角色卡同时改卡里的名字）" @change="inspect(r)" />
          </template>
        </li>
      </ul>
      <label class="dlg-field">放进项目文件夹
        <input v-model="folder" class="input" list="if-dlg-folders" placeholder="不填 = 各类型的默认文件夹" aria-label="项目文件夹" :disabled="busy || finished" />
        <datalist id="if-dlg-folders"><option v-for="f in folders" :key="f" :value="f" /></datalist>
      </label>
      <div class="dlg-btns">
        <span class="grow faint">{{ checking ? '正在读取…' : finished ? '' : ready.length + ' / ' + rows.length + ' 个文件可以导入' }}</span>
        <button class="btn sm" type="button" :disabled="busy" @click="close">{{ finished ? '关闭' : '取消' }}</button>
        <button v-if="!finished" class="btn sm primary" type="submit" :disabled="busy || checking || !ready.length"><Icon :name="busy ? 'spin' : 'download'" size="sm" />导入</button>
      </div>
    </form>
  </Teleport>
</template>

<style scoped>
.if-dlg { width: min(640px, calc(100vw - 32px)); }
.if-rows { list-style: none; margin: 0; padding: 0; max-height: min(46vh, 420px); overflow: auto; border: 1px solid var(--line); border-radius: var(--r-md); }
.if-row { display: flex; align-items: center; gap: var(--sp-2); padding: 8px 10px; border-top: 1px solid var(--line); }
.if-row:first-child { border-top: 0; }
.if-kind { flex: none; color: var(--text-3); }
.if-row.done .if-kind { color: var(--st-sync, #4a9); }
.if-row.err .if-kind { color: var(--st-conflict, #d55); }
.if-main { flex: 1; min-width: 0; }
.if-file { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.if-note { font-size: var(--fs-xs); margin-top: 2px; }
.if-error { color: var(--st-conflict, #d55); }
.if-sel { flex: none; width: auto; max-width: 130px; }
.if-name { flex: none; width: 160px; }
.grow { flex: 1; }
</style>
