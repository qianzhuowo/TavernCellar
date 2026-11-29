<script setup>
import { ref, computed, onMounted, onBeforeUnmount } from 'vue';
import { useApp } from './stores/app.js';
import { useUi } from './stores/ui.js';
import { connectEvents } from './events.js';
import ActivityBar from './components/ActivityBar.vue';
import SidePanel from './components/SidePanel.vue';
import TabBar from './components/TabBar.vue';
import Inspector from './components/Inspector.vue';
import StatusBar from './components/StatusBar.vue';
import Toasts from './components/Toasts.vue';
import RemoveDialog from './components/RemoveDialog.vue';
import MoveDialog from './components/MoveDialog.vue';
import RenameDialog from './components/RenameDialog.vue';
import ImportDialog from './components/ImportDialog.vue';
import ImportFilesDialog from './components/ImportFilesDialog.vue';
import ChangesDialog from './components/ChangesDialog.vue';
import Shortcuts from './components/Shortcuts.vue';
import Wizard from './screens/Wizard.vue';
import Library from './screens/Library.vue';
import Settings from './screens/Settings.vue';
import ItemPage from './screens/ItemPage.vue';
import SyncPage from './screens/SyncPage.vue';
import HistoryPage from './screens/HistoryPage.vue';
import ConflictPage from './screens/ConflictPage.vue';
import PreviewPage from './screens/PreviewPage.vue';
import WorkshopPage from './screens/WorkshopPage.vue';
import WorkspaceHome from './screens/WorkspaceHome.vue';

const app = useApp();
const ui = useUi();

const showWizard = computed(() => app.ready && (ui.route.name === 'wizard' || !(app.settings && app.settings.ui && app.settings.ui.wizardDone)));
const screen = computed(() => ({ library: Library, workspace: WorkspaceHome, settings: Settings, item: ItemPage, conflict: ConflictPage, sync: SyncPage, history: HistoryPage, preview: PreviewPage, workshop: WorkshopPage }[ui.route.name] || Library));
const hasInspector = computed(() => (ui.route.name === 'item' || ui.route.name === 'conflict') && !!app.item(ui.route.arg));

let statusTimer = 0;
const refreshSoon = () => { clearTimeout(statusTimer); statusTimer = window.setTimeout(() => app.refreshStatus(), 200); };

/** @type {null | (() => void)} */
let stopEvents = null;
let wasDown = false;
let loadTimer = 0;
/** first load failed: the companion is unreachable even before anything was shown */
const bootFailed = ref(false);

/** @type {Promise<void>|null} */
let inflight = null;

function load() {
  // mount, SSE open and SSE hello can all ask for a load at boot: share one
  if (inflight) return inflight;
  inflight = (async () => {
    try {
      await app.loadAll();
    } catch (e) {
      app.online = false;
      bootFailed.value = true;
      clearTimeout(loadTimer);
      loadTimer = window.setTimeout(load, 2000);
    } finally {
      inflight = null;
    }
  })();
  return inflight;
}

const onHash = () => ui.syncRoute();

// 导入文件 by dropping: files dragged anywhere over the workbench (a project folder group under the pointer is where
// they go). Every file drag is taken here, so the desktop window never navigates to a dropped file.
const canDrop = () => app.ready && !showWizard.value && !ui.importFiles;
const hasFiles = (/** @type {DragEvent} */ ev) => Boolean(ev.dataTransfer && [...ev.dataTransfer.types].includes('Files'));
const projectAt = (/** @type {EventTarget|null} */ el) => /** @type {HTMLElement|null} */ (el instanceof Element ? el.closest('[data-project]') : null)?.dataset.project || '';
let dragDepth = 0;
function onDragEnter(/** @type {DragEvent} */ ev) {
  if (!hasFiles(ev)) return;
  ev.preventDefault();
  dragDepth++;
  if (canDrop()) ui.dropHover = { project: projectAt(ev.target) };
}
function onDragOver(/** @type {DragEvent} */ ev) {
  if (!hasFiles(ev)) return;
  ev.preventDefault();
  if (ev.dataTransfer) ev.dataTransfer.dropEffect = canDrop() ? 'copy' : 'none';
  if (canDrop()) { const project = projectAt(ev.target); if (ui.dropHover?.project !== project) ui.dropHover = { project }; }
}
function onDragLeave(/** @type {DragEvent} */ ev) {
  if (!hasFiles(ev)) return;
  dragDepth = Math.max(0, dragDepth - 1);
  if (!dragDepth) ui.dropHover = null;
}
function onDrop(/** @type {DragEvent} */ ev) {
  if (!hasFiles(ev)) return;
  ev.preventDefault();
  dragDepth = 0;
  ui.dropHover = null;
  const files = [...(ev.dataTransfer?.files || [])];
  if (files.length && canDrop()) ui.importFiles = { files, folder: projectAt(ev.target) };
}

onMounted(() => {
  window.addEventListener('hashchange', onHash);
  window.addEventListener('dragenter', onDragEnter);
  window.addEventListener('dragover', onDragOver);
  window.addEventListener('dragleave', onDragLeave);
  window.addEventListener('drop', onDrop);
  ui.syncRoute();
  load();
  stopEvents = connectEvents({
    onUp() {
      if (wasDown || !app.ready) { wasDown = false; load(); }
      else app.online = true;
    },
    onDown() { wasDown = true; app.online = false; },
    onStatus: refreshSoon,
    onTarget(d) {
      refreshSoon();
      // a tavern (dis)connecting changes detection results (running / connected pills)
      if (app.detect) app.refreshTaverns();
      if (d && d.connected === false && d.target) ui.toast(app.targetName(d.target) + ' 已断开', 'plug');
    }
  });
});
onBeforeUnmount(() => {
  window.removeEventListener('hashchange', onHash);
  window.removeEventListener('dragenter', onDragEnter);
  window.removeEventListener('dragover', onDragOver);
  window.removeEventListener('dragleave', onDragLeave);
  window.removeEventListener('drop', onDrop);
  if (stopEvents) stopEvents();
});
</script>

<template>
  <div v-if="!app.ready" class="boot">
    <div class="boot-mark brand-mark"><Icon name="wine" /></div>
  </div>

  <Wizard v-else-if="showWizard" />

  <div
    v-else
    class="app"
    :class="{
      'inspector-off': !hasInspector || !ui.inspector,
      'inspector-drawer': hasInspector && ui.inspectorDrawer,
      'side-off': !ui.side || ui.route.name === 'workshop'
    }"
  >
    <div class="workbench">
      <ActivityBar />
      <SidePanel />
      <main class="main">
        <TabBar :has-inspector="hasInspector" />
        <div id="editor" class="editor">
          <component :is="screen" :key="ui.route.key" />
        </div>
      </main>
      <Inspector v-if="hasInspector" :path="ui.route.arg" />
    </div>
    <StatusBar />
    <Shortcuts />
  </div>

  <div v-if="app.ready && hasInspector && ui.inspectorDrawer" class="drawer-scrim insp-scrim" @click="ui.inspectorDrawer = false" />

  <div v-if="!app.online && (app.ready || bootFailed)" class="offline-overlay" role="alertdialog" aria-live="assertive">
    <div class="offline-card">
      <Icon name="spin" size="lg" />
      <div>
        <b>无法连接 TavernCellar，正在重试…</b>
        <div class="faint">请确认伴侣程序仍在运行（127.0.0.1:{{ app.port }}）。</div>
      </div>
    </div>
  </div>

    <RemoveDialog v-if="app.ready && ui.removeAsk && app.item(ui.removeAsk)" :key="ui.removeAsk" :path="ui.removeAsk" />
    <MoveDialog v-if="app.ready && ui.moveAsk && app.item(ui.moveAsk)" :key="ui.moveAsk" :path="ui.moveAsk" />
    <RenameDialog v-if="app.ready && ui.renameAsk && app.item(ui.renameAsk)" :key="ui.renameAsk" :path="ui.renameAsk" />
    <ImportDialog v-if="app.ready && ui.importAsk" />
    <ImportFilesDialog v-if="app.ready && ui.importFiles" />
    <div v-if="ui.dropHover" class="drop-overlay" aria-hidden="true">
      <div class="drop-card">
        <Icon name="download" size="lg" />
        <b>松开以导入到{{ ui.dropHover.project ? '项目「' + ui.dropHover.project + '」' : '工作区' }}</b>
        <span class="faint">角色卡 PNG / JSON、世界书、预设、正则脚本；拖到左侧的项目文件夹上可直接放进该项目</span>
      </div>
    </div>
    <ChangesDialog v-if="app.ready && ui.changesAsk && app.item(ui.changesAsk.path)" :key="ui.changesAsk.path + '|' + ui.changesAsk.target" :path="ui.changesAsk.path" :target="ui.changesAsk.target" />
  <Toasts />
</template>

<script>
import Icon from './components/Icon.vue';
export default { components: { Icon } };
</script>
