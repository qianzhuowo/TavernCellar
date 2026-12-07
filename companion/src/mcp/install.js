/**
 * One-click setup of `cellar mcp` in AI clients (docs/mcp.md §3.1): finds the clients installed on this machine and
 * writes the `cellar` server into each one's own config file, plus a skill telling the AI to start from docs_index.
 * Only the `cellar` entry is added or replaced; everything else in the file is kept, and the file is backed up first
 * (`<file>.cellar.bak`). A config that cannot be parsed is reported and left alone. LimCode keeps its MCP servers in
 * its own storage and reconnects only when saved from its UI, so it is not here (Studio shows the launch fields).
 */
import { existsSync } from 'node:fs';
import { copyFile, mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';

export const MCP_NAME = 'cellar';

/** Where things live; tests pass a temporary home. */
export function clientEnv({ home = homedir(), appData = process.env.APPDATA || join(home, 'AppData', 'Roaming') } = {}) {
    return { home, appData };
}

/** The server entry each client expects, built from mcpLaunch() ({ command, args, env }). */
const stdioEntry = (launch, extra = {}) => ({ ...extra, command: launch.command, args: launch.args, ...(Object.keys(launch.env).length ? { env: launch.env } : {}) });

const jsonClient = (id, name, file, key, extra) => ({ id, name, format: 'json', file, key, entry: launch => stdioEntry(launch, extra) });

/** @param {{home: string, appData: string}} env */
export function mcpClients(env) {
    const { home, appData } = env;
    return [
        { ...jsonClient('claude-code', 'Claude Code', join(home, '.claude.json'), 'mcpServers', { type: 'stdio' }), detect: [join(home, '.claude.json'), join(home, '.claude')] },
        { id: 'codex', name: 'Codex', format: 'toml', file: join(home, '.codex', 'config.toml'), entry: launch => stdioEntry(launch), detect: [join(home, '.codex')] },
        { ...jsonClient('vscode', 'VS Code（Copilot）', join(appData, 'Code', 'User', 'mcp.json'), 'servers', { type: 'stdio' }), detect: [join(appData, 'Code', 'User')] },
        { ...jsonClient('cursor', 'Cursor', join(home, '.cursor', 'mcp.json'), 'mcpServers'), detect: [join(home, '.cursor')] },
        { ...jsonClient('claude-desktop', 'Claude Desktop', join(appData, 'Claude', 'claude_desktop_config.json'), 'mcpServers'), detect: [join(appData, 'Claude')] },
    ];
}

/** Skill folders: ~/.agents/skills (LimCode, Codex, Copilot) and ~/.claude/skills (Claude Code). */
export const skillFiles = ({ home }) => [join(home, '.agents', 'skills', MCP_NAME, 'SKILL.md'), join(home, '.claude', 'skills', MCP_NAME, 'SKILL.md')];

export const SKILL = `---
name: ${MCP_NAME}
description: 用 TavernCellar 的 cellar 工具写 SillyTavern / TauriTavern 角色卡、世界书、正则与角色卡界面。用户要新建或修改角色卡、人物资料、开场白、世界书条目、正则、状态栏或界面美化时使用。
---

# TavernCellar（cellar 工具）

1. 先调用 \`docs_index\` 看知识库目录，再用 \`docs_read\` 只读和任务有关的文档或小节（第一次先读 \`start\`）。
2. 用 \`items_list\` 找到要改的卡或世界书的路径，\`item_files\` / \`file_read\` 读后再改；改已有文件要带 \`file_read\` 给出的 hash。
3. 修改只进入 Cellar 工作区的草稿，用户可以撤回；同步到酒馆、发布、改设置由用户在 Cellar Studio 里做。
4. 写正则后用 \`regex_test\` 检查「写入存档 / 显示 / 发给 AI」三栏的结果。

工具名在不同客户端里可能带前缀（如 \`cellar_docs_index\`、\`mcp__cellar__docs_index\`）。调用失败提示连不上时，请用户打开 Cellar Studio。
`;

const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

// ---------- TOML (Codex): only the [mcp_servers.cellar] tables are rewritten, line by line ----------

const TABLE = /^\s*\[\s*mcp_servers\s*\.\s*(?:cellar|"cellar"|'cellar')\s*(?:\.[^\]]*)?\]\s*(?:#.*)?$/;
const ANY_TABLE = /^\s*\[/;
// JSON string syntax is a valid TOML basic string for these values (paths, names).
const tomlValue = v => (Array.isArray(v) ? `[${v.map(x => JSON.stringify(String(x))).join(', ')}]` : JSON.stringify(String(v)));

function tomlTables(entry) {
    const lines = [`[mcp_servers.${MCP_NAME}]`, `command = ${tomlValue(entry.command)}`, `args = ${tomlValue(entry.args)}`];
    if (entry.env) lines.push('', `[mcp_servers.${MCP_NAME}.env]`, ...Object.entries(entry.env).map(([k, v]) => `${k} = ${tomlValue(v)}`));
    return lines;
}

/** Splits a config into the lines outside the cellar tables and the cellar lines themselves. */
function splitToml(text) {
    const keep = [];
    const ours = [];
    let inside = false;
    for (const line of text.split(/\r?\n/)) {
        if (ANY_TABLE.test(line)) inside = TABLE.test(line);
        (inside ? ours : keep).push(line);
    }
    while (keep.length && !keep[keep.length - 1].trim()) keep.pop();
    return { keep, ours };
}

// ---------- status and install ----------

async function readConfig(client) {
    if (!existsSync(client.file)) return { text: null };
    const text = await readFile(client.file, 'utf8');
    if (client.format === 'toml') return { text };
    try {
        const data = text.trim() ? JSON.parse(text) : {};
        if (!data || typeof data !== 'object' || Array.isArray(data)) throw new Error('顶层不是对象');
        return { text, data };
    } catch (e) {
        return { text, error: `无法解析（${e.message}）。可能含注释或格式有误，请手动添加，或修好后再试` };
    }
}

/**
 * State of every known client: detected (its folder exists), and whether `cellar` is set up with this program.
 * @returns {Promise<Array<{id:string, name:string, file:string, detected:boolean, state:'missing'|'current'|'outdated'|'error', error?:string}>>}
 */
export async function clientStatus(launch, env = clientEnv()) {
    const out = [];
    for (const c of mcpClients(env)) {
        const row = { id: c.id, name: c.name, file: c.file, detected: c.detect.some(p => existsSync(p)) };
        const cfg = await readConfig(c);
        if (cfg.error) { out.push({ ...row, state: 'error', error: cfg.error }); continue; }
        const want = c.entry(launch);
        let have;
        if (c.format === 'toml') {
            const ours = cfg.text == null ? [] : splitToml(cfg.text).ours;
            have = ours.length ? (ours.join('\n').trim() === tomlTables(want).join('\n').trim() ? want : {}) : undefined;
        } else {
            have = cfg.data?.[c.key]?.[MCP_NAME];
        }
        out.push({ ...row, state: have === undefined ? 'missing' : same(have, want) ? 'current' : 'outdated' });
    }
    return out;
}

export async function skillStatus(env = clientEnv()) {
    const files = skillFiles(env);
    const states = await Promise.all(files.map(async f => (existsSync(f) ? ((await readFile(f, 'utf8')) === SKILL ? 'current' : 'outdated') : 'missing')));
    return { files, state: states.every(s => s === 'current') ? 'current' : states.every(s => s === 'missing') ? 'missing' : 'outdated' };
}

async function writeKeepingBackup(file, text) {
    await mkdir(dirname(file), { recursive: true });
    if (existsSync(file)) await copyFile(file, `${file}.cellar.bak`);
    const tmp = `${file}.cellar-${process.pid}-${Date.now()}.tmp`;
    await writeFile(tmp, text, 'utf8');
    await rename(tmp, file);
}

/** Adds or replaces the `cellar` server in one client's config. Throws on a config it cannot parse. */
export async function installClient(id, launch, env = clientEnv()) {
    const c = mcpClients(env).find(x => x.id === id);
    if (!c) throw new Error(`未知的 AI 客户端：${id}`);
    const cfg = await readConfig(c);
    if (cfg.error) throw new Error(`${c.file} ${cfg.error}`);
    const entry = c.entry(launch);
    let text;
    if (c.format === 'toml') {
        const keep = cfg.text == null ? [] : splitToml(cfg.text).keep;
        text = [...keep, ...(keep.length ? [''] : []), ...tomlTables(entry), ''].join('\n');
    } else {
        const data = cfg.data ?? {};
        const servers = data[c.key] && typeof data[c.key] === 'object' && !Array.isArray(data[c.key]) ? data[c.key] : {};
        data[c.key] = { ...servers, [MCP_NAME]: entry };
        text = JSON.stringify(data, null, 2) + '\n';
    }
    await writeKeepingBackup(c.file, text);
    return { id: c.id, file: c.file };
}

export async function installSkill(env = clientEnv()) {
    const files = skillFiles(env);
    for (const f of files) {
        await mkdir(dirname(f), { recursive: true });
        await writeFile(f, SKILL, 'utf8');
    }
    return { files };
}
