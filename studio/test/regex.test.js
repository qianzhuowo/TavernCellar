// Tavern regex semantics (src/render/regex.js) against behaviour read from SillyTavern 1.15.0 engine.js / utils.js.
import test from 'node:test';
import assert from 'node:assert/strict';
import { regexFromString, runRegexScript, getRegexedString, regexStages, substituteMacros, compileFind, PLACEMENT } from '../src/render/regex.js';

const script = (over) => ({ findRegex: '', replaceString: '', trimStrings: [], placement: [PLACEMENT.AI_OUTPUT], disabled: false, markdownOnly: false, promptOnly: false, ...over });

test('slash form keeps flags; a bare pattern has no flags and replaces only the first match', () => {
  assert.equal(regexFromString('/a+/gi').flags, 'gi');
  assert.equal(runRegexScript(script({ findRegex: 'ab', replaceString: 'x' }), 'ab ab'), 'x ab');
  assert.equal(regexFromString('/(/g'), undefined);
});

test('groups: {{match}}, $n, $<name>; a missing group becomes empty', () => {
  const s = script({ findRegex: '/<s>(?<hp>\\d+)\\|(\\w+)<\\/s>/g', replaceString: '[{{match}}|$<hp>|$2|$9|$<none>]' });
  assert.equal(runRegexScript(s, '<s>7|ok</s>'), '[<s>7|ok</s>|7|ok||]');
});

test('trimStrings apply to inserted groups only, not to the replacement template', () => {
  const s = script({ findRegex: '/<b>(.*?)<\\/b>/g', replaceString: '**$1** **', trimStrings: ['**'] });
  assert.equal(runRegexScript(s, '<b>**hi**</b>'), '**hi** **');
});

test('macros are expanded over the replaced text, after groups are filled', () => {
  const s = script({ findRegex: '/X/g', replaceString: '{{char}}→{{user}} {{unknown}}' });
  assert.equal(runRegexScript(s, 'X', { char: '甲', user: '乙' }), '甲→乙 {{unknown}}');
  assert.equal(substituteMacros('{{roll:2d6+1}}', { random: () => 0 }), '3');
});

test('substituteRegex ESCAPED inserts macro values literally into the pattern', () => {
  const { regex } = compileFind(script({ findRegex: '/{{char}}/g', substituteRegex: 2 }), { char: 'a.b' });
  assert.equal(regex.source, 'a\\.b');
});

test('stages: stored by plain scripts; display and prompt each run on the stored text', () => {
  const scripts = [
    script({ findRegex: '/raw/g', replaceString: 'stored' }),
    script({ findRegex: '/stored/g', replaceString: 'shown', markdownOnly: true }),
    script({ findRegex: '/stored/g', replaceString: 'sent', promptOnly: true }),
  ];
  assert.deepEqual(regexStages('raw', scripts), { stored: 'stored', display: 'shown', prompt: 'sent' });
});

test('placement, disabled and depth bounds filter scripts', () => {
  const s = script({ findRegex: '/a/g', replaceString: 'b', minDepth: 1, maxDepth: 2 });
  assert.equal(getRegexedString('a', PLACEMENT.USER_INPUT, [s]), 'a');
  assert.equal(getRegexedString('a', PLACEMENT.AI_OUTPUT, [{ ...s, disabled: true }]), 'a');
  assert.equal(getRegexedString('a', PLACEMENT.AI_OUTPUT, [s], { depth: 0 }), 'a');
  assert.equal(getRegexedString('a', PLACEMENT.AI_OUTPUT, [s], { depth: 2 }), 'b');
  assert.equal(getRegexedString('a', PLACEMENT.AI_OUTPUT, [s], { depth: 3 }), 'a');
});
