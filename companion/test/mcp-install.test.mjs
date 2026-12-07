import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { clientEnv, clientStatus, installClient, installSkill, skillStatus, SKILL } from '../src/mcp/install.js';

const launch = { command: 'C:\\Apps\\Cellar Studio\\Cellar Studio.exe', args: ['C:\\Apps\\Cellar Studio\\resources\\app.asar\\companion\\src\\cli.js', 'mcp'], env: { ELECTRON_RUN_AS_NODE: '1' } };
const moved = { ...launch, command: 'D:\\Cellar\\Cellar Studio.exe' };

test('mcp install: JSON configs keep other servers and keys, back up the original, and report current / outdated', async () => {
    const home = await mkdtemp(join(tmpdir(), 'cellar-mcp-install-'));
    try {
        const env = clientEnv({ home, appData: join(home, 'AppData') });
        const file = join(home, '.cursor', 'mcp.json');
        await mkdir(join(home, '.cursor'));
        const original = JSON.stringify({ mcpServers: { other: { command: 'x' } }, keep: 1 });
        await writeFile(file, original);

        const before = (await clientStatus(launch, env)).find(c => c.id === 'cursor');
        assert.deepEqual([before.detected, before.state], [true, 'missing']);
        assert.equal((await clientStatus(launch, env)).find(c => c.id === 'claude-desktop').detected, false);

        await installClient('cursor', launch, env);
        const data = JSON.parse(await readFile(file, 'utf8'));
        assert.deepEqual(data.mcpServers.other, { command: 'x' });
        assert.equal(data.keep, 1);
        assert.deepEqual(data.mcpServers.cellar, { command: launch.command, args: launch.args, env: launch.env });
        assert.equal(await readFile(file + '.cellar.bak', 'utf8'), original);
        assert.equal((await clientStatus(launch, env)).find(c => c.id === 'cursor').state, 'current');
        assert.equal((await clientStatus(moved, env)).find(c => c.id === 'cursor').state, 'outdated');

        // VS Code uses `servers` with a type; a missing file is created.
        await installClient('vscode', launch, env);
        const vs = JSON.parse(await readFile(join(home, 'AppData', 'Code', 'User', 'mcp.json'), 'utf8'));
        assert.equal(vs.servers.cellar.type, 'stdio');
    } finally {
        await rm(home, { recursive: true, force: true });
    }
});

test('mcp install: an unparseable JSON config (e.g. with comments) is reported and never written', async () => {
    const home = await mkdtemp(join(tmpdir(), 'cellar-mcp-install-'));
    try {
        const env = clientEnv({ home, appData: join(home, 'AppData') });
        const file = join(home, '.cursor', 'mcp.json');
        await mkdir(join(home, '.cursor'));
        await writeFile(file, '{ // mine\n "mcpServers": {} }');
        assert.equal((await clientStatus(launch, env)).find(c => c.id === 'cursor').state, 'error');
        await assert.rejects(installClient('cursor', launch, env), /无法解析/);
        assert.equal(await readFile(file, 'utf8'), '{ // mine\n "mcpServers": {} }');
        assert.equal(existsSync(file + '.cellar.bak'), false);
    } finally {
        await rm(home, { recursive: true, force: true });
    }
});

test('mcp install: Codex TOML replaces only the cellar tables and keeps everything else', async () => {
    const home = await mkdtemp(join(tmpdir(), 'cellar-mcp-install-'));
    try {
        const env = clientEnv({ home, appData: join(home, 'AppData') });
        const file = join(home, '.codex', 'config.toml');
        await mkdir(join(home, '.codex'));
        const other = 'model = "x"\n\n[mcp_servers.node_repl]\ncommand = \'C:\\node.exe\'\n\n[mcp_servers.node_repl.env]\nA = "1"\n';
        await writeFile(file, other + '\n[mcp_servers.cellar]\ncommand = "old.exe"\nargs = []\n\n[mcp_servers.cellar.env]\nOLD = "1"\n\n[projects.\'f:\\\\x\']\ntrust_level = "trusted"\n');
        assert.equal((await clientStatus(launch, env)).find(c => c.id === 'codex').state, 'outdated');

        await installClient('codex', launch, env);
        const text = await readFile(file, 'utf8');
        assert.ok(text.startsWith(other.trimEnd()));
        assert.match(text, /\[projects\.'f:\\\\x'\]\ntrust_level = "trusted"/);
        assert.doesNotMatch(text, /old\.exe|OLD/);
        assert.equal(text.match(/\[mcp_servers\.cellar\]/g).length, 1);
        assert.match(text, /command = "C:\\\\Apps\\\\Cellar Studio\\\\Cellar Studio\.exe"/);
        assert.match(text, /\[mcp_servers\.cellar\.env\]\nELECTRON_RUN_AS_NODE = "1"/);
        assert.equal((await clientStatus(launch, env)).find(c => c.id === 'codex').state, 'current');
    } finally {
        await rm(home, { recursive: true, force: true });
    }
});

test('mcp install: the skill is written to both skill folders', async () => {
    const home = await mkdtemp(join(tmpdir(), 'cellar-mcp-install-'));
    try {
        const env = clientEnv({ home, appData: join(home, 'AppData') });
        assert.equal((await skillStatus(env)).state, 'missing');
        const { files } = await installSkill(env);
        for (const f of files) assert.equal(await readFile(f, 'utf8'), SKILL);
        assert.equal((await skillStatus(env)).state, 'current');
    } finally {
        await rm(home, { recursive: true, force: true });
    }
});
