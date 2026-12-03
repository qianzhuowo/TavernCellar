// Tavern stylesheet for Studio's interface preview (docs/ui-preview.md §4.2): which local SillyTavern's public/ the
// chat surface links (served read-only by tavern-assets.js, so style.css's @import and url() resolve as in the
// tavern), plus the user's custom CSS and theme settings (power_user) the tavern applies at runtime.
// tt bundles its frontend inside the app, so only SillyTavern installs are a source.
import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { resolveLocations } from './taverns/locations.js';
import { tavernAssetsBase } from './tavern-assets.js';

/**
 * @param {any[]} locations config.locations
 * @returns {Promise<{ source: null } | { source: string, base: string, coreCss: string[], customCss: string, power: object|null, extensionCss: string[], renderers: ('jsr'|'lwb')[] }>}
 *   source null = no local SillyTavern found (Studio shows its minimal shell and says so).
 *   coreCss: stylesheets index.html links; power: settings.json power_user (null when the user folder has no settings.json yet); extensionCss: stylesheets
 *   of enabled extensions (theme extensions restyle the chat through them); renderers: the frame renderers enabled
 *   in this tavern.
 */
export async function readRenderShell(locations) {
  for (const loc of await resolveLocations(locations ?? [])) {
    if (loc.host !== 'st' || !loc.installDir || loc.error) continue;
    let settings = null;
    if (loc.userDir) {
      try {
        settings = JSON.parse(await readFile(join(loc.userDir, 'settings.json'), 'utf8'));
      } catch (error) {
        if (error.code !== 'ENOENT') throw new Error(`读取 ${loc.label || loc.installDir} 的 settings.json 失败：${error.message}`);
      }
    }
    const power = settings?.power_user ?? null;
    const extensionSettings = settings?.extension_settings ?? null;
    const extensions = await listExtensions(loc.installDir, extensionSettings?.disabledExtensions);
    return {
      source: loc.label || loc.installDir,
      base: tavernAssetsBase(loc.key),
      coreCss: await pageStylesheets(loc.installDir),
      customCss: String(power?.custom_css ?? ''),
      power,
      extensionCss: extensions.flatMap((e) => (e.css ? [e.css] : [])),
      renderers: activeRenderers(extensions, extensionSettings),
    };
  }
  return { source: null };
}

/**
 * Stylesheets the tavern page links, in order, as paths relative to public/ (style.css alone misses e.g.
 * css/mobile-styles.css, which carries the narrow-screen layout).
 */
async function pageStylesheets(installDir) {
  const html = await readFile(join(installDir, 'public', 'index.html'), 'utf8');
  const out = [];
  for (const [tag] of html.matchAll(/<link\b[^>]*>/gi)) {
    if (!/\brel\s*=\s*["']?stylesheet/i.test(tag)) continue;
    const href = /\bhref\s*=\s*["']([^"']+)["']/i.exec(tag)?.[1];
    if (href && !/^[a-z]+:|^\/\//i.test(href)) out.push(href.replace(/^\.?\//, ''));
  }
  if (!out.includes('style.css')) throw new Error(`${installDir} 的 index.html 里没有找到 style.css`);
  return out;
}

/**
 * Enabled extensions with their stylesheet (manifest `css`, which the tavern links for every enabled extension), as
 * paths relative to public/.
 * @returns {Promise<{ name: string, css: string|null }[]>} name as in disabledExtensions (`third-party/<dir>` or `<dir>`)
 */
async function listExtensions(installDir, disabled) {
  const off = new Set(Array.isArray(disabled) ? disabled : []);
  const out = [];
  for (const group of ['', 'third-party/']) {
    const dir = join(installDir, 'public', 'scripts', 'extensions', group);
    let names;
    try { names = await readdir(dir, { withFileTypes: true }); } catch (error) { if (error.code === 'ENOENT') continue; throw error; }
    for (const d of names) {
      if (!d.isDirectory() || (group === '' && d.name === 'third-party')) continue;
      const name = group + d.name;
      if (off.has(name)) continue;
      let manifest;
      // Browsers drop a UTF-8 BOM when the tavern fetches the manifest; do the same.
      try { manifest = JSON.parse((await readFile(join(dir, d.name, 'manifest.json'), 'utf8')).replace(/^\uFEFF/, '')); } catch (error) { if (error.code === 'ENOENT') continue; throw new Error(`读取扩展 ${name} 的 manifest.json 失败：${error.message}`); }
      const css = typeof manifest?.css === 'string' && manifest.css ? `scripts/extensions/${name}/${manifest.css}` : null;
      out.push({ name, css });
    }
  }
  return out;
}

/**
 * Which renderers turn code blocks into frames in this tavern, from their own switches: 酒馆助手
 * `tavern_helper.render.enabled` (default true), 小白X `LittleWhiteBox.enabled` and `.renderEnabled` (default true).
 * @returns {('jsr'|'lwb')[]}
 */
function activeRenderers(extensions, settings) {
  const has = (dir) => extensions.some((e) => e.name === `third-party/${dir}`);
  const s = settings || {};
  const out = [];
  if (has('JS-Slash-Runner') && s.tavern_helper?.render?.enabled !== false) out.push('jsr');
  if (has('LittleWhiteBox') && s.LittleWhiteBox?.enabled !== false && s.LittleWhiteBox?.renderEnabled !== false) out.push('lwb');
  return /** @type {('jsr'|'lwb')[]} */ (out);
}
