// Tavern regex semantics, ported from SillyTavern 1.15.0 so Studio's previews run scripts the way the tavern does.
// Sources: public/scripts/extensions/regex/engine.js (getRegexedString 334-381, runRegexScript 391-448,
// filterString 457-465, sanitizeRegexMacro 304-324) and public/scripts/utils.js (regexFromString).
// Zero dependencies: shared by Studio (regex editor, render pipeline) and the companion (POST /api/regex/test).

/** Where a script applies (ST `regex_placement`; 0 = deprecated MD display, 4 = legacy sendAs). */
export const PLACEMENT = Object.freeze({ USER_INPUT: 1, AI_OUTPUT: 2, SLASH_COMMAND: 3, WORLD_INFO: 5, REASONING: 6 });

/** How macros are substituted into `findRegex` (ST `substitute_find_regex`). */
const SUBSTITUTE = Object.freeze({ NONE: 0, RAW: 1, ESCAPED: 2 });

/**
 * ST's parser, kept verbatim in behaviour: `/body/flags` → RegExp(body, flags); anything else becomes a RegExp of the
 * whole text *without flags* (so a bare pattern replaces only its first match). Invalid input → undefined.
 * @param {string} input
 * @returns {RegExp|undefined}
 */
export function regexFromString(input) {
  try {
    const m = input.match(/(\/?)(.+)\1([a-z]*)/i);
    if (m[3] && !/^(?!.*?(.).*?\1)[gmixXsuUAJ]+$/.test(m[3])) return RegExp(input);
    return new RegExp(m[2], m[3]);
  } catch {
    return undefined;
  }
}

/**
 * @typedef {{ char?: string, user?: string, random?: () => number }} MacroContext
 * `random` defaults to Math.random; tests pass a fixed sequence.
 */

/**
 * The macro subset the preview expands: {{char}} {{user}} {{newline}} {{random}} {{roll}}.
 * Everything else stays as written (see `unexpandedMacros`), never guessed.
 * @param {string} text
 * @param {MacroContext} ctx
 * @param {(value: string) => string} [post] applied to each substituted value (ESCAPED find-regex mode)
 */
export function substituteMacros(text, ctx = {}, post = (v) => v) {
  if (!text || !text.includes('{{')) return text;
  const rnd = ctx.random || Math.random;
  return text.replace(/\{\{([^{}]*)\}\}/g, (whole, inner) => {
    const body = String(inner);
    const name = body.trim().toLowerCase();
    if (name === 'char') return post(ctx.char ?? '');
    if (name === 'user') return post(ctx.user ?? '');
    if (name === 'newline') return post('\n');
    const random = /^random\s*(::|:)([\s\S]*)$/i.exec(body.trim());
    if (random) {
      const list = random[1] === '::' ? random[2].split('::') : random[2].split(',');
      return post(list.length ? list[Math.floor(rnd() * list.length)] : '');
    }
    const roll = /^roll[\s:]+\s*(\d*)d(\d+)\s*([+-]\s*\d+)?$/i.exec(body.trim());
    if (roll) {
      const count = Number(roll[1] || 1), sides = Number(roll[2]);
      let sum = Number((roll[3] || '0').replace(/\s/g, ''));
      for (let i = 0; i < count; i++) sum += 1 + Math.floor(rnd() * sides);
      return post(String(sum));
    }
    return whole;
  });
}

/** Macros left in `text` that the preview does not expand (shown to the author instead of a silent guess). */
export function unexpandedMacros(text) {
  const left = new Set();
  for (const m of String(text || '').matchAll(/\{\{([^{}]*)\}\}/g)) left.add(m[0]);
  return [...left];
}

function sanitizeRegexMacro(x) {
  return x.replaceAll(/[\n\r\t\v\f\0.^$*+?{}[\]\\/|()]/gs, (s) => ({ '\n': '\\n', '\r': '\\r', '\t': '\\t', '\v': '\\v', '\f': '\\f', '\0': '\\0' })[s] || '\\' + s);
}

/**
 * Compile a script's find pattern the way ST does. `error` explains why ST would skip the script (it does so silently).
 * @param {any} script
 * @param {MacroContext} [ctx]
 * @returns {{ regex: RegExp|null, source: string, error: string }}
 */
export function compileFind(script, ctx = {}) {
  const raw = String(script?.findRegex ?? '');
  let source = raw;
  const mode = Number(script?.substituteRegex ?? 0);
  if (mode === SUBSTITUTE.RAW) source = substituteMacros(raw, ctx);
  else if (mode === SUBSTITUTE.ESCAPED) source = substituteMacros(raw, ctx, sanitizeRegexMacro);
  if (!source) return { regex: null, source, error: '查找表达式为空' };
  const regex = regexFromString(source) || null;
  if (!regex) {
    let detail = '';
    try { new RegExp(source); } catch (e) { detail = String(/** @type {any} */ (e).message || e); }
    return { regex: null, source, error: `表达式无效，酒馆会跳过这条脚本${detail ? '：' + detail : ''}` };
  }
  return { regex, source, error: '' };
}

/**
 * ST runRegexScript: replace, filling `{{match}}`/`$n`/`$<name>` (missing group → ''), trimming each inserted group
 * with `trimStrings`, then expanding macros over the whole replacement.
 * @param {any} script
 * @param {string} raw
 * @param {MacroContext} [ctx]
 */
export function runRegexScript(script, raw, ctx = {}) {
  if (!script || script.disabled || !script.findRegex || !raw) return raw;
  const { regex } = compileFind(script, ctx);
  if (!regex) return raw;
  if (regex.global || regex.sticky) regex.lastIndex = 0;
  const trims = Array.isArray(script.trimStrings) ? script.trimStrings : [];
  return raw.replace(regex, function () {
    const args = [...arguments];
    const replaceString = String(script.replaceString ?? '').replace(/{{match}}/gi, '$0');
    const withGroups = replaceString.replaceAll(/\$(\d+)|\$<([^>]+)>/g, (_, num, groupName) => {
      let match;
      if (num) match = args[Number(num)];
      else if (groupName) {
        const groups = args[args.length - 1];
        match = groups && typeof groups === 'object' && groups[groupName];
      }
      if (!match) return '';
      let out = match;
      for (const t of trims) out = out.replaceAll(substituteMacros(t, ctx), '');
      return out;
    });
    return substituteMacros(withGroups, ctx);
  });
}

/**
 * ST getRegexedString over an explicit, already ordered script list (global → preset → character, enabled sources only).
 * @param {string} raw
 * @param {number} placement
 * @param {any[]} scripts
 * @param {{ isMarkdown?: boolean, isPrompt?: boolean, isEdit?: boolean, depth?: number }} [opts]
 * @param {MacroContext} [ctx]
 */
export function getRegexedString(raw, placement, scripts, opts = {}, ctx = {}) {
  if (typeof raw !== 'string' || !raw || placement === undefined) return typeof raw === 'string' ? raw : '';
  const { isMarkdown, isPrompt, isEdit, depth } = opts;
  let out = raw;
  for (const s of scripts || []) {
    if (!s || s.disabled) continue;
    const applies = (s.markdownOnly && isMarkdown) || (s.promptOnly && isPrompt) || (!s.markdownOnly && !s.promptOnly && !isMarkdown && !isPrompt);
    if (!applies) continue;
    if (isEdit && !s.runOnEdit) continue;
    if (typeof depth === 'number') {
      if (isDepth(s.minDepth) && s.minDepth >= -1 && depth < s.minDepth) continue;
      if (isDepth(s.maxDepth) && s.maxDepth >= 0 && depth > s.maxDepth) continue;
    }
    if (Array.isArray(s.placement) && s.placement.includes(placement)) out = runRegexScript(s, out, ctx);
  }
  return out;
}

const isDepth = (/** @type {any} */ v) => v !== null && v !== undefined && v !== '' && !Number.isNaN(Number(v));

/**
 * The three moments a message meets regex scripts:
 * - stored: rewritten into the chat file when the message arrives (neither "only" flag);
 * - display: what the message shows, run on the stored text (markdownOnly scripts), then rendered;
 * - prompt: what is sent to the model, also from the stored text (promptOnly scripts).
 * @param {string} raw
 * @param {any[]} scripts
 * @param {{ placement?: number, depth?: number }} [opts] placement defaults to AI output; depth 0 = latest message
 * @param {MacroContext} [ctx]
 */
export function regexStages(raw, scripts, opts = {}, ctx = {}) {
  const placement = opts.placement ?? PLACEMENT.AI_OUTPUT;
  const depth = opts.depth;
  const stored = getRegexedString(raw, placement, scripts, { depth }, ctx);
  return {
    stored,
    display: getRegexedString(stored, placement, scripts, { isMarkdown: true, depth }, ctx),
    prompt: getRegexedString(stored, placement, scripts, { isPrompt: true, depth }, ctx),
  };
}
