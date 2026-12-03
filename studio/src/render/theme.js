// The tavern's theme settings as the chat surface needs them (docs/ui-preview.md §4.2): SillyTavern's power-user.js
// writes power_user values to CSS custom properties on :root and to body classes at runtime, so style.css alone
// renders with default colours and sizes. settings.json's power_user holds the final values (selecting a theme copies
// the theme's keys into power_user), so this reads nothing else.
// Only what power-user.js itself applies; theme extensions that restyle by script (e.g. Moonlit Echoes' extra chat
// styles) are not reproduced.

/** power_user colour field → CSS variable (power-user.js applyThemeColor) */
const COLORS = {
  main_text_color: '--SmartThemeBodyColor',
  italics_text_color: '--SmartThemeEmColor',
  underline_text_color: '--SmartThemeUnderlineColor',
  quote_text_color: '--SmartThemeQuoteColor',
  blur_tint_color: '--SmartThemeBlurTintColor',
  chat_tint_color: '--SmartThemeChatTintColor',
  user_mes_blur_tint_color: '--SmartThemeUserMesBlurTintColor',
  bot_mes_blur_tint_color: '--SmartThemeBotMesBlurTintColor',
  shadow_color: '--SmartThemeShadowColor',
  border_color: '--SmartThemeBorderColor',
};
/** chat_display → body class; 0 (flat) has none. Values ≥ 3 only exist with theme extensions. */
const CHAT_DISPLAY = { 1: 'bubblechat', 2: 'documentstyle' };
const AVATAR_STYLE = { 1: 'big-avatars', 2: 'square-avatars', 3: 'rounded-avatars' };

/**
 * @param {any} power settings.json power_user (null: tavern defaults)
 * @returns {{ vars: Record<string, string>, bodyClass: string[], chatWidth: number, unknownChatDisplay: boolean }}
 *   chatWidth: chat_width in vw (the tavern's #sheld width); unknownChatDisplay: a chat_display value plain
 *   SillyTavern does not have (set by a theme extension)
 */
export function tavernTheme(power) {
  const p = power || {};
  /** @type {Record<string, string>} */
  const vars = {};
  for (const [field, name] of Object.entries(COLORS)) if (typeof p[field] === 'string' && p[field]) vars[name] = p[field];
  const chatWidth = Number.isFinite(Number(p.chat_width)) && p.chat_width !== '' ? Number(p.chat_width) : 50;
  vars['--sheldWidth'] = `${chatWidth}vw`;
  if (Number.isFinite(Number(p.font_scale))) vars['--fontScale'] = String(Number(p.font_scale));
  if (Number.isFinite(Number(p.blur_strength))) vars['--blurStrength'] = String(Number(p.blur_strength));
  if (Number.isFinite(Number(p.shadow_width))) vars['--shadowWidth'] = String(Number(p.shadow_width));

  const bodyClass = [];
  const display = Number(p.chat_display ?? 0);
  if (CHAT_DISPLAY[display]) bodyClass.push(CHAT_DISPLAY[display]);
  if (AVATAR_STYLE[Number(p.avatar_style)]) bodyClass.push(AVATAR_STYLE[Number(p.avatar_style)]);
  if (p.noShadows) bodyClass.push('noShadows');
  if (p.reduced_motion) bodyClass.push('reduced-motion');
  if (p.fast_ui_mode) bodyClass.push('no-blur');
  if (p.hideChatAvatars_enabled) bodyClass.push('hideChatAvatars');
  return { vars, bodyClass, chatWidth, unknownChatDisplay: !(display in CHAT_DISPLAY) && display !== 0 };
}
