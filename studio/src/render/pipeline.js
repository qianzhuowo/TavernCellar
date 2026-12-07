// Message formatting as SillyTavern 1.15.0 does it for display (public/script.js messageFormatting 1644-1803),
// so Studio can show roughly what a floor looks like without a tavern. Browser-only (DOMPurify and CSSOM need a DOM).
// Differences from the tavern are deliberate and listed in docs/ui-preview.md §4.3; keep this file step-for-step with
// the source when the baseline tavern version changes.
import showdown from 'showdown';
import createDOMPurify from 'dompurify';
import { regexStages, getRegexedString, substituteMacros, unexpandedMacros, PLACEMENT } from '../../../shared/regex.js';

/**
 * @typedef {object} FormatOptions
 * @property {any[]} [scripts]          regex scripts in tavern order (global → preset → character), enabled sources only
 * @property {string} [char]            character name ({{char}}, name prefix stripping)
 * @property {string} [user]            user name ({{user}})
 * @property {'greeting'|'reply'} [kind] greeting = first message / alternate greeting (macros expanded, never rewritten
 *                                        into the chat by plain scripts); reply = a model reply as received
 * @property {number} [depth]           0 = latest message
 * @property {boolean} [autoFixMarkdown] power_user.auto_fix_generated_markdown (ST default true)
 * @property {boolean} [allowExternalMedia] inverse of forbid_external_media (ST default: forbidden)
 * @property {boolean} [allowName2Display] power_user.allow_name2_display (ST default false)
 */

/** ST's converter options (script.js reloadMarkdownProcessor 489-507); "non-markdown strings" is empty by default. */
function makeConverter() {
  const underscore = {
    type: 'output',
    regex: new RegExp('(<code(?:\\s+[^>]*)?>[\\s\\S]*?<\\/code>|<style(?:\\s+[^>]*)?>[\\s\\S]*?<\\/style>)|\\b(?<!_)_(?!_)(.*?)(?<!_)_(?!_)\\b', 'gi'),
    replace: (/** @type {string} */ match, /** @type {string} */ tag, /** @type {string} */ italic) => (tag ? match : italic ? '<em>' + italic + '</em>' : match),
  };
  return new showdown.Converter({
    emoji: true, literalMidWordUnderscores: true, parseImgDimensions: true, tables: true, underline: true,
    simpleLineBreaks: true, strikethrough: true, disableForced4SpacesIndentedSublists: true, extensions: [underscore],
  });
}

let converter = null;
let purifier = null;

/** A private DOMPurify instance with ST's message hooks (chats.js addDOMPurifyHooks 1904-2055), so Studio's own
 *  sanitizer use is unaffected. */
function getPurifier() {
  if (purifier) return purifier;
  const p = createDOMPurify(window);
  p.addHook('afterSanitizeAttributes', (node) => {
    if ('target' in node) { node.setAttribute('target', '_blank'); node.setAttribute('rel', 'noopener'); }
  });
  p.addHook('uponSanitizeAttribute', (node, data, config) => {
    if (!(/** @type {any} */ (config)).MESSAGE_SANITIZE) return;
    if (data.attrName === 'class' && data.attrValue) {
      data.attrValue = data.attrValue.split(' ').map((v) => (v.startsWith('fa-') || v.startsWith('note-') || v === 'monospace' ? v : 'custom-' + v)).join(' ');
    }
  });
  p.addHook('uponSanitizeElement', (node, _, config) => {
    const cfg = /** @type {any} */ (config);
    if (!cfg.MESSAGE_SANITIZE) return;
    if (node instanceof HTMLUnknownElement) {
      node.innerHTML = node.innerHTML.trim();
      const candidates = [];
      const walker = document.createTreeWalker(node, NodeFilter.SHOW_TEXT);
      while (walker.nextNode()) {
        const t = /** @type {Text} */ (walker.currentNode);
        if (t.data.includes('\n') && !(t.parentElement && t.parentElement.closest('pre'))) candidates.push(t);
      }
      for (const t of candidates) {
        const frag = document.createDocumentFragment();
        t.data.split('\n').forEach((part, i, all) => {
          if (part.length) frag.appendChild(document.createTextNode(part));
          if (i < all.length - 1) frag.appendChild(document.createElement('br'));
        });
        t.replaceWith(frag);
      }
    }
    if (cfg.PREVIEW_ALLOW_MEDIA || !(node instanceof Element)) return;
    if (['AUDIO', 'VIDEO', 'SOURCE', 'TRACK', 'EMBED', 'OBJECT', 'IMG'].includes(node.tagName)) {
      const external = (/** @type {string} */ url) => url.indexOf('://') > 0 || url.indexOf('//') === 0;
      const srcset = node.getAttribute('srcset');
      const blocked = [node.getAttribute('src'), node.getAttribute('data'), ...(srcset ? srcset.split(',').map((s) => s.trim().split(' ')[0]) : [])]
        .some((u) => u && external(u));
      if (blocked) { cfg.PREVIEW_BLOCKED.push(node.getAttribute('src') || node.getAttribute('data') || srcset); node.remove(); }
    }
  });
  purifier = p;
  return p;
}

/** power-user.js fixMarkdown(text, forDisplay = true). */
function fixMarkdown(text) {
  const format = /([*_]{1,2})([\s\S]*?)\1/gm;
  const matches = [];
  let m;
  while ((m = format.exec(text)) !== null) matches.push(m);
  let out = text;
  for (let i = matches.length - 1; i >= 0; i--) {
    const t = matches[i][0];
    const r = t.replace(/(\*|_)([\t \u00a0\u1680\u2000-\u200a\u202f\u205f\u3000\ufeff]+)|([\t \u00a0\u1680\u2000-\u200a\u202f\u205f\u3000\ufeff]+)(\*|_)/g, '$1$4');
    out = out.slice(0, matches[i].index) + r + out.slice(matches[i].index + t.length);
  }
  return out.split('\n').map((line) => {
    for (const ch of ['*', '"']) if (line.includes(ch) && line.split(ch).length % 2 === 0) line = line.trimEnd() + ch;
    return line;
  }).join('\n');
}

/** chats.js encodeStyleTags. */
const encodeStyleTags = (/** @type {string} */ text) => text.replaceAll(/<style>(.+?)<\/style>/gims, (_, css) => `<custom-style>${encodeURIComponent(css)}</custom-style>`);

/**
 * chats.js decodeStyleTags: prefix every selector with `.mes_text `, rename `.x` to `.custom-x`, drop @import and (when
 * media is forbidden) declarations containing `://`. ST parses with the `css` package; here the browser's CSSOM does
 * the parsing, so invalid rules are dropped instead of kept (noted in ui-preview §4.3).
 */
function decodeStyleTags(text, allowMedia) {
  const simple = (/** @type {string} */ sel) => sel.split(/\s+/).map((part) => part.replace(/\.([\w-]+)/g, (mm, cls) => (cls.startsWith('custom-') ? mm : `.custom-${cls}`))).join(' ');
  const selector = (/** @type {string} */ sel) => simple(sel.replace(/:(has|not|where|is|matches|any)\(([^)]+)\)/g, (_, p, inner) => `:${p}(${simple(inner)})`));
  const walk = (/** @type {CSSRuleList} */ rules) => {
    const out = [];
    for (const rule of Array.from(rules)) {
      if (rule instanceof CSSImportRule) continue;
      if (rule instanceof CSSStyleRule) {
        rule.selectorText = rule.selectorText.split(',').map((s) => s.trim()).filter(Boolean).map((s) => '.mes_text ' + selector(s)).join(', ');
        if (!allowMedia) for (const prop of Array.from(rule.style)) if (rule.style.getPropertyValue(prop).includes('://')) rule.style.removeProperty(prop);
        out.push(rule.cssText);
      } else if ('cssRules' in rule && !(rule instanceof CSSKeyframesRule)) {
        const inner = walk(/** @type {any} */ (rule).cssRules);
        const head = rule.cssText.slice(0, rule.cssText.indexOf('{'));
        out.push(`${head}{\n${inner.join('\n')}\n}`);
      } else out.push(rule.cssText);
    }
    return out;
  };
  return text.replaceAll(/<custom-style>(.+?)<\/custom-style>/gms, (_, enc) => {
    try {
      const sheet = new CSSStyleSheet();
      sheet.replaceSync(decodeURIComponent(enc).replaceAll(/<br\/>/g, ''));
      return `<style>${walk(sheet.cssRules).join('\n')}</style>`;
    } catch (error) {
      return `CSS ERROR: ${error}`;
    }
  });
}

/**
 * Format one message for display.
 * @param {string} mes raw message text
 * @param {FormatOptions} opts
 * @returns {{ html: string, displayText: string, macros: string[], blockedMedia: string[] }}
 *   displayText = the text after display-time regex (before Markdown); macros = macros the preview left unexpanded
 */
export function formatMessage(mes, opts = {}) {
  if (!mes) return { html: '', displayText: '', macros: [], blockedMedia: [] };
  const ctx = { char: opts.char || '', user: opts.user || 'User' };
  const scripts = opts.scripts || [];
  let text = mes;
  if (opts.kind === 'greeting') {
    text = substituteMacros(text, ctx);
    text = getRegexedString(text, PLACEMENT.AI_OUTPUT, scripts, { isMarkdown: true, depth: opts.depth }, ctx);
  } else {
    text = regexStages(text, scripts, { placement: PLACEMENT.AI_OUTPUT, depth: opts.depth }, ctx).display;
  }
  const displayText = text;
  if (opts.autoFixMarkdown !== false) text = fixMarkdown(text);

  // Quotes inside tags are protected while dialogue quotes are wrapped in <q> (script.js 1728-1767).
  text = text.replace(/<([^>]+)>/g, (_, contents) => '<' + contents.replace(/"/g, '\ufffe') + '>');
  text = text.replace(
    /<style>[\s\S]*?<\/style>|```[\s\S]*?```|~~~[\s\S]*?~~~|``[\s\S]*?``|`[\s\S]*?`|(".*?")|(\u201C.*?\u201D)|(\u00AB.*?\u00BB)|(\u300C.*?\u300D)|(\u300E.*?\u300F)|(\uFF02.*?\uFF02)/gim,
    (match, p1, p2, p3, p4, p5, p6) => {
      const q = p1 || p2 || p3 || p4 || p5 || p6;
      return q ? `<q>${q}</q>` : match;
    },
  );
  text = text.replace(/\ufffe/g, '"');
  text = text.replaceAll('\\begin{align*}', '$$').replaceAll('\\end{align*}', '$$');
  converter ||= makeConverter();
  text = converter.makeHtml(text);
  text = text.replace(/<code(.*)>[\s\S]*?<\/code>/g, (m) => m.replace(/\n/gm, '\u0000')).replace(/\u0000/g, '\n').trim();
  text = text.replace(/<code(.*)>[\s\S]*?<\/code>/g, (m) => m.replace(/&amp;/g, '&'));

  if (!opts.allowName2Display && ctx.char) text = text.replace(new RegExp(`(^|\n)${ctx.char.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}:`, 'g'), '$1');

  const blockedMedia = [];
  text = encodeStyleTags(text);
  text = /** @type {string} */ (getPurifier().sanitize(text, /** @type {any} */ ({
    RETURN_DOM: false, RETURN_DOM_FRAGMENT: false, RETURN_TRUSTED_TYPE: false, MESSAGE_SANITIZE: true,
    ADD_TAGS: ['custom-style'], PREVIEW_ALLOW_MEDIA: !!opts.allowExternalMedia, PREVIEW_BLOCKED: blockedMedia,
  })));
  text = decodeStyleTags(text, !!opts.allowExternalMedia);
  return { html: text, displayText, macros: unexpandedMacros(displayText), blockedMedia };
}
