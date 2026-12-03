// One high-fidelity preview session (docs/ui-preview.md §6): the local SillyTavern's own frontend shows the workspace
// card. The session holds what the preview tavern serves instead of the tavern's data: a copy of the user's settings
// pointed at the card, the card itself, and a chat. Writes the frontend makes land in the session folder, which is
// deleted when the session closes; the tavern's data folder is only ever read.
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { randomBytes } from 'node:crypto';

/** File name the card has in the preview tavern (its "avatar", which is also its id there). */
export const PREVIEW_AVATAR = 'cellar-preview.png';
/** Chat file name of the card in the preview tavern. */
const PREVIEW_CHAT = 'Cellar preview';
const LOG_LIMIT = 500;

/** SillyTavern versions whose frontend the preview tavern was checked against (§6.3). */
export const SUPPORTED_ST = /^1\.(15|19)\./;

/** The two code-block renderers, chosen by the preview's 渲染方式 rather than the extension list. */
export const RENDERER_EXTENSIONS = { lwb: 'third-party/LittleWhiteBox', jsr: 'third-party/JS-Slash-Runner' };
/** Never loaded in the preview: it would connect back to the companion from inside the preview. */
export const SELF_EXTENSION = 'third-party/TavernCellar';

/**
 * @typedef {{ kind: 'unimplemented'|'write', method: string, path: string, at: number }} HostLogEntry
 * @typedef {'none'|'lwb'|'jsr'} Renderer
 */

export class RenderSession {
  /**
   * @param {{ loc: any, stVersion: string, card: any, avatar: Buffer|null, greeting: number, userName: string, dir: string,
   *   renderer: Renderer, allowExternalMedia: boolean, disabled: string[] }} o
   *   greeting: 0 = first_mes, n = alternate_greetings[n-1]; disabled: third-party extensions not to load (besides the
   *   renderer the preview did not choose and TavernCellar itself)
   */
  constructor(o) {
    this.id = randomBytes(9).toString('base64url');
    this.token = randomBytes(18).toString('base64url');
    this.loc = o.loc;
    this.stVersion = o.stVersion;
    this.avatar = o.avatar;
    this.dir = join(o.dir, this.id);
    this.userName = o.userName;
    this.renderer = o.renderer;
    this.allowExternalMedia = o.allowExternalMedia;
    this.disabled = o.disabled;
    this.setCard(o.card, o.greeting);
    /** @type {HostLogEntry[]} */
    this.log = [];
    /** Files the frontend uploaded (/api/files/upload), served back from /user/files/. @type {Map<string, Buffer>} */
    this.files = new Map();
  }

  /**
   * Shows (another version of) the card: the chat starts empty again, so the frontend adds the chosen greeting itself,
   * with its macros and swipes, as for a new chat.
   */
  setCard(card, greeting) {
    this.character = previewCharacter(card, greeting);
    this.chat = previewChat(this.character, this.userName);
  }

  async open() { await mkdir(this.dir, { recursive: true }); }
  async close() { await rm(this.dir, { recursive: true, force: true }); }

  note(kind, method, path) {
    if (this.log.length >= LOG_LIMIT) this.log.shift();
    this.log.push({ kind, method, path, at: Date.now() });
  }

  /** A write the frontend made: kept in the session folder (for inspection), never applied anywhere. */
  async write(name, body) {
    await writeFile(join(this.dir, name), typeof body === 'string' ? body : JSON.stringify(body, null, 2));
  }

  /** `settings` of /api/settings/get: the user's settings.json, opening the card's chat with nothing connected. */
  async settingsText() {
    const settings = JSON.parse(await readFile(join(this.loc.userDir, 'settings.json'), 'utf8'));
    settings.active_character = PREVIEW_AVATAR;
    settings.active_group = null;
    settings.currentVersion = this.stVersion; // a mismatch makes the frontend auto-update extensions
    const power = (settings.power_user ??= {});
    power.auto_load_chat = true;
    power.auto_connect = false;
    power.forbid_external_media = !this.allowExternalMedia;
    const ext = (settings.extension_settings ??= {});
    // The card's own regex runs only for characters the user allowed; this one is being previewed on purpose.
    ext.character_allowed_regex = [...new Set([...(ext.character_allowed_regex ?? []), PREVIEW_AVATAR])];
    // The renderer the preview did not choose stays off, as do the extensions the user left out of the preview.
    const disabled = new Set(ext.disabledExtensions ?? []);
    for (const [renderer, name] of Object.entries(RENDERER_EXTENSIONS)) {
      if (renderer === this.renderer) disabled.delete(name);
      else disabled.add(name);
    }
    for (const name of this.disabled) disabled.add(name);
    disabled.add(SELF_EXTENSION);
    ext.disabledExtensions = [...disabled];
    return JSON.stringify(settings);
  }
}

/** The card as /api/characters/all returns it: card JSON plus the fields the server adds (characters.js). */
function previewCharacter(card, greeting) {
  const c = structuredClone(card);
  const data = (c.data ??= {});
  const greetings = [data.first_mes ?? c.first_mes ?? '', ...(data.alternate_greetings ?? [])];
  if (!Number.isInteger(greeting) || greeting < 0 || greeting >= greetings.length) throw new Error(`没有第 ${greeting} 条开场白`);
  // The chosen greeting is shown first; the others stay reachable as swipes in their order.
  const ordered = [greetings[greeting], ...greetings.filter((_, i) => i !== greeting)];
  data.first_mes = c.first_mes = ordered[0];
  data.alternate_greetings = ordered.slice(1);
  c.chat = PREVIEW_CHAT;
  const now = Date.now();
  return {
    ...c,
    avatar: PREVIEW_AVATAR,
    json_data: JSON.stringify(c),
    date_added: now,
    create_date: new Date(now).toISOString(),
    chat_size: 0,
    date_last_chat: now,
    data_size: 0,
  };
}

/**
 * The chat /api/chats/get returns: [header, ...messages]. It is empty, and the frontend adds the greeting itself (with
 * its macros and swipes) exactly as for a new chat.
 */
function previewChat(character, userName) {
  const char = character.data?.name ?? character.name ?? '';
  return [{ user_name: userName, character_name: char, create_date: character.create_date, chat_metadata: {} }];
}
