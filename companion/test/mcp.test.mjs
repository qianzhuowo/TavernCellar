import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { PassThrough } from 'node:stream';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Workspace } from '../src/workspace/workspace.js';
import { startServer } from '../src/server.js';
import { serveStdio } from '../src/mcp/server.js';
import { createTools } from '../src/mcp/tools.js';
import { loadDocs, readDoc } from '../src/mcp/docs.js';

const TOKEN = 'mcp-test-token-0123456789';

/** A client on in-memory stdio: send(method, params) resolves with the JSON-RPC response. */
function connect(tools) {
    const input = new PassThrough();
    const output = new PassThrough();
    const waiting = new Map();
    let buffer = '';
    output.setEncoding('utf8');
    output.on('data', chunk => {
        buffer += chunk;
        let at;
        while ((at = buffer.indexOf('\n')) >= 0) {
            const message = JSON.parse(buffer.slice(0, at));
            buffer = buffer.slice(at + 1);
            waiting.get(message.id)?.(message);
        }
    });
    const done = serveStdio(tools, { input, output });
    let next = 1;
    const send = (method, params) => new Promise(resolve => {
        const id = next++;
        waiting.set(id, resolve);
        input.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`);
    });
    const call = async (name, args = {}) => (await send('tools/call', { name, arguments: args })).result;
    return { send, call, close: () => { input.end(); return done; } };
}

test('mcp: handshake, tool list, knowledge index and sections', async () => {
    const client = connect(createTools({ config: async () => ({ port: 1, token: TOKEN }) }));
    try {
        const init = await client.send('initialize', { protocolVersion: '2025-03-26', capabilities: {}, clientInfo: { name: 't', version: '1' } });
        assert.equal(init.result.protocolVersion, '2025-03-26');
        assert.deepEqual(init.result.capabilities, { tools: {} });
        const { tools } = (await client.send('tools/list')).result;
        for (const tool of tools) {
            assert.match(tool.name, /^[a-z_]+$/, 'names the client keeps as they are');
        }
        const readOnly = new Set(tools.filter(t => t.annotations.readOnlyHint).map(t => t.name));
        for (const name of ['docs_read', 'file_read', 'regex_test']) assert.ok(readOnly.has(name), name);
        for (const name of ['file_write', 'file_delete', 'lorebook_edit']) assert.ok(!readOnly.has(name), name);

        const index = (await client.call('docs_index')).content[0].text;
        for (const id of ['start', 'workspace', 'card-ui/overview', 'card-ui/patterns']) assert.match(index, new RegExp(`## ${id} — `));

        const section = (await client.call('docs_read', { id: 'card-ui/patterns#选路线' })).content[0].text;
        assert.match(section, /^# .+ › 1\. 选路线/);
        assert.doesNotMatch(section, /## 2\. /, 'only the asked section');

        const missing = await client.call('docs_read', { id: 'nope' });
        assert.equal(missing.isError, true);
        assert.match(missing.content[0].text, /docs_index/);

        assert.equal((await client.send('nope/method')).error.code, -32601);
    } finally {
        await client.close();
    }
});

test('mcp: every knowledge document has a head, and long documents page at paragraph breaks', async () => {
    const docs = await loadDocs();
    assert.ok(docs.length >= 6);
    const long = docs.reduce((a, b) => (b.body.length > a.body.length ? b : a));
    let offset = 0;
    let pages = 0;
    let read = '';
    do {
        const page = readDoc(docs, long.id, offset);
        read += page.text;
        offset = page.nextOffset;
        pages++;
    } while (offset !== null && pages < 50);
    assert.ok(pages > 1, `${long.id} is long enough to page`);
    assert.equal(offset, null);
    // every paragraph of the document appears in some page
    for (const paragraph of long.body.split('\n\n').map(p => p.trim()).filter(Boolean)) assert.ok(read.includes(paragraph), paragraph.slice(0, 40));
});

test('mcp: workspace tools read through the companion; errors are tool results', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'cellar-mcp-'));
    const server = await startServer({
        config: { port: 0, token: TOKEN, allowOrigins: [], taverns: { st: true, tt: true }, stPorts: [] },
        workspace: await Workspace.init(dir), log: () => {}, watch: false, persistConfig: async () => {},
    });
    const client = connect(createTools({ config: async () => ({ port: server.port, token: TOKEN }) }));
    try {
        const api = (path, body) => fetch(`http://127.0.0.1:${server.port}${path}`, { method: 'POST', headers: { Authorization: `Bearer ${TOKEN}` }, body: JSON.stringify(body) }).then(r => r.json());
        assert.equal((await api('/api/create', { kind: 'character', name: 'Hero' })).ok, true);
        await writeFile(join(dir, 'characters', 'Hero', 'description.md'), '勇者。');

        const items = (await client.call('items_list')).content[0].text;
        assert.match(items, /- characters\/Hero  角色卡/);

        const files = (await client.call('item_files', { path: 'characters/Hero' })).content[0].text;
        assert.match(files, /description\.md/);
        assert.match(files, /cellar-item\.json .*不要改/);

        const file = (await client.call('file_read', { path: 'characters/Hero', file: 'description.md' })).content[0].text;
        assert.match(file, /^characters\/Hero\/description\.md  hash: \S+\n\n勇者。$/);

        await mkdir(join(dir, 'characters', 'Hero', 'notes'), { recursive: true });
        await writeFile(join(dir, 'characters', 'Hero', 'notes', 'long.md'), '字'.repeat(7000));
        const first = (await client.call('file_read', { path: 'characters/Hero', file: 'notes/long.md' })).content[0].text;
        assert.match(first, /offset: 6000/);
        const rest = (await client.call('file_read', { path: 'characters/Hero', file: 'notes/long.md', offset: 6000 })).content[0].text;
        assert.equal(rest.split('\n\n')[1], '字'.repeat(1000));

        assert.match((await client.call('history_list', { path: 'characters/Hero' })).content[0].text, /草稿/);

        const bad = await client.call('file_read', { path: 'characters/Nobody', file: 'description.md' });
        assert.equal(bad.isError, true);

        // writes: new file without hash, replace with hash, stale hash refused, delete, undo
        assert.match((await client.call('file_write', { path: 'characters/Hero', file: 'alternate_greetings/01.md', text: '你好，{{user}}。' })).content[0].text, /已写入/);
        assert.equal((await client.call('file_write', { path: 'characters/Hero', file: 'alternate_greetings/01.md', text: 'x' })).isError, true, 'existing file needs its hash');
        const greeting = (await api('/api/item/file', { path: 'characters/Hero', file: 'alternate_greetings/01.md' })).result;
        assert.equal((await client.call('file_write', { path: 'characters/Hero', file: 'alternate_greetings/01.md', text: 'y', hash: greeting.hash })).isError, undefined);
        assert.equal((await client.call('file_write', { path: 'characters/Hero', file: 'alternate_greetings/01.md', text: 'z', hash: greeting.hash })).isError, true, 'stale hash');
        assert.deepEqual((await api('/api/item', { path: 'characters/Hero' })).result.data.data.alternate_greetings, ['y']);
        const now = (await api('/api/item/file', { path: 'characters/Hero', file: 'alternate_greetings/01.md' })).result;
        await client.call('file_delete', { path: 'characters/Hero', file: 'alternate_greetings/01.md', hash: now.hash });
        assert.deepEqual((await api('/api/item', { path: 'characters/Hero' })).result.data.data.alternate_greetings, []);
        const undone = await client.call('item_undo', { path: 'characters/Hero' });
        assert.equal(undone.isError, undefined, undone.content[0].text);
        assert.deepEqual((await api('/api/item', { path: 'characters/Hero' })).result.data.data.alternate_greetings, ['y']);
        assert.equal((await client.call('file_write', { path: 'characters/Hero', file: 'cellar-item.json', text: '{}' })).isError, true);

        // lorebook entries
        assert.match((await client.call('item_create', { kind: 'lorebook', name: 'World' })).content[0].text, /lorebooks\/World/);
        const made = (await client.call('lorebook_edit', { path: 'lorebooks/World', ops: [{ op: 'create', entry: { key: ['王都'], comment: '王都', content: '王都在大陆中央。' } }] })).content[0].text;
        assert.match(made, /uid：0/, made);
        await client.call('lorebook_edit', { path: 'lorebooks/World', ops: [{ op: 'set', uid: 0, patch: { order: 50 } }] });
        const entry = (await api('/api/item', { path: 'lorebooks/World' })).result.data.entries['0'];
        assert.equal(entry.order, 50);
        assert.equal(entry.content, '王都在大陆中央。');

        // regex_test: a card's script by hand (no id yet) and an inline script
        await mkdir(join(dir, 'characters', 'Hero', 'regex'), { recursive: true });
        await writeFile(join(dir, 'characters', 'Hero', 'regex', '01-status.json'), JSON.stringify({ scriptName: 'status', findRegex: '/<s>(.*?)<\\/s>/g', placement: [2], markdownOnly: true, promptOnly: false, disabled: false }));
        await writeFile(join(dir, 'characters', 'Hero', 'regex', '01-status.replace.txt'), '[$1]');
        const tested = (await client.call('regex_test', { path: 'characters/Hero', text: 'a<s>HP 3</s>' })).content[0].text;
        assert.match(tested, /### 显示[^\n]*\na\[HP 3\]/);
        assert.match(tested, /### 发给 AI[^\n]*\na<s>HP 3<\/s>/);
        assert.match(tested, /「status」 作用于仅格式显示.*命中（显示）/);
        const inline = (await client.call('regex_test', { text: 'x', script: { findRegex: '/(/', replaceString: '' } })).content[0].text;
        assert.match(inline, /错误：表达式无效/);

        // routes outside the tools are refused to AI clients; the write switch turns writes off
        const sync = await fetch(`http://127.0.0.1:${server.port}/api/sync`, { method: 'POST', headers: { Authorization: `Bearer ${TOKEN}`, 'X-Cellar-Client': 'mcp' }, body: JSON.stringify({ path: 'characters/Hero' }) }).then(r => r.json());
        assert.match(sync.error.message, /只能由用户/);
        await fetch(`http://127.0.0.1:${server.port}/api/settings`, { method: 'PUT', headers: { Authorization: `Bearer ${TOKEN}` }, body: JSON.stringify({ ui: { aiWrite: false } }) });
        const off = await client.call('item_create', { kind: 'lorebook', name: 'Other' });
        assert.equal(off.isError, true);
        assert.match(off.content[0].text, /允许 AI 修改工作区/);
        assert.equal((await client.call('items_list')).isError, undefined, 'reading still works');
    } finally {
        await client.close();
        await server.close();
        await rm(dir, { recursive: true, force: true });
    }
    const offline = connect(createTools({ config: async () => ({ port: server.port, token: TOKEN }) }));
    const down = await offline.call('items_list');
    await offline.close();
    assert.equal(down.isError, true);
    assert.match(down.content[0].text, /无法连接伴侣程序/);
});
