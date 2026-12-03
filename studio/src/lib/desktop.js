// Native helpers exposed by the desktop shell's preload (window.cellarDesktop).
// In a plain browser they are absent: pickers fall back to text input, open buttons become 「复制路径」.

/** @returns {{pickDirectory?: () => Promise<string|null>, showInFolder?: (p: string) => any, openInEditor?: (p: string) => any} | null} */
const native = () => /** @type {any} */ (window).cellarDesktop || null;

export const desktop = {
  get available() { return !!native(); },
  /** @returns {Promise<string|null>} */
  async pickDirectory() { const n = native(); return n && n.pickDirectory ? n.pickDirectory() : null; },
  /** Selects the path in the system file manager. @param {string} p @returns {Promise<boolean>} false = not done */
  showInFolder(p) { return callNative('showInFolder', p); },
  /** Opens the file / folder with the system default app. @param {string} p @returns {Promise<boolean>} */
  openInEditor(p) { return callNative('openInEditor', p); },
  /** Chromium DevTools for the Studio window; absent in a browser (use its own F12). */
  get devtools() { const n = native(); return !!(n && n.openDevTools); },
  openDevTools() { const n = native(); return n && n.openDevTools ? n.openDevTools() : Promise.resolve(false); },
  /** Own window for the high-fidelity preview; absent in a browser (the preview then opens in a tab). */
  get renderHostWindow() { const n = native(); return !!(n && n.openRenderHost); },
  /** Resolves when the preview window closes. */
  openRenderHost(/** @type {string} */ url, /** @type {number} */ w, /** @type {number} */ h) { return native().openRenderHost(url, w, h); },
  /** Copies a screenshot of the preview window to the clipboard. @returns {Promise<boolean>} */
  captureRenderHost() { const n = native(); return n && n.captureRenderHost ? n.captureRenderHost() : Promise.resolve(false); }
};

/**
 * App updates through the desktop shell (published GitHub releases only; docs/studio-design.md §4.6).
 * Absent in a plain browser and in shells older than the update support.
 */
export const updater = {
  get available() { const n = native(); return !!(n && n.checkUpdate); },
  /** @returns {Promise<any>} {current, mode, page, latest, newer, canInstall, downloaded} or {error, current, mode, page} */
  check() { return native().checkUpdate(); },
  /** @returns {Promise<{version?: string, error?: string}>} */
  download() { return native().downloadUpdate(); },
  /** Closes the app, installs the downloaded update and restarts. */
  install() { return native().installUpdate(); },
  /** @param {(p: {percent: number}) => void} cb @returns {() => void} */
  onProgress(cb) { const n = native(); return n && n.onUpdateProgress ? n.onUpdateProgress(cb) : () => {}; }
};

/** The shell answers false when it refused or the OS could not open the path; a missing helper counts as false. */
async function callNative(/** @type {'showInFolder'|'openInEditor'} */ name, /** @type {string} */ p) {
  const n = native();
  if (!n || typeof n[name] !== 'function') return false;
  try { return (await n[name](p)) !== false; } catch (e) { return false; }
}

/**
 * Runs a native open action and never fails silently: on failure the path is copied and the user is told so.
 * @param {'showInFolder'|'openInEditor'} name @param {string} p @param {(msg: string, icon?: string) => void} toast
 */
export async function openNative(name, p, toast) {
  if (await callNative(name, p)) return true;
  const copied = await copyText(p);
  toast(copied ? `无法打开「${baseName(p)}」，已复制路径` : `无法打开「${baseName(p)}」：${p}`, 'alert');
  return false;
}

/**
 * Opens a workspace folder in the external editor chosen in settings: 'vscode' uses VS Code's vscode://file/ link
 * (VS Code handles it; nothing is executed by Studio), 'system' the default app of the desktop shell.
 * @param {string} p absolute path @param {string} editor @param {(msg: string, icon?: string) => void} toast
 */
export async function openExternalEditor(p, editor, toast) {
  if (editor !== 'vscode') return openNative('openInEditor', p, toast);
  const url = 'vscode://file/' + p.replace(/\\/g, '/').split('/').map(encodeURIComponent).join('/').replace(/^([A-Za-z])%3A/, '$1:');
  window.open(url, '_blank');
  return true;
}

/** @param {string} text @returns {Promise<boolean>} */
export async function copyText(text) {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch (e) {
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.style.position = 'fixed';
    ta.style.opacity = '0';
    document.body.appendChild(ta);
    ta.select();
    let ok = false;
    try { ok = document.execCommand('copy'); } catch (e2) { ok = false; }
    ta.remove();
    return ok;
  }
}

/** Copies a path and says what happened; when the clipboard is unavailable the toast shows the path itself. */
export async function copyPathToast(/** @type {string} */ p, /** @type {(msg: string, icon?: string) => void} */ toast) {
  const ok = await copyText(p);
  toast(ok ? '已复制路径' : `无法写入剪贴板，请手动复制：${p}`, ok ? 'copy' : 'alert');
  return ok;
}

/** Absolute path of a workspace item (workspace is a native path, item path uses '/'). */
export function joinPath(/** @type {string} */ root, /** @type {string} */ rel) {
  if (!root) return rel;
  const sep = root.includes('\\') ? '\\' : '/';
  return root.replace(/[\\/]+$/, '') + sep + rel.split('/').join(sep);
}

/** Last path segment, for showing a folder name. */
export function baseName(/** @type {string} */ p) {
  return String(p || '').replace(/[\\/]+$/, '').split(/[\\/]/).pop() || '';
}
