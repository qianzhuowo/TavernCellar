// Read-only static files from a local SillyTavern's public/ folder, for the interface preview's chat surface
// (docs/ui-preview.md §4.2). The surface links the tavern's own style.css so its @import and url() resolve as in the
// tavern. Only stylesheet, font and image files are served; they are the tavern's public web files, so no session is
// needed, and the surface runs in an opaque origin, so fonts need Access-Control-Allow-Origin.
import { readFile } from 'node:fs/promises';
import { extname, resolve, sep } from 'node:path';
import { resolveLocations } from './taverns/locations.js';

export const TAVERN_ASSETS_PATH = '/tavern-assets/';

const TYPES = {
  '.css': 'text/css; charset=utf-8',
  '.woff2': 'font/woff2', '.woff': 'font/woff', '.ttf': 'font/ttf', '.otf': 'font/otf',
  '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp', '.gif': 'image/gif',
  '.svg': 'image/svg+xml', '.ico': 'image/x-icon',
};

/** URL base under which a location's public/ folder is served, e.g. `/tavern-assets/st-0/`. */
export const tavernAssetsBase = (/** @type {string} */ key) => `${TAVERN_ASSETS_PATH}${key.replace(':', '-')}/`;

/**
 * Serves `/tavern-assets/<host>-<index>/<path>`. Returns false when the path is not under TAVERN_ASSETS_PATH.
 * @param {any[]} locations config.locations
 */
export async function serveTavernAssets(req, res, pathname, locations) {
  if (!pathname.startsWith(TAVERN_ASSETS_PATH)) return false;
  const fail = (status) => { res.writeHead(status, { 'Content-Type': 'text/plain; charset=utf-8' }); res.end(); return true; };
  if (req.method !== 'GET' && req.method !== 'HEAD') return fail(405);
  const rest = pathname.slice(TAVERN_ASSETS_PATH.length);
  const slash = rest.indexOf('/');
  if (slash < 0) return fail(404);
  const key = rest.slice(0, slash).replace('-', ':');
  let rel;
  try { rel = decodeURIComponent(rest.slice(slash + 1)); } catch { return fail(400); }
  const type = TYPES[extname(rel).toLowerCase()];
  if (!type || rel.includes('\0')) return fail(404);
  const loc = (await resolveLocations(locations ?? [])).find((l) => l.key === key && l.host === 'st' && l.installDir && !l.error);
  if (!loc) return fail(404);
  const root = resolve(loc.installDir, 'public');
  const file = resolve(root, rel);
  if (!file.startsWith(root + sep)) return fail(400);
  let body;
  try {
    body = await readFile(file);
  } catch (error) {
    if (error.code === 'ENOENT' || error.code === 'EISDIR') return fail(404);
    throw error;
  }
  res.writeHead(200, {
    'Content-Type': type,
    'Cache-Control': 'no-cache',
    'X-Content-Type-Options': 'nosniff',
    'Access-Control-Allow-Origin': '*',
  });
  res.end(req.method === 'HEAD' ? undefined : body);
  return true;
}
