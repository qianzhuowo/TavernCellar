// Read-only tavern stylesheet for Studio's interface preview (docs/ui-preview.md §4.2): the local SillyTavern's
// public/style.css and the user's custom CSS, so a preview floor sits in the same `.mes_text` rules as in the tavern.
// tt bundles its frontend inside the app, so only SillyTavern installs are a source.
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { resolveLocations } from './taverns/locations.js';

/**
 * @param {any[]} locations config.locations
 * @returns {Promise<{ source: null } | { source: string, css: string, customCss: string }>}
 *   source null = no local SillyTavern found (Studio shows its minimal shell and says so)
 */
export async function readRenderShell(locations) {
  for (const loc of await resolveLocations(locations ?? [])) {
    if (loc.host !== 'st' || !loc.installDir) continue;
    let css;
    try {
      css = await readFile(join(loc.installDir, 'public', 'style.css'), 'utf8');
    } catch (error) {
      if (error.code === 'ENOENT') continue;
      throw error;
    }
    let customCss = '';
    if (loc.userDir) {
      try {
        const settings = JSON.parse(await readFile(join(loc.userDir, 'settings.json'), 'utf8'));
        customCss = String(settings?.power_user?.custom_css ?? '');
      } catch (error) {
        if (error.code !== 'ENOENT') throw new Error(`读取 ${loc.label || loc.installDir} 的 settings.json 失败：${error.message}`);
      }
    }
    return { source: loc.label || loc.installDir, css, customCss };
  }
  return { source: null };
}
