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
            assert.equal(tool.annotations.readOnlyHint, true);
        }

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
