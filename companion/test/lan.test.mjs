import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import WebSocket from 'ws';
import { Workspace } from '../src/workspace/workspace.js';
import { startServer } from '../src/server.js';
import { FakeTavern } from './fake-tavern.mjs';

const TOKEN = 'lan-test-token-0123456789';

/** Upgrade status of a WebSocket to `url` (101 = accepted). */
function upgradeStatus(url, origin = 'http://tavern.lan:8000') {
    return new Promise(resolve => {
        const ws = new WebSocket(url, { origin });
        ws.on('open', () => { ws.close(); resolve(101); });
        ws.on('unexpected-response', (_req, res) => { resolve(res.statusCode); ws.terminate(); });
        ws.on('error', () => resolve(0));
    });
}

test('局域网连接: off by default, a second port that only admits Cellar Links with the key', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'cellar-lan-'));
    const saved = [];
    const config = { port: 0, token: TOKEN, allowOrigins: [], taverns: { st: true, tt: true }, stPorts: [], lan: { enabled: false, port: 0, key: 'k'.repeat(24) } };
    const server = await startServer({ config, workspace: await Workspace.init(dir), log: () => {}, watch: false, persistConfig: async c => { saved.push(structuredClone(c.lan)); } });
    const api = async (method, path, body) => (await fetch(`http://127.0.0.1:${server.port}${path}`, {
        method, headers: { Authorization: `Bearer ${TOKEN}` }, body: body === undefined ? undefined : JSON.stringify(body),
    })).json();
    let tavern;
    try {
        const off = (await api('GET', '/api/lan')).result;
        assert.equal(off.enabled, false);
        assert.equal(off.listening, false);
        // the local port still refuses other origins: nothing changed for this machine
        assert.equal(await upgradeStatus(`ws://127.0.0.1:${server.port}/link`), 403);

        const on = (await api('POST', '/api/lan', { enabled: true })).result;
        assert.equal(on.listening, true, JSON.stringify(on));
        assert.equal(saved.at(-1).enabled, true);
        const lanPort = on.port;
        assert.ok(lanPort > 0 && lanPort !== server.port);
        for (const u of on.urls) assert.match(u, new RegExp(`^ws://[\\d.]+:${lanPort}/link\\?key=k{24}$`));

        const base = `ws://127.0.0.1:${lanPort}/link`;
        assert.equal(await upgradeStatus(base), 403, 'no key');
        assert.equal(await upgradeStatus(`${base}?key=wrong`), 403, 'wrong key');
        // the LAN port serves no Studio and no control API
        assert.equal((await fetch(`http://127.0.0.1:${lanPort}/api/status`, { headers: { Authorization: `Bearer ${TOKEN}` } })).status, 404);

        tavern = new FakeTavern(lanPort, { origin: 'http://tavern.lan:8000', url: `${base}?key=${'k'.repeat(24)}` });
        await tavern.ready;
        const status = (await api('GET', '/api/status')).result;
        const target = status.targets.find(t => t.id === 'fake-target-1');
        assert.ok(target, JSON.stringify(status.targets));
        assert.ok(target.remote);
        assert.equal((await api('GET', '/api/lan')).result.connected, 1);

        // a new key disconnects the LAN taverns and the old address stops working
        const closed = new Promise(resolve => tavern.ws.on('close', code => resolve(code)));
        const renewed = (await api('POST', '/api/lan', { newKey: true })).result;
        assert.notEqual(renewed.key, 'k'.repeat(24));
        assert.equal(await closed, 4401);
        assert.equal(await upgradeStatus(`${base}?key=${'k'.repeat(24)}`), 403);
        assert.equal(await upgradeStatus(`${base}?key=${renewed.key}`), 101);

        assert.equal((await api('POST', '/api/lan', { port: server.port })).error.code, 'bad_request');
        const offAgain = (await api('POST', '/api/lan', { enabled: false })).result;
        assert.equal(offAgain.listening, false);
        assert.equal(await upgradeStatus(`${base}?key=${renewed.key}`), 0);
    } finally {
        tavern?.close();
        await server.close();
        await rm(dir, { recursive: true, force: true });
    }
});
