/**
 * Reading tavern files dropped into Studio (导入文件, docs/studio-design.md §4.10): a character card (.png / .json), a
 * lorebook, a preset or regex scripts as the tavern exports them, turned into the data an item of that kind holds
 * (the same shape `item.get` returns). Only reading and recognising happens here; the engine creates the items.
 * The rules follow the tavern's own importers (ST src/endpoints/characters.js importFromPng / importFromJson /
 * readFromV2, public/scripts/extensions/regex/index.js), so an imported item is what importing in the tavern gives.
 */
import { randomUUID } from 'node:crypto';
import { PRESET_APIS, ProtocolError, ERR, withoutHostFields } from '../../shared/protocol.js';
import { newCharacter } from './defaults.js';
import { imageOnly, readCardText } from './taverns/png.js';

/** Largest file accepted, in bytes (a card PNG with a big embedded lorebook can be several MB; base64 of it must fit one request). */
export const IMPORT_MAX_BYTES = 20 * 1024 * 1024;

/** What Studio calls each kind. */
export const KIND_TITLE = Object.freeze({ character: '角色卡', lorebook: '世界书', regex: '正则', preset: '预设' });

/** Preset types by the keys their files have (the tavern's default presets of each type, default/content/presets). */
const PRESET_RULES = [
    ['openai', p => 'prompts' in p || 'prompt_order' in p || 'chat_completion_source' in p || 'openai_max_context' in p],
    ['instruct', p => 'input_sequence' in p && 'output_sequence' in p],
    ['context', p => typeof p.story_string === 'string'],
    ['reasoning', p => 'prefix' in p && 'suffix' in p && 'separator' in p && !('temperature' in p)],
    ['sysprompt', p => typeof p.content === 'string' && Object.keys(p).every(k => ['name', 'content', 'post_history'].includes(k))],
    ['novel', p => 'tail_free_sampling' in p || 'phrase_rep_pen' in p || 'repetition_penalty_frequency' in p],
    ['textgenerationwebui', p => 'temperature_last' in p || 'dry_multiplier' in p || 'rep_pen_decay' in p || 'freq_pen' in p],
    ['kobold', p => 'rep_pen' in p && 'sampler_order' in p],
];

const isObject = v => v !== null && typeof v === 'object' && !Array.isArray(v);
const isRegexScript = v => isObject(v) && typeof v.findRegex === 'string' && 'scriptName' in v;
const baseName = file => String(file ?? '').split(/[\\/]/).pop().replace(/\.[^.]+$/, '').trim();

/** The preset type (apiId) a preset file looks like, or null when it is not clear. */
export function presetTypeOf(preset) {
    return PRESET_RULES.find(([, test]) => test(preset))?.[0] ?? null;
}

/**
 * A card as the tavern stores it after importing `card` (V2 / V3: readFromV2 fills the V1 fields from `data`; V1: the
 * fields moved into a V3 card): private fields reset (fav, chat), no `json_data`, `avatar: 'none'` like a new card.
 */
export function importedCharacter(card) {
    if (card.spec !== undefined && isObject(card.data)) {
        const out = structuredClone(withoutHostFields(card));
        delete out.json_data;
        const d = out.data;
        d.extensions = isObject(d.extensions) ? d.extensions : {};
        d.extensions.fav = false;
        for (const key of ['name', 'description', 'personality', 'scenario', 'first_mes', 'mes_example', 'tags']) {
            if (d[key] !== undefined) out[key] = structuredClone(d[key]);
        }
        out.talkativeness = d.extensions.talkativeness ?? 0.5;
        out.fav = false;
        out.avatar = 'none';
        out.create_date = new Date().toISOString();
        return out;
    }
    const name = String(card.name);
    const out = newCharacter(name);
    const text = key => (typeof card[key] === 'string' ? card[key] : '');
    for (const key of ['description', 'personality', 'scenario', 'first_mes', 'mes_example']) {
        out[key] = text(key);
        out.data[key] = text(key);
    }
    const notes = card.creatorcomment ?? card.creator_notes;
    out.creatorcomment = typeof notes === 'string' ? notes.replace("Creator's notes go here.", '') : '';
    out.data.creator_notes = out.creatorcomment;
    if (typeof card.creator === 'string') out.data.creator = card.creator;
    if (Array.isArray(card.tags)) { out.tags = [...card.tags]; out.data.tags = [...card.tags]; }
    if (card.talkativeness !== undefined) { out.talkativeness = card.talkativeness; out.data.extensions.talkativeness = card.talkativeness; }
    return out;
}

function parseJson(text, file) {
    try {
        return JSON.parse(text.replace(/^\uFEFF/, ''));
    } catch (error) {
        throw new ProtocolError(ERR.BAD_REQUEST, `${file} 不是有效的 JSON：${error.message}`);
    }
}

/** Character card JSON, as the tavern recognises it: a spec field, or a V1 card (a name and card fields). */
function isCard(json) {
    if (!isObject(json)) return false;
    if (typeof json.spec === 'string' && json.spec.startsWith('chara_card')) return true;
    return typeof json.name === 'string' && ['first_mes', 'description', 'personality', 'mes_example', 'scenario'].some(k => typeof json[k] === 'string');
}

/**
 * Reads one dropped file. `kind` / `apiId` override what the content suggests (Studio's dialog lets the user pick a
 * preset type the file does not make clear). Returns
 *   { kind, name, data, apiId?, image?, count? }   character / lorebook / preset: `name` the item's name
 *                                                  (card name, else the file name), `image` a card PNG's picture
 *   { kind: 'regex', scripts, count }              scripts to add to the global regex list (new ids, like the tavern)
 * Throws bad_request with a message for the user when the file is not one of these.
 */
export function readImportFile({ name: file, content, kind: wantKind, apiId: wantApi } = {}) {
    if (typeof file !== 'string' || !file.trim()) throw new ProtocolError(ERR.BAD_REQUEST, '缺少文件名');
    if (typeof content !== 'string' || !content) throw new ProtocolError(ERR.BAD_REQUEST, `${file} 是空文件`);
    const bytes = Buffer.from(content, 'base64');
    if (bytes.length > IMPORT_MAX_BYTES) throw new ProtocolError(ERR.BAD_REQUEST, `${file} 超过 ${IMPORT_MAX_BYTES / 1024 / 1024}MB`);
    const ext = (/\.([^.\\/]+)$/.exec(file)?.[1] ?? '').toLowerCase();
    const isPng = bytes.length > 8 && bytes.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
    if (isPng) {
        let card;
        try {
            card = parseJson(readCardText(bytes), file);
        } catch (error) {
            throw new ProtocolError(ERR.BAD_REQUEST, `${file} 里没有角色卡数据（${error.message}）`);
        }
        if (!isCard(card)) throw new ProtocolError(ERR.BAD_REQUEST, `${file} 里的数据不是角色卡`);
        const data = importedCharacter(card);
        return { kind: 'character', name: characterName(data, file), data, image: imageOnly(bytes).toString('base64') };
    }
    if (ext !== 'json') throw new ProtocolError(ERR.BAD_REQUEST, `${file}：不支持的文件类型（可导入 .png 角色卡和 .json 文件）`);
    const json = parseJson(bytes.toString('utf8'), file);
    const kind = wantKind || guessKind(json);
    if (!kind) throw new ProtocolError(ERR.BAD_REQUEST, `${file}：认不出是角色卡、世界书、预设还是正则`);
    if (kind === 'regex') {
        const list = Array.isArray(json) ? json : [json];
        if (!list.length || !list.every(isRegexScript)) throw new ProtocolError(ERR.BAD_REQUEST, `${file} 不是酒馆导出的正则脚本`);
        const scripts = list.map(s => ({ ...structuredClone(s), id: randomUUID() }));
        return { kind, scripts, count: scripts.length };
    }
    if (!isObject(json)) throw new ProtocolError(ERR.BAD_REQUEST, `${file} 不是${KIND_TITLE[kind] ?? kind}`);
    if (kind === 'character') {
        if (!isCard(json)) throw new ProtocolError(ERR.BAD_REQUEST, `${file} 不是角色卡`);
        const data = importedCharacter(json);
        return { kind, name: characterName(data, file), data };
    }
    if (kind === 'lorebook') {
        if (!isObject(json.entries)) {
            const hint = Array.isArray(json.entries) ? '（条目是数组：这是角色卡内嵌世界书或其他软件的格式，请先在酒馆里导入）' : '';
            throw new ProtocolError(ERR.BAD_REQUEST, `${file} 不是酒馆格式的世界书${hint}`);
        }
        return { kind, name: baseName(file), data: json, count: Object.keys(json.entries).length };
    }
    if (kind === 'preset') {
        const apiId = wantApi || presetTypeOf(json);
        if (!apiId) throw new ProtocolError(ERR.BAD_REQUEST, `${file}：看不出是哪种预设，请选择类型`, { needsType: true });
        if (!Object.hasOwn(PRESET_APIS, apiId)) throw new ProtocolError(ERR.BAD_REQUEST, `未知的预设类型：${apiId}`);
        const name = baseName(file) || (typeof json.name === 'string' ? json.name : '');
        return { kind, name, apiId, data: json };
    }
    throw new ProtocolError(ERR.BAD_REQUEST, `未知的类型：${kind}`);
}

/** Kind a JSON file looks like (regex, character, lorebook, preset), or null. */
export function guessKind(json) {
    if (Array.isArray(json)) return json.length && json.every(isRegexScript) ? 'regex' : null;
    if (!isObject(json)) return null;
    if (isRegexScript(json)) return 'regex';
    if (isCard(json)) return 'character';
    if ('entries' in json && !('prompts' in json)) return 'lorebook';
    return presetTypeOf(json) ? 'preset' : null;
}

function characterName(data, file) {
    const name = String(data.data?.name ?? data.name ?? '').trim();
    return name || baseName(file);
}
