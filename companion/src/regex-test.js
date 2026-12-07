/**
 * POST /api/regex/test (docs/mcp.md §5.3): runs regex scripts over a text with the tavern's semantics
 * (shared/regex.js, the same module as Studio's 「试一试」) and reports the three stages a message meets.
 */
import { ERR, ProtocolError } from '../../shared/protocol.js';
import { PLACEMENT, compileFind, regexStages, unexpandedMacros } from '../../shared/regex.js';
import { getPath } from './codec/object-path.js';
import { REGEX_PATH } from './codec/character-parts.js';

/** Scripts of a workspace item in tavern order; a card's run after the workspace's global regex (global → character). */
async function itemScripts(engine, path, withGlobal) {
    const item = engine.requireItem(path);
    const scriptsOf = async it => {
        const { data } = await engine.encodeItem(it);
        const list = it.kind === 'character' ? getPath(data, REGEX_PATH) : it.kind === 'regex' ? data.scripts : null;
        if (list === null) throw new ProtocolError(ERR.BAD_REQUEST, `${it.path} 不是角色卡或全局正则`);
        return (Array.isArray(list) ? list : []).map((script, index) => ({ script, source: `${it.path}#${index + 1}` }));
    };
    const own = await scriptsOf(item);
    const name = item.kind === 'character' ? String(getPath((await engine.encodeItem(item)).data, 'data.name') ?? '') : '';
    const global = item.kind === 'character' && withGlobal ? engine.ws.manifest.items.find(it => it.kind === 'regex') : null;
    return { name, scripts: global ? [...await scriptsOf(global), ...own] : own };
}

/**
 * @param {*} engine the sync engine
 * @param {{ path?: string, script?: object, text?: string, placement?: number, depth?: number, withGlobal?: boolean,
 *   char?: string, user?: string, only?: number }} body `script` tests one script given inline (enabled, as Studio
 *   does); `only` (1-based) tests one script of the item
 */
export async function testRegex(engine, { path, script, text, placement = PLACEMENT.AI_OUTPUT, depth = 0, withGlobal = true, char, user = 'User', only } = {}) {
    if (typeof text !== 'string') throw new ProtocolError(ERR.BAD_REQUEST, 'text must be a string');
    if (!Number.isInteger(placement)) throw new ProtocolError(ERR.BAD_REQUEST, 'placement must be an integer');
    let scripts;
    let name = '';
    if (script !== undefined) {
        if (!script || typeof script !== 'object') throw new ProtocolError(ERR.BAD_REQUEST, 'script must be an object');
        scripts = [{ script: { ...script, disabled: false }, source: '（给定的脚本）' }];
    } else if (typeof path === 'string' && path) {
        ({ name, scripts } = await itemScripts(engine, path, withGlobal));
        if (only !== undefined) {
            const one = scripts.filter(s => s.source === `${path}#${only}`);
            if (!one.length) throw new ProtocolError(ERR.NOT_FOUND, `${path} 没有第 ${only} 条正则`);
            scripts = one;
        }
    } else {
        throw new ProtocolError(ERR.BAD_REQUEST, 'path or script is required');
    }
    const ctx = { char: char ?? name, user };
    const opts = { placement, depth };
    const stages = regexStages(text, scripts.map(s => s.script), opts, ctx);
    const report = scripts.map(({ script: s, source }) => {
        const { error } = compileFind(s, ctx);
        const alone = error || s.disabled ? null : regexStages(text, [s], opts, ctx);
        const hit = alone ? Object.fromEntries(Object.entries(alone).map(([k, v]) => [k, v !== text])) : null;
        return { source, name: s.scriptName ?? '', disabled: !!s.disabled, placement: s.placement ?? [], markdownOnly: !!s.markdownOnly, promptOnly: !!s.promptOnly, error, hit };
    });
    return { stages, scripts: report, macros: unexpandedMacros(stages.stored + stages.display + stages.prompt) };
}
