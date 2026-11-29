import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readdir, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Workspace } from '../src/workspace/workspace.js';
import { startServer } from '../src/server.js';
import { guessKind, presetTypeOf, readImportFile } from '../src/import-files.js';
import { DEFAULT_OPENAI_PRESET } from '../src/defaults.js';
import { placeholderPng, readChunks, writeCard } from '../src/taverns/png.js';
import { FakeTavern } from './fake-tavern.mjs';

const TOKEN = 'import-files-test-token-0123456789';
const b64 = value => Buffer.from(typeof value === 'string' ? value : JSON.stringify(value)).toString('base64');
const V2_CARD = { spec: 'chara_card_v2', spec_version: '2.0', name: 'old', data: { name: 'Lyra', description: 'A bard.', first_mes: 'Hi', personality: '', scenario: '', mes_example: '', tags: ['music'], extensions: { fav: true, world: 'Lyra Lore' } }, chat: 'Lyra - 2024', json_data: '{}' };

async function setup(capabilities) {
    const dir = await mkdtemp(join(tmpdir(), 'cellar-import-files-'));
    const server = await startServer({
        config: { port: 0, token: TOKEN, allowOrigins: [], taverns: { st: true, tt: true }, stPorts: [] },
        workspace: await Workspace.init(dir), log: () => {}, watch: false, persistConfig: async () => {},
    });
    const tavern = capabilities ? new FakeTavern(server.port, { capabilities }) : null;
    const api = async (path, body) => (await fetch(`http://127.0.0.1:${server.port}${path}`, {
        method: 'POST', headers: { Authorization: `Bearer ${TOKEN}` }, body: JSON.stringify(body),
    })).json();
    await tavern?.ready;
    return { dir, server, tavern, api, close: async () => { tavern?.close(); await server.close(); await rm(dir, { recursive: true, force: true }); } };
}

test('recognises the kinds of tavern files', () => {
    assert.equal(guessKind(V2_CARD), 'character');
    assert.equal(guessKind({ name: 'V1', description: 'x', first_mes: 'y' }), 'character');
    assert.equal(guessKind({ entries: { 0: { uid: 0 } } }), 'lorebook');
    assert.equal(guessKind({ scriptName: 'r', findRegex: '/a/g', replaceString: 'b' }), 'regex');
    assert.equal(guessKind([{ scriptName: 'r', findRegex: '/a/g' }]), 'regex');
    assert.equal(guessKind(DEFAULT_OPENAI_PRESET), 'preset');
    assert.equal(guessKind({ hello: 1 }), null);
    assert.equal(presetTypeOf(DEFAULT_OPENAI_PRESET), 'openai');
    assert.equal(presetTypeOf({ name: 'x', input_sequence: '', output_sequence: '' }), 'instruct');
    assert.equal(presetTypeOf({ name: 'x', story_string: '' }), 'context');
    assert.equal(presetTypeOf({ name: 'x', content: 'c', post_history: '' }), 'sysprompt');
    assert.equal(presetTypeOf({ name: 'x', prefix: '<think>', suffix: '</think>', separator: '' }), 'reasoning');
    assert.equal(presetTypeOf({ temp: 1, temperature_last: true }), 'textgenerationwebui');
    assert.equal(presetTypeOf({ temp: 1, rep_pen: 1, sampler_order: [] }), 'kobold');
    assert.equal(presetTypeOf({ temperature: 1, tail_free_sampling: 1 }), 'novel');
});

test('a card reads like the tavern imports it (readFromV2, private fields reset)', () => {
    const r = readImportFile({ name: 'lyra.json', content: b64(V2_CARD) });
    assert.equal(r.kind, 'character');
    assert.equal(r.name, 'Lyra');
    assert.equal(r.data.name, 'Lyra', 'V1 fields filled from data');
    assert.equal(r.data.description, 'A bard.');
    assert.equal(r.data.data.extensions.fav, false);
    assert.equal(r.data.fav, false);
    assert.equal(r.data.talkativeness, 0.5);
    assert.equal(r.data.avatar, 'none');
    assert.ok(!('chat' in r.data) && !('json_data' in r.data));
    const v1 = readImportFile({ name: 'v1.json', content: b64({ name: 'Old', description: 'd', first_mes: 'f', creator_notes: "Creator's notes go here." }) });
    assert.equal(v1.data.spec, 'chara_card_v3');
    assert.equal(v1.data.data.description, 'd');
    assert.equal(v1.data.data.creator_notes, '');
    assert.throws(() => readImportFile({ name: 'x.txt', content: b64('hi') }), /不支持的文件类型/);
    assert.throws(() => readImportFile({ name: 'x.json', content: b64({ hello: 1 }) }), /认不出/);
    assert.throws(() => readImportFile({ name: 'book.json', content: b64({ entries: [] }) }), /不是酒馆格式的世界书/);
    assert.throws(() => readImportFile({ name: 'p.json', content: b64({ a: 1 }), kind: 'preset' }), err => err.details?.needsType === true);
    assert.equal(readImportFile({ name: 'p.json', content: b64({ a: 1 }), kind: 'preset', apiId: 'kobold' }).apiId, 'kobold');
});

test('import files: card PNG with its picture, lorebook, preset, regex scripts; inspect writes nothing', async () => {
    const t = await setup({ create: 1, avatar: 1 });
    try {
        const png = writeCard(placeholderPng(), V2_CARD);
        const files = [
            { name: 'Lyra.png', content: png.toString('base64') },
            { name: 'Lore Book.json', content: b64({ entries: { 0: { uid: 0, key: ['a'], content: 'A' } } }) },
            { name: 'My Instruct.json', content: b64({ name: 'x', input_sequence: '<u>', output_sequence: '<a>' }) },
            { name: 'scripts.json', content: b64([{ id: 'same', scriptName: 'One', findRegex: '/a/g', replaceString: 'b' }]) },
            { name: 'note.txt', content: b64('hello') },
        ];
        const seen = await t.api('/api/import/files', { files, inspect: true });
        assert.equal(seen.ok, true, JSON.stringify(seen));
        assert.deepEqual(seen.result.items.map(x => [x.kind, x.name, x.apiId]), [
            ['character', 'Lyra', undefined], ['lorebook', 'Lore Book', undefined], ['preset', 'My Instruct', 'instruct'], ['regex', undefined, undefined], [undefined, undefined, undefined],
        ]);
        assert.equal(seen.result.items[0].avatar, true);
        assert.match(seen.result.items[4].error, /不支持/);
        assert.deepEqual((await readdir(t.dir)).filter(n => !n.startsWith('.')).sort(), ['cellar.json'], 'inspect writes nothing');

        const done = await t.api('/api/import/files', { files, folder: 'Bard' });
        assert.equal(done.ok, true, JSON.stringify(done));
        const paths = done.result.items.map(x => x.path);
        assert.deepEqual(paths.slice(0, 3), ['Bard/Lyra', 'Bard/Lore Book', 'Bard/instruct-My Instruct']);
        assert.equal(paths[3], 'regex/global', 'regex scripts go to the one global list, not the project');
        const card = (await t.api('/api/item', { path: 'Bard/Lyra' })).result.data;
        assert.equal(card.data.extensions.world, 'Lyra Lore');
        const regex = (await t.api('/api/item', { path: 'regex/global' })).result.data;
        assert.equal(regex.scripts.at(-1).scriptName, 'One', 'taken from the connected tavern, the script added at the end');
        assert.notEqual(regex.scripts.at(-1).id, 'same', 'new ids, like the tavern import');
        // importing more scripts appends to the same list
        await t.api('/api/import/files', { files: [files[3]] });
        assert.equal((await t.api('/api/item', { path: 'regex/global' })).result.data.scripts.length, regex.scripts.length + 1);

        // the card's picture is kept hidden with the item and shown to Studio
        const pending = await fetch(`http://127.0.0.1:${t.server.port}/api/assets/pending-avatar?path=${encodeURIComponent('Bard/Lyra')}`, { headers: { Authorization: `Bearer ${TOKEN}` } });
        assert.equal(pending.status, 200);
        const kept = Buffer.from(await pending.arrayBuffer());
        assert.ok(!readChunks(kept).some(c => c.type === 'tEXt'), 'only the picture, no card chunks');
        const status = await (await fetch(`http://127.0.0.1:${t.server.port}/api/status`, { headers: { Authorization: `Bearer ${TOKEN}` } })).json();
        assert.ok(status.result.items.find(i => i.path === 'Bard/Lyra').pendingAvatar > 0);
        assert.ok(!(await t.api('/api/item/files', { path: 'Bard/Lyra' })).result.files.some(f => f.rel.includes('avatar')), 'not an item file');

        // publishing sets it as the avatar in the tavern, then it lives there only
        const pub = await t.api('/api/publish', { path: 'Bard/Lyra', name: 'Lyra' });
        assert.equal(pub.ok, true, JSON.stringify(pub));
        assert.equal(t.tavern.avatars['Lyra.png'], kept.toString('base64'));
        await assert.rejects(stat(join(t.dir, 'Bard', 'Lyra', '.avatar.png')));

        // a preset whose type is unclear asks for it; the dialog's choice and name are used
        const odd = { name: 'odd.json', content: b64({ temperature: 1 }) };
        const ask = await t.api('/api/import/files', { files: [{ ...odd, kind: 'preset' }] });
        assert.equal(ask.result.items[0].needsType, true);
        const chosen = await t.api('/api/import/files', { files: [{ ...odd, kind: 'preset', apiId: 'kobold', as: 'Odd One' }] });
        assert.equal(chosen.result.items[0].path, 'presets/kobold-Odd One');
    } finally {
        await t.close();
    }
});

test('an unbound card keeps an avatar set in Studio for publishing; without avatar support it stays', async () => {
    const t = await setup({ create: 1 });
    try {
        await t.api('/api/create', { kind: 'character', name: 'Nyx' });
        const image = placeholderPng().toString('base64');
        const set = await t.api('/api/avatar', { path: 'characters/Nyx', image });
        assert.equal(set.ok, true, JSON.stringify(set));
        assert.equal(set.result.result, 'avatar-pending');
        const pub = await t.api('/api/publish', { path: 'characters/Nyx', name: 'Nyx' });
        assert.equal(pub.ok, true, JSON.stringify(pub));
        assert.ok(pub.result.warnings.some(w => w.code === 'avatar-not-set'), JSON.stringify(pub.result.warnings));
        assert.ok(await stat(join(t.dir, 'characters', 'Nyx', '.avatar.png')));
        // removing the item takes its kept avatar too
        await t.api('/api/unbind', { path: 'characters/Nyx' });
        await t.api('/api/remove', { path: 'characters/Nyx' });
        await assert.rejects(stat(join(t.dir, 'characters', 'Nyx')));
    } finally {
        await t.close();
    }
});
