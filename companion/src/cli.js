#!/usr/bin/env node
/** cellar — TavernCellar companion CLI. Run `cellar help` for usage. */
import { basename, join, resolve } from 'node:path';
import { appendFile, readFile, stat } from 'node:fs/promises';
import { spawn } from 'node:child_process';
import { cellarHome, configPath, defaultWorkspaceDir, loadConfig, saveConfig } from './config.js';
import { Workspace } from './workspace/workspace.js';
import { startServer, STUDIO_PATH } from './server.js';
import { detectTaverns } from './detect.js';
import { detectTtDataRoot, resolveLocations } from './taverns/locations.js';
import { CHARACTER_PARTS } from './codec/character.js';
import { callApi, NotRunningError } from './client.js';
import { serveStdio } from './mcp/server.js';
import { createTools } from './mcp/tools.js';

const USAGE = `TavernCellar 伴侣程序

用法:
  cellar init [目录]                    创建工作区并设为默认工作区
  cellar studio [--no-open]             启动伴侣程序并在浏览器中打开 Cellar Studio
                                        （已在运行则只打开页面；没有工作区时使用 ~/TavernCellar）
  cellar serve [--workspace 目录] [--port 端口]
                                        启动服务（酒馆中的 Cellar Link 会自动连接）
  cellar detect                         检测本机的 SillyTavern / TauriTavern（按实例）、插件安装、离线可用情况
  cellar use <st|tt|all>                只接受某个酒馆的连接（all = 两个都接受）
  cellar tavern list                    查看已设置的酒馆目录
  cellar tavern add st <安装目录> [--user 用户]
                                        添加 SillyTavern 实例（用户默认 default-user）
  cellar tavern add tt [--data 数据目录] [--install 安装目录]
                                        添加 TauriTavern（不填 --data 则自动识别）
    cellar tavern remove <st:0|tt:0>      移除一个酒馆目录
    cellar tavern offline <st:0|tt:0> <wait|write>
                                          酒馆未运行时：wait = 等酒馆启动再同步（默认），write = 不开酒馆也同步（写入数据目录，先备份）
                                        设置目录后，酒馆未连接时也能浏览/取出/拉取；酒馆未运行时可离线写回（先备份）
  cellar status                         查看已连接的酒馆与工作区各项状态
  cellar catalog <character|lorebook> [搜索词] [--target ID] [--offset N] [--limit N]
                                        浏览酒馆中的资料（只取摘要）
  cellar checkout <character|lorebook> <id> [--target ID] [--with-world] [--keep 部分,部分] [--folder 项目]
                                        取出到工作区（角色 id 为头像文件名，如 Alice.png）
                                        --with-world 一起取出角色绑定的世界书；--keep 见 cellar layout；
                                        --folder 放进项目文件夹（角色卡和它的世界书放在一起）
  cellar create <character|lorebook|preset|regex> [名称] [--world 世界书名] [--folder 项目]
                                        在工作区新建资料项（未绑定酒馆）；角色加 --world 链接该世界书，工作区没有时一并新建
  cellar move <项路径> [项目]          把一项移到项目文件夹（不写 = 移回默认文件夹）；同步状态和版本记录跟着走
  cellar rename <项路径> <新名称> [--with-world]
                                        在绑定的酒馆里给角色卡 / 世界书改名（酒馆需在运行，且已同步一致）；聊天跟着角色走，
                                         以旧名称命名的文件夹一并改名；--with-world 世界书与角色同名时一起改名
  cellar avatar <项路径> <图片.png>     在绑定的每个酒馆里给角色卡换头像（只换图片，卡片内容不变；只接受 PNG，
                                         按原样使用，不裁剪）；酒馆需在运行，或设为不开酒馆也同步
  cellar import <源文件夹 | 文件...> [--folder 项目] [--kind 类型] [--api 预设类型]
                                        把 Cellar 格式的资料项文件夹（或装着它们的文件夹）复制进工作区（未绑定）；
                                        项目文件夹默认同源文件夹名
  cellar publish <项路径> <名称> [--target ID] [--with-world]
                                        在酒馆里新建这一项并绑定；--with-world 连同角色链接的世界书一起发布
                                        酒馆里已有同名项时不会覆盖，改用 cellar bind 绑定到它
  cellar bind <项路径> <id> [--target ID]  把工作区项绑定到酒馆里已有的项（id 为头像文件名或世界书名）；
                                        两边不同时记为整项冲突，在 Studio 或用 sync --force / pull 选一边
  cellar layout <项路径> [--keep 部分,部分]   角色卡文件提取：--keep 列出不提取、留在 card.json 的部分（不写 = 全部提取）
                                        部分: ${CHARACTER_PARTS.join(', ')}（greetings = 第一条消息 + 其他开场；xiaobaix = 小白X，helper = 酒馆助手；
                                        描述、设定等基础字段始终提取）
  cellar sync <项路径> [--target ID] [--force]    把工作区修改同步到酒馆
  cellar pull <项路径> [--target ID] [--force]    把酒馆中的内容取回工作区
  cellar auto <项路径> <on|off> [--target ID]     切换随时同步
  cellar remove <项路径> [--keep-files]          从工作区移除一项（不动酒馆；默认删除生成的文件，保留自己的笔记）

版本记录（工作区是 git 仓库，修改自动进入草稿 @）:
  cellar log [项路径] [--limit N]           版本列表，标出各酒馆已部署的版本
  cellar describe "说明" [版本]          写说明：不写版本是草稿，写了就改已存档版本的说明（编号不变）
  cellar commit "说明" [项路径...]     记录版本（存档）：只存列出的项，不列 = 草稿里的全部项；其余修改留在草稿
  cellar tag <名称> <项路径> [版本]     给一项的存档贴名字（默认最新存档）；--delete 删除标签
  cellar diff <版本A> [版本B] [项路径]     按字段对比两个版本（版本B 默认最新）
  cellar restore <版本> <项路径>          把工作区里的一项恢复成某个版本（之后同步到酒馆）
  cellar push <版本|标签> [项...] --target <酒馆> [--force]
                                         把某个版本推送到一个酒馆并固定在那里（工作区不动）
  cellar follow <项路径> [--target <酒馆>]  取消固定，改为跟随最新
  版本可以写编号前几位、HEAD、<项路径>:<标签>，或只有一项在用的标签名

编辑测试（需要酒馆页面已连接，并打开了一个角色的聊天）:
  cellar preview [--target ID] [--input 测试文本] [--full] [--json]
                                          用酒馆自己的 dryRun 组装下一条回复的提示词：token 数、触发的世界书条目
                                          预览的是酒馆里的内容，工作区未同步的修改先 cellar sync；不发给模型、不写聊天
                                          --input 作为附加指令加在末尾并参与世界书扫描；--full 打印完整提示词

AI 工具:
  cellar mcp                            以 stdio 提供 MCP 服务，给 VS Code 等 AI 客户端用（知识库、读工作区；见 docs/mcp.md）

配置文件: ${configPath()}`;

function parseArgs(argv) {
    const positional = [];
    const flags = {};
    for (let i = 0; i < argv.length; i++) {
        const arg = argv[i];
        if (arg.startsWith('--')) {
            const key = arg.slice(2);
            const next = argv[i + 1];
            if (next !== undefined && !next.startsWith('--')) { flags[key] = next; i++; } else flags[key] = true;
        } else positional.push(arg);
    }
    return { positional, flags };
}

/** `--keep regex,helper` -> ['regex', 'helper']; the companion rejects unknown names. */
/** An item path typed on the command line (\\ or a trailing / from tab completion) as the API takes it. */
function itemPath(path) {
    return path.replace(/\\/g, '/').replace(/\/$/, '');
}

function parseParts(value) {
    if (value === true) return [];
    return String(value).split(',').map(s => s.trim()).filter(Boolean);
}

const api = (config, method, path, body) => callApi(config, method, path, body);

function formatHistory({ versions, deployed }) {
    if (!versions.length) return '（还没有版本）';
    return versions.map(v => {
        const marks = [
            v.draft ? '@ 草稿' : '',
            ...v.tags.map(t => `标签 ${t.path}:${t.name}`),
            ...deployed.filter(d => d.rev === v.id || d.shownAt === v.id).map(d => `${d.label} ${d.pinned ? '固定在此' : '已部署'} ${d.path}${d.earlier ? `（较早状态 ${d.rev.slice(0, 8)}）` : ''}`),
        ].filter(Boolean);
        const when = new Date(v.time).toLocaleString();
        return `${v.id.slice(0, 8)}  ${when}  ${v.message}${marks.length ? `  [${marks.join('；')}]` : ''}\n          ${v.items.filter(p => p.includes('/')).join('、') || '（无资料项变化）'}`;
    }).join('\n');
}

function formatDiff({ from, to, items }) {
    const show = s => (s.present ? JSON.stringify(s.value).slice(0, 120) : '（无）');
    const lines = [`${from?.slice(0, 8) ?? '（空）'} -> ${to.slice(0, 8)}`];
    if (!items.length) lines.push('没有差异');
    for (const item of items) {
        lines.push(`\n${item.path}  ${{ added: '新增', removed: '删除', changed: '修改', unreadable: `无法读取：${item.error}` }[item.status]}`);
        for (const s of item.slots) lines.push(s.eolOnly ? `  ${s.label}（只有换行符不同）` : `  ${s.label}\n    - ${show(s.from)}\n    + ${show(s.to)}`);
    }
    return lines.join('\n');
}

/** Insertion position of a world info entry (world_info_position in the tavern's world-info.js; Studio's short forms). */
const WI_POSITION = ['↑Char', '↓Char', '↑AN', '↓AN', '@D', '↑EM', '↓EM', 'Outlet'];

function formatPreview(r, full) {
    const t = r.tokens ?? {};
    const lines = [
        `${r.chat?.character?.name ?? ''}  聊天 ${r.chat?.chatId || '（无）'}（${r.chat?.messages ?? 0} 条消息）  API ${r.api}${r.model ? ` · ${r.model}` : ''}`,
        `提示词 ${t.total ?? '?'} token${t.approx ? '（按内容估算）' : ''}${t.context ? ` / 上下文 ${t.context}` : ''}${t.response ? `（其中回复预留 ${t.response}）` : ''}`,
    ];
    if (r.input) lines.push(`测试输入：${r.input.slice(0, 80)}`);
    const p = r.prompt ?? {};
    if (p.sections) {
        lines.push('', '分段:');
        for (const s of p.sections) lines.push(`  ${String(s.tokens).padStart(6)}  ${s.name || s.identifier}${s.count > 1 ? `（${s.count} 条）` : ''}`);
    } else if (p.messages) {
        lines.push('', `${p.messages.length} 条消息`);
    }
    const entries = r.worldInfo?.entries ?? [];
    lines.push('', `触发的世界书条目：${entries.length}${r.worldInfo?.overflowed ? '（超出世界书预算，部分条目未加入）' : ''}`);
    for (const e of entries) {
        const pos = WI_POSITION[e.position] ?? String(e.position);
        lines.push(`  ${String(e.tokens ?? '').padStart(6)}  ${e.world} / ${e.comment || e.keys.join(',') || `#${e.uid}`}  ${pos}${e.position === 4 ? e.depth : ''}  顺序 ${e.order ?? ''}${e.constant ? '  常驻' : ''}${e.path ? `  [${e.path}]` : ''}`);
    }
    if (full) {
        lines.push('', '---- 完整提示词 ----');
        if (p.messages) for (const m of p.messages) lines.push(`[${m.role}${m.name ? ` ${m.name}` : ''}] (${m.tokens})`, m.content, '');
        else lines.push(p.text ?? '');
    }
    return lines.join('\n');
}

const HOST_NAMES = { st: 'SillyTavern', tt: 'TauriTavern' };

function pluginText(plugin) {
    return plugin === true ? '已安装 Cellar Link' : plugin === false ? '未安装 Cellar Link' : '插件状态未知';
}

/** Human-readable summary of detectTaverns() output, one block per instance. */
function formatDetection(d, serverRunning) {
    const lines = [];
    const instance = i => {
        const head = `  [${i.key}] ${i.label}${i.user && i.host === 'st' && i.users.length > 1 ? `（用户 ${i.user}）` : ''}`;
        if (i.error) return [head, `    ${i.installDir || i.dataRoot || ''}  不可用：${i.error}`];
        const state = [
            i.running ? (i.auth ? '运行中（需登录）' : '运行中') : '未运行',
            pluginText(i.plugin),
            i.connected.length ? '已连接' : serverRunning ? (i.running ? '等待连接' : '未连接') : '伴侣程序未运行',
            i.offlineReady ? (i.running ? '离线可读（运行中不可离线写回）' : '离线可用') : '离线不可用：需在该酒馆中启用过一次 Cellar Link',
        ];
        return [head, `    数据 ${i.userDir}${i.port ? `  端口 ${i.port}` : ''}`, `    ${state.join(' · ')}`];
    };
    const others = list => list.map(t => `  已连接：${t.label}（${t.origin ?? ''}）`);

    const st = d.st;
    lines.push(`SillyTavern  ${st.enabled ? '接受连接' : '已关闭（cellar use all 可重新开启）'}`);
    for (const i of st.instances) lines.push(...instance(i));
    for (const u of st.unconfigured) lines.push(`  ${u.url}  ${u.auth ? '需登录' : `v${u.version}`}  未设置目录（cellar tavern add st <安装目录>）`);
    lines.push(...others(st.otherConnections));
    if (!st.instances.length && !st.unconfigured.length && !st.otherConnections.length) lines.push('  未设置目录，也未检测到运行中的 SillyTavern');

    const tt = d.tt;
    lines.push(`TauriTavern  ${tt.enabled ? '接受连接' : '已关闭（cellar use all 可重新开启）'}`);
    for (const i of tt.instances) lines.push(...instance(i));
    lines.push(...others(tt.otherConnections));
    if (!tt.instances.length) {
        lines.push(tt.detectedDataRoot
            ? `  未设置目录；检测到数据目录 ${tt.detectedDataRoot}（cellar tavern add tt 可直接添加）`
            : '  未设置目录，也未检测到 TauriTavern');
    }
    return lines.join('\n');
}

function formatLocations(config, resolved) {
    if (!resolved.length) return '尚未设置酒馆目录。用 cellar tavern add st|tt 添加。';
    return resolved.map(l => `[${l.key}] ${l.host === 'st' ? `SillyTavern ${l.installDir}（用户 ${l.user}）` : `TauriTavern 数据 ${l.dataRoot}${l.installDir ? `，安装 ${l.installDir}` : ''}`}\n    ${l.error ? `不可用：${l.error}` : `数据 ${l.userDir}  ${l.targetId ? `target ${l.targetId}` : '尚未启用过 Cellar Link'}`}\n    酒馆未运行时：${l.offlineSync === 'write' ? '不开酒馆也同步（write）' : '等酒馆启动再同步（wait）'}`).join('\n');
}

/** Applies a locations change through the running server, or directly to the config file. */
async function updateLocations(config, locations) {
    try {
        const result = await api(config, 'POST', '/api/taverns/locations', locations);
        return result.resolved;
    } catch (error) {
        if (!(error instanceof NotRunningError)) throw error;
        config.locations = locations;
        await saveConfig(config);
        return resolveLocations(locations);
    }
}

function print(value) {
    console.log(JSON.stringify(value, null, 2));
}

/** Opens a URL in the default browser (detached; errors are reported, not thrown). */
function openBrowser(url) {
    const [cmd, args] = process.platform === 'win32' ? ['cmd', ['/c', 'start', '', url]]
        : process.platform === 'darwin' ? ['open', [url]] : ['xdg-open', [url]];
    try {
        const child = spawn(cmd, args, { detached: true, stdio: 'ignore', windowsHide: true });
        child.on('error', () => console.log(`请手动在浏览器中打开 ${url}`));
        child.unref();
    } catch {
        console.log(`请手动在浏览器中打开 ${url}`);
    }
}

/** True when a TavernCellar companion already answers on the configured port. */
async function studioRunning(url) {
    try {
        const res = await fetch(url, { method: 'HEAD', signal: AbortSignal.timeout(1500) });
        return res.ok;
    } catch {
        return false;
    }
}

async function main() {
    const [command = 'help', ...rest] = process.argv.slice(2);
    const { positional, flags } = parseArgs(rest);
    const config = await loadConfig();
    const target = typeof flags.target === 'string' ? flags.target : undefined;

    switch (command) {
        case 'init': {
            const dir = resolve(positional[0] ?? config.workspace ?? defaultWorkspaceDir());
            const ws = await Workspace.init(dir);
            config.workspace = ws.root;
            await saveConfig(config);
            console.log(`工作区已就绪: ${ws.root}`);
            return;
        }
        case 'serve': {
            if (flags.port) config.port = Number(flags.port);
            const dir = typeof flags.workspace === 'string' ? resolve(flags.workspace) : config.workspace;
            if (!dir) throw new Error('没有工作区。先运行 cellar init [目录]，或使用 --workspace');
            const ws = await Workspace.init(dir);
            const server = await startServer({ config, workspace: ws, log: msg => console.log(`[${new Date().toLocaleTimeString()}] ${msg}`) });
            console.log('在酒馆中启用 Cellar Link 后会自动连接，无需令牌。\n');
            console.log(formatDetection(await detectTaverns({ config }), true));
            const stop = async () => { await server.close(); process.exit(0); };
            process.on('SIGINT', stop);
            process.on('SIGTERM', stop);
            return;
        }
        case 'studio': {
            const url = `http://127.0.0.1:${config.port}${STUDIO_PATH}`;
            const open = !flags['no-open'];
            if (await studioRunning(url)) {
                console.log(`伴侣程序已在运行：${url}`);
                if (open) openBrowser(url);
                return;
            }
            let dir = config.workspace;
            if (!dir) {
                dir = defaultWorkspaceDir();
                console.log(`尚未设置工作区，使用默认目录 ${dir}（可用 cellar init <目录> 更改）`);
            }
            const ws = await Workspace.init(dir);
            if (config.workspace !== ws.root) { config.workspace = ws.root; await saveConfig(config); }
            let server;
            try {
                server = await startServer({ config, workspace: ws, log: msg => console.log(`[${new Date().toLocaleTimeString()}] ${msg}`) });
            } catch (error) {
                if (error.code === 'EADDRINUSE') throw new Error(`端口 ${config.port} 已被其他程序占用。可在 ${configPath()} 中修改 port`);
                throw error;
            }
            console.log(`\nCellar Studio：${url}`);
            console.log('关闭此窗口即停止伴侣程序。\n');
            console.log(formatDetection(await detectTaverns({ config }), true));
            if (open) openBrowser(url);
            const stop = async () => { await server.close(); process.exit(0); };
            process.on('SIGINT', stop);
            process.on('SIGTERM', stop);
            return;
        }
        case 'detect': {
            let detection;
            let running = true;
            try {
                detection = await api(config, 'GET', '/api/detect');
            } catch (error) {
                if (!(error instanceof NotRunningError)) throw error;
                running = false;
                detection = await detectTaverns({ config });
            }
            if (flags.json) print(detection);
            else console.log(formatDetection(detection, running));
            return;
        }
        case 'use': {
            const [which] = positional;
            if (!['st', 'tt', 'all'].includes(which)) throw new Error('用法: cellar use <st|tt|all>');
            const taverns = { st: which !== 'tt', tt: which !== 'st' };
            try {
                await api(config, 'POST', '/api/taverns', taverns);
            } catch (error) {
                if (!(error instanceof NotRunningError)) throw error;
                config.taverns = taverns;
                await saveConfig(config);
            }
            console.log(`SillyTavern: ${taverns.st ? '接受连接' : '已关闭'}；TauriTavern: ${taverns.tt ? '接受连接' : '已关闭'}`);
            return;
        }
        case 'status':
            print(await api(config, 'GET', '/api/status'));
            return;
        case 'tavern': {
            const [sub, host, dir] = positional;
            const locations = structuredClone(config.locations);
            if (sub === 'list' || !sub) {
                console.log(formatLocations(config, await resolveLocations(config.locations)));
                return;
            }
            if (sub === 'add' && host === 'st') {
                if (!dir) throw new Error('用法: cellar tavern add st <安装目录> [--user 用户]');
                const entry = { dir: resolve(dir) };
                if (typeof flags.user === 'string') entry.user = flags.user;
                locations.st = locations.st.filter(l => !(l.dir === entry.dir && (l.user ?? 'default-user') === (entry.user ?? 'default-user')));
                locations.st.push(entry);
            } else if (sub === 'add' && host === 'tt') {
                const data = typeof flags.data === 'string' ? resolve(flags.data) : await detectTtDataRoot();
                if (!data) throw new Error('未能自动识别 TauriTavern 数据目录，请用 --data 指定');
                const entry = { install: typeof flags.install === 'string' ? resolve(flags.install) : '', data };
                locations.tt = locations.tt.filter(l => l.data !== entry.data);
                locations.tt.push(entry);
            } else if (sub === 'remove' && /^(st|tt):\d+$/.test(host ?? '')) {
                const [h, index] = host.split(':');
                if (!locations[h][Number(index)]) throw new Error(`没有 ${host}`);
                locations[h].splice(Number(index), 1);
            } else if (sub === 'offline' && /^(st|tt):\d+$/.test(host ?? '') && ['wait', 'write'].includes(dir)) {
                const [h, index] = host.split(':');
                if (!locations[h][Number(index)]) throw new Error(`没有 ${host}`);
                if (dir === 'write') locations[h][Number(index)].offlineSync = 'write';
                else delete locations[h][Number(index)].offlineSync;
                let resolved;
                try {
                    resolved = (await api(config, 'POST', '/api/taverns/offline-sync', { key: host, mode: dir })).resolved;
                } catch (error) {
                    if (!(error instanceof NotRunningError)) throw error;
                    config.locations = locations;
                    await saveConfig(config);
                    resolved = await resolveLocations(locations);
                }
                config.locations = locations;
                console.log(formatLocations(config, resolved));
                return;
            } else {
                throw new Error('用法: cellar tavern list | add st <安装目录> [--user 用户] | add tt [--data 目录] [--install 目录] | remove <st:N|tt:N> | offline <st:N|tt:N> <wait|write>');
            }
            config.locations = locations;
            console.log(formatLocations(config, await updateLocations(config, locations)));
            return;
        }
        case 'catalog': {
            const [kind, query] = positional;
            if (!kind) throw new Error('用法: cellar catalog <character|lorebook> [搜索词]');
            print(await api(config, 'POST', '/api/catalog', { target, kind, query, offset: Number(flags.offset ?? 0), limit: Number(flags.limit ?? 50) }));
            return;
        }
        case 'checkout': {
            const [kind, id] = positional;
            if (!kind || !id) throw new Error('用法: cellar checkout <character|lorebook> <id>');
            print(await api(config, 'POST', '/api/checkout', { target, kind, id, withWorld: Boolean(flags['with-world']), ...(flags.keep !== undefined ? { exclude: parseParts(flags.keep) } : {}), ...(typeof flags.folder === 'string' ? { folder: flags.folder } : {}) }));
            return;
        }
        case 'create': {
            const [kind, name] = positional;
            if (!kind || (kind !== 'regex' && !name)) throw new Error('用法: cellar create <character|lorebook|preset|regex> [名称] [--world 世界书名] [--folder 项目]');
            print(await api(config, 'POST', '/api/create', { kind, name, ...(typeof flags.world === 'string' ? { world: flags.world } : {}), ...(typeof flags.folder === 'string' ? { folder: flags.folder } : {}) }));
            return;
        }
        case 'move': {
            const [path, folder] = positional;
            if (!path) throw new Error('用法: cellar move <项路径> [项目文件夹]');
            const r = await api(config, 'POST', '/api/move', { path: itemPath(path), folder: folder ?? '' });
            console.log(r.result === 'moved' ? `已把 ${r.from} 移到 ${r.path}` : `${r.path} 已经在那里`);
            return;
        }
        case 'rename': {
            const [path, name] = positional;
            if (!path || !name) throw new Error('用法: cellar rename <项路径> <新名称> [--with-world]');
            print(await api(config, 'POST', '/api/rename', { path: itemPath(path), name, withWorld: Boolean(flags['with-world']) }));
            return;
        }
        case 'avatar': {
            const [path, file] = positional;
            if (!path || !file) throw new Error('用法: cellar avatar <项路径> <图片.png>');
            const image = (await readFile(resolve(file))).toString('base64');
            print(await api(config, 'POST', '/api/avatar', { path: itemPath(path), image }));
            return;
        }
        case 'import': {
            if (!positional.length) throw new Error('用法: cellar import <源文件夹 | 文件.png/.json ...> [--folder 项目文件夹] [--kind 类型] [--api 预设类型]');
            const folder = typeof flags.folder === 'string' ? { folder: flags.folder } : {};
            const first = await stat(resolve(positional[0])).catch(() => null);
            if (first?.isDirectory()) {
                const r = await api(config, 'POST', '/api/import', { source: resolve(positional[0]), ...folder });
                for (const x of r.items) console.log(x.error ? `  未导入 ${x.source}：${x.error}` : `  ${x.source} -> ${x.path}`);
                return;
            }
            // Tavern files (character cards, lorebooks, presets, regex scripts): one request each, like Studio.
            for (const file of positional) {
                const content = (await readFile(resolve(file))).toString('base64');
                const one = { name: basename(file), content, ...(typeof flags.kind === 'string' ? { kind: flags.kind } : {}), ...(typeof flags.api === 'string' ? { apiId: flags.api } : {}) };
                const r = await api(config, 'POST', '/api/import/files', { files: [one], ...folder });
                for (const x of r.items) console.log(x.error ? `  未导入 ${x.file}：${x.error}` : `  ${x.file} -> ${x.path}`);
            }
            return;
        }
        case 'publish': {
            const [path, name] = positional;
            if (!path || !name) throw new Error('用法: cellar publish <项路径> <名称> [--target ID] [--with-world]');
            print(await api(config, 'POST', '/api/publish', { path: itemPath(path), name, target, withWorld: Boolean(flags['with-world']) }));
            return;
        }
        case 'bind': {
            const [path, id] = positional;
            if (!path || !id) throw new Error('用法: cellar bind <项路径> <id> [--target ID]');
            print(await api(config, 'POST', '/api/bind', { path: itemPath(path), id, target }));
            return;
        }
        case 'layout': {
            const [path] = positional;
            if (!path) throw new Error('用法: cellar layout <项路径> [--keep 部分,部分]');
            print(await api(config, 'POST', '/api/layout', { path: itemPath(path), exclude: flags.keep === undefined ? [] : parseParts(flags.keep) }));
            return;
        }
        case 'sync':
        case 'pull': {
            const [path] = positional;
            if (!path) throw new Error(`用法: cellar ${command} <项路径>`);
            print(await api(config, 'POST', `/api/${command}`, { path: itemPath(path), target, force: Boolean(flags.force) }));
            return;
        }
        case 'auto': {
            const [path, mode] = positional;
            if (!path || !['on', 'off'].includes(mode)) throw new Error('用法: cellar auto <项路径> <on|off>');
            print(await api(config, 'POST', '/api/auto-sync', { path: itemPath(path), target, enabled: mode === 'on' }));
            return;
        }
        case 'remove': {
            const [path] = positional;
            if (!path) throw new Error('用法: cellar remove <项路径> [--keep-files]');
            const r = await api(config, 'POST', '/api/remove', { path: itemPath(path), keepFiles: Boolean(flags['keep-files']) });
            console.log(`已从工作区移除 ${r.path}（酒馆里的内容不受影响）`);
            if (r.kept?.length) console.log(`  文件夹中保留了你自己的文件：${r.kept.join('、')}`);
            return;
        }
        case 'log': {
            const path = (positional[0] === undefined ? undefined : itemPath(positional[0]));
            const h = await api(config, 'POST', '/api/history', { path, limit: Number(flags.limit ?? 30) });
            console.log(formatHistory(h));
            return;
        }
        case 'describe': {
            const [message, rev] = positional;
            const r = await api(config, 'POST', '/api/history/describe', { message: message ?? '', rev });
            console.log(r.id ? `${rev ? '版本' : '草稿'}说明已更新 ${r.id.slice(0, 8)}` : '没有修改');
            return;
        }
        case 'commit': {
            const [message, ...paths] = positional;
            if (!message) throw new Error('用法: cellar commit "说明" [项路径...]');
            const r = await api(config, 'POST', '/api/history/commit', { message, paths: paths.length ? paths.map(p => itemPath(p)) : undefined });
            console.log(`已记录版本 ${r.id.slice(0, 8)}`);
            return;
        }
        case 'tag': {
            // `--delete <name>` takes the next word as its value: put it back in front.
            if (typeof flags.delete === 'string') positional.unshift(flags.delete);
            const [name, rawPath, rev] = positional;
            if (!name || !rawPath) throw new Error('用法: cellar tag <名称> <项路径> [版本]；删除: cellar tag --delete <名称> <项路径>');
            const path = itemPath(rawPath);
            if (flags.delete) {
                await api(config, 'POST', '/api/history/untag', { name, path });
                console.log(`已删除 ${path} 的标签 ${name}`);
                return;
            }
            const r = await api(config, 'POST', '/api/history/tag', { name, path, rev });
            console.log(`标签 ${r.path}:${r.name} -> ${r.id.slice(0, 8)}`);
            return;
        }
        case 'diff': {
            const [from, to, path] = positional;
            if (!from) throw new Error('用法: cellar diff <版本A> [版本B] [项路径]');
            console.log(formatDiff(await api(config, 'POST', '/api/history/diff', { from, to: to || undefined, path: (path === undefined ? undefined : itemPath(path)) })));
            return;
        }
        case 'restore': {
            const [rev, path] = positional;
            if (!rev || !path) throw new Error('用法: cellar restore <版本> <项路径>');
            const r = await api(config, 'POST', '/api/history/restore', { rev, path: itemPath(path) });
            console.log(`${r.path} 已恢复到 ${r.rev.slice(0, 8)}；用 cellar sync ${r.path} 同步到酒馆`);
            return;
        }
        case 'push': {
            const [rev, ...paths] = positional;
            if (!rev || !target) throw new Error('用法: cellar push <版本|标签> [项路径...] --target <酒馆> [--force]');
            const r = await api(config, 'POST', '/api/push', { rev, target, paths: paths.length ? paths.map(p => itemPath(p)) : undefined, force: Boolean(flags.force) });
            console.log(`推送 ${r.name}（${r.rev.slice(0, 8)}）到 ${r.target.slice(0, 8)}`);
            for (const x of r.results) {
                const text = x.result === 'pushed' ? `已推送，固定在 ${r.name}` : x.result === 'tavern-changed' ? `未推送：酒馆里有新的修改（可先取回，或用 --force 覆盖）` : `失败：${x.error}`;
                console.log(`  ${x.path}  ${text}`);
            }
            if (r.results.some(x => x.result !== 'pushed')) process.exitCode = 1;
            return;
        }
        case 'follow': {
            const [path] = positional;
            if (!path) throw new Error('用法: cellar follow <项路径> [--target <酒馆>]');
            const r = await api(config, 'POST', '/api/follow', { path: itemPath(path), target });
            console.log(`${r.path} 在 ${r.target.slice(0, 8)} 改为跟随最新${r.sync ? `（同步：${r.sync}${r.error ? ` ${r.error}` : ''}）` : ''}`);
            return;
        }
        case 'preview': {
            const r = await api(config, 'POST', '/api/preview', { target, input: typeof flags.input === 'string' ? flags.input : undefined });
            if (flags.json) { print(r); return; }
            console.log(formatPreview(r, Boolean(flags.full)));
            return;
        }
        case 'mcp': {
            // MCP server on stdio for AI clients (docs/mcp.md). Config is re-read per call: the companion may restart or
            // change port while the client keeps this process. Nothing is written to stdout except protocol messages.
            const logFile = join(cellarHome(), 'mcp.log');
            const log = line => appendFile(logFile, `[${new Date().toISOString()}] ${line}\n`).catch(() => {});
            log('started');
            await serveStdio(createTools({ config: loadConfig }), { log });
            log('stopped');
            return;
        }
        case 'help':
        case '--help':
        case '-h':
            console.log(USAGE);
            return;
        default:
            console.error(`未知命令: ${command}\n`);
            console.log(USAGE);
            process.exitCode = 2;
    }
}

main().catch(error => {
    console.error(`错误: ${error.message}`);
    process.exitCode = 1;
});
