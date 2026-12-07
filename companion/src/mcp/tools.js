/**
 * Tools of `cellar mcp` (docs/mcp.md §5). Knowledge tools read companion/knowledge/ directly; the others call the
 * companion's control API, so all workspace logic stays in one place. Each tool returns plain text sized for the
 * client's per-result budget (about 4000 tokens): long text is paged with `offset`.
 */
import { callApi } from '../client.js';
import { formatIndex, loadDocs, PAGE_CHARS, readDoc } from './docs.js';

const READ = { readOnlyHint: true };
/** Writes go to the workspace draft only (undoable); syncing to a tavern stays the user's (docs/mcp.md §6). */
const WRITE = { readOnlyHint: false, destructiveHint: true };
const ADD = { readOnlyHint: false, destructiveHint: false };

/** Pages a long text: { text, nextOffset }; the hint tells the model how to continue. */
export function page(text, offset, continueWith) {
    const start = Math.max(0, Math.floor(Number(offset) || 0));
    if (start && start >= text.length) throw new Error(`offset ${start} 超出长度 ${text.length}`);
    const end = Math.min(text.length, start + PAGE_CHARS);
    const more = end < text.length ? `\n\n[未完：共 ${text.length} 字符，已读到 ${end}。继续读：${continueWith(end)}]` : '';
    return `${text.slice(start, end)}${more}`;
}

const STATUS = { 'in-sync': '一致', 'local-changes': '工作区有修改未同步', 'tavern-changes': '酒馆里有修改未取回', 'both-changed': '两边都改了', conflict: '冲突', invalid: '文件无法解析' };
const KIND = { character: '角色卡', lorebook: '世界书', regex: '全局正则', preset: '预设' };

function formatItems(status) {
    const draft = new Set(status.draft?.items ?? []);
    const lines = [`工作区：${status.items.length} 项${draft.size ? `；草稿（未存档的修改）涉及 ${draft.size} 项` : ''}。路径用于其他工具的 path 参数。`, ''];
    for (const item of status.items) {
        const facts = [KIND[item.kind] ?? item.kind];
        if (item.name && item.name !== item.path.split('/')[1]) facts.push(`名称「${item.name}」`);
        if (draft.has(item.path)) facts.push('草稿里有修改');
        if (item.error) facts.push(`文件无法解析：${item.error}`);
        if (item.world) facts.push(`绑定世界书「${item.world.name}」${item.world.path ? `（${item.world.path}）` : '（不在工作区）'}`);
        if (item.frameworks?.length) facts.push(`依赖：${item.frameworks.map(f => f.name).join('、')}`);
        const taverns = item.bindings.map(b => STATUS[b.status] ?? b.status);
        facts.push(taverns.length ? `酒馆：${taverns.join('；')}` : '未绑定酒馆');
        lines.push(`- ${item.path}  ${facts.join('，')}`);
    }
    return lines.join('\n');
}

function formatFiles({ path, files }) {
    const lines = [`${path} 的文件（file 参数用这里的相对路径）：`];
    for (const f of files) lines.push(`- ${f.rel}  ${f.size} 字节${f.readOnly ? '，由 TavernCellar 维护，不要改' : f.owned ? '' : '，用户自己的文件（不进卡）'}`);
    return lines.join('\n');
}

function formatHistory({ draft, versions }) {
    if (!versions.length) return '（还没有存档）';
    const lines = draft?.items?.length ? [`草稿里有未存档的修改：${draft.items.join('、')}`, ''] : [];
    for (const v of versions) {
        const tags = v.tags.map(t => `标签 ${t.name}`);
        lines.push(`${v.id.slice(0, 8)}  ${new Date(v.time).toLocaleString()}  ${v.draft ? '[草稿] ' : ''}${v.message || '（未写说明）'}${tags.length ? `  [${tags.join('、')}]` : ''}`);
        lines.push(`          ${v.items.filter(p => p.includes('/')).join('、') || '（无资料项变化）'}`);
    }
    return lines.join('\n');
}

function formatDiff({ from, to, items }) {
    const show = s => (s.present ? (typeof s.value === 'string' ? s.value : JSON.stringify(s.value, null, 1)) : '（无）');
    const lines = [`${from?.slice(0, 8) ?? '（空）'} → ${to.slice(0, 8)}`];
    if (!items.length) lines.push('没有差异');
    for (const item of items) {
        lines.push('', `## ${item.path}  ${{ added: '新增', removed: '删除', changed: '修改', unreadable: `无法读取：${item.error}` }[item.status]}`);
        for (const s of item.slots) {
            if (s.eolOnly) { lines.push(`### ${s.label}（只有换行符不同）`); continue; }
            lines.push(`### ${s.label}`, '--- 旧', show(s.from), '+++ 新', show(s.to));
        }
    }
    return lines.join('\n');
}

// Script hits and macros come first: they are short and are what the model checks first; a UI regex makes the
// display stage a whole HTML document, which then pages.
function formatRegexTest({ stages, scripts, macros }) {
    const lines = ['## 脚本'];
    for (const s of scripts) {
        const scope = s.markdownOnly ? '仅格式显示' : s.promptOnly ? '仅格式提示词' : '写入存档';
        const state = s.error ? `错误：${s.error}` : s.disabled ? '已禁用' : Object.entries(s.hit).filter(([, v]) => v).length ? `命中（${Object.entries(s.hit).filter(([, v]) => v).map(([k]) => ({ stored: '存档', display: '显示', prompt: '发给 AI' })[k]).join('、')}）` : '未命中';
        lines.push(`- ${s.source}「${s.name}」 作用于${scope}，placement [${s.placement.join(', ')}]：${state}`);
    }
    if (macros.length) lines.push('', `未展开的宏（这里只展开 {{char}} {{user}} {{newline}} {{random}} {{roll}}，酒馆里会按实际值替换）：${macros.join(' ')}`);
    lines.push('', '## 三个阶段的结果', '### 写入存档（两个「仅…」都不勾的脚本）', stages.stored, '### 显示（再经「仅格式显示」的脚本，之后按 Markdown 渲染）', stages.display, '### 发给 AI（再经「仅格式提示词」的脚本）', stages.prompt);
    return lines.join('\n');
}

const written = (r, what) => `${what}。${r.hash ? `新 hash: ${r.hash}。` : ''}${r.error ? `\n注意：这一项现在无法解析（${r.error}），同步会被挡住，请修好。` : ''}`;

const str = description => ({ type: 'string', description });
const offset = { type: 'integer', minimum: 0, description: '从第几个字符开始读（上一页给出的位置）' };

/**
 * @param {{ config: () => Promise<{port:number, token:string}>, knowledgeDir?: string }} deps
 * @returns {Array<{name:string, description:string, inputSchema:object, annotations:object, run:(args:object)=>Promise<string>}>}
 */
export function createTools({ config, knowledgeDir }) {
    const api = async (method, path, body) => callApi(await config(), method, path, body, { 'X-Cellar-Client': 'mcp' });
    return [
        {
            name: 'docs_index',
            description: 'TavernCellar 知识库目录：人物资料、世界书、正则、角色卡界面、工作区文件格式的写法指南与渲染事实。处理角色卡、世界书、正则或界面任务前先调用，再用 docs_read 按需读取。',
            inputSchema: { type: 'object', properties: {}, additionalProperties: false },
            annotations: READ,
            run: async () => formatIndex(await loadDocs(knowledgeDir)),
        },
        {
            name: 'docs_read',
            description: '读取知识库中的一份文档或其中一节。id 来自 docs_index，例如 "lorebook"；加 #小节名 只读一节，例如 "card-ui/patterns#选路线"。内容较长时分页，按结果末尾提示的 offset 继续读。',
            inputSchema: { type: 'object', properties: { id: str('文档 id，可带 #小节名'), offset }, required: ['id'], additionalProperties: false },
            annotations: READ,
            run: async ({ id, offset: at }) => readDoc(await loadDocs(knowledgeDir), id, at).text,
        },
        {
            name: 'items_list',
            description: '列出工作区里的资料项（角色卡、世界书、全局正则、预设）：路径、类型、草稿里有没有修改、文件能否解析、绑定的世界书、依赖的脚本框架。',
            inputSchema: { type: 'object', properties: {}, additionalProperties: false },
            annotations: READ,
            run: async () => formatItems(await api('GET', '/api/status')),
        },
        {
            name: 'item_files',
            description: '列出一项由哪些文件组成（相对路径与大小）。角色卡的各字段、其他开场、世界书的每个条目都是单独的文件；先看这里再用 file_read 读具体文件。',
            inputSchema: { type: 'object', properties: { path: str('资料项路径，如 characters/Alice') }, required: ['path'], additionalProperties: false },
            annotations: READ,
            run: async ({ path }) => formatFiles(await api('POST', '/api/item/files', { path })),
        },
        {
            name: 'file_read',
            description: '读取资料项里的一个文件，返回全文与 hash（以后修改这个文件时要带上 hash）。长文件分页。',
            inputSchema: { type: 'object', properties: { path: str('资料项路径'), file: str('项内相对路径，如 description.md、entries/0001-主角.md'), offset }, required: ['path', 'file'], additionalProperties: false },
            annotations: READ,
            run: async ({ path, file, offset: at }) => {
                const r = await api('POST', '/api/item/file', { path, file });
                return `${r.path}/${r.file}  hash: ${r.hash}\n\n${page(r.text, at, end => `file_read({ path: "${path}", file: "${file}", offset: ${end} })`)}`;
            },
        },
        {
            name: 'history_list',
            description: '一项（或整个工作区）的存档列表：编号、时间、说明、标签，以及草稿里有未存档修改的项。编号可用于 history_diff。',
            inputSchema: { type: 'object', properties: { path: str('资料项路径；不填为整个工作区'), limit: { type: 'integer', minimum: 1, maximum: 100, description: '最多列出几个，默认 20' } }, additionalProperties: false },
            annotations: READ,
            run: async ({ path, limit = 20 }) => formatHistory(await api('POST', '/api/history', { path, limit })),
        },
        {
            name: 'history_diff',
            description: '按字段对比两个存档之间的差异（to 不填为最新存档）。版本可写编号前几位或 HEAD。',
            inputSchema: { type: 'object', properties: { from: str('旧版本'), to: str('新版本，默认 HEAD'), path: str('只看这一项'), offset }, required: ['from'], additionalProperties: false },
            annotations: READ,
            run: async ({ from, to, path, offset: at }) => page(formatDiff(await api('POST', '/api/history/diff', { from, to, path })), at, end => `history_diff({ from: "${from}"${to ? `, to: "${to}"` : ''}${path ? `, path: "${path}"` : ''}, offset: ${end} })`),
        },
        {
            name: 'regex_test',
            description: '用酒馆的正则语义处理一段文本，给出「写入存档 / 显示 / 发给 AI」三个阶段的结果和每条脚本是否命中。给 path 用这一项的正则（角色卡默认先跑工作区的全局正则），或给 script 试一条还没写进文件的脚本。',
            inputSchema: {
                type: 'object',
                properties: {
                    text: str('要处理的文本（例如一条 AI 回复或开场白）'),
                    path: str('角色卡或全局正则的路径'),
                    only: { type: 'integer', minimum: 1, description: '只试 path 里的第几条（文件名编号顺序）' },
                    script: { type: 'object', description: '一条正则脚本（字段同 regex/NN-名称.json，加上 replaceString），按启用处理' },
                    placement: { type: 'integer', description: '文本的来源：1 用户输入，2 AI 输出（默认），3 快捷命令，5 世界书，6 推理' },
                    depth: { type: 'integer', minimum: 0, description: '消息深度，0 为最新一条（默认）' },
                    withGlobal: { type: 'boolean', description: '角色卡是否先跑全局正则，默认 true' },
                    user: str('{{user}} 的值，默认 User'),
                    offset,
                },
                required: ['text'],
                additionalProperties: false,
            },
            annotations: READ,
            run: async ({ offset: at, ...args }) => page(formatRegexTest(await api('POST', '/api/regex/test', args)), at, end => `用同样的参数再调用 regex_test，加上 offset: ${end}`),
        },
        {
            name: 'file_write',
            description: '写资料项里的一个文件。改已有文件时必须带 file_read 拿到的 hash（不符说明文件在别处被改过，重新读后再改）；新建文件（如 alternate_greetings/03.md、entries/新条目.md、regex/03-名称.json）不带 hash。只写进工作区草稿，用户可以撤回。文件格式见 docs_read("workspace")。',
            inputSchema: { type: 'object', properties: { path: str('资料项路径'), file: str('项内相对路径'), text: str('文件的完整新内容'), hash: str('file_read 给出的 hash；新建文件不填') }, required: ['path', 'file', 'text'], additionalProperties: false },
            annotations: WRITE,
            run: async ({ path, file, text, hash }) => written(await api('PUT', '/api/item/file', { path, file, text, hash }), `已写入 ${path}/${file}`),
        },
        {
            name: 'file_delete',
            description: '删除资料项里的一个文件（一条其他开场、一个世界书条目、正则的一半等），带 file_read 拿到的 hash。删正则要把 .json 和 .replace.txt 都删掉。用户可以撤回。',
            inputSchema: { type: 'object', properties: { path: str('资料项路径'), file: str('项内相对路径'), hash: str('file_read 给出的 hash') }, required: ['path', 'file', 'hash'], additionalProperties: false },
            annotations: WRITE,
            run: async ({ path, file, hash }) => written(await api('POST', '/api/item/file/delete', { path, file, hash }), `已删除 ${path}/${file}`),
        },
        {
            name: 'lorebook_edit',
            description: '结构化地增删改世界书条目（与 Studio 的世界书编辑同一条路），比手写 YAML 头可靠：新条目自动编号、按模板补齐字段。字段名与含义见 docs_read("lorebook#字段")。一次可以做多个操作，作为一步撤回。',
            inputSchema: {
                type: 'object',
                properties: {
                    path: str('世界书路径，如 lorebooks/MyWorld'),
                    ops: {
                        type: 'array',
                        minItems: 1,
                        description: '操作列表。create：{op:"create", entry:{key:["王都"], comment:"城市", content:"…", order:100, ...}}；set：{op:"set", uid:3, patch:{字段:新值}, unset:["要改回模板默认的字段"]}；delete：{op:"delete", uid:3}',
                        items: {
                            type: 'object',
                            properties: {
                                op: { type: 'string', enum: ['create', 'set', 'delete'] },
                                uid: { type: 'integer', description: 'set / delete 的条目 uid（条目文件 YAML 头里的 uid）' },
                                entry: { type: 'object', description: 'create 的字段' },
                                patch: { type: 'object', description: 'set 要改的字段' },
                                unset: { type: 'array', items: { type: 'string' } },
                            },
                            required: ['op'],
                        },
                    },
                },
                required: ['path', 'ops'],
                additionalProperties: false,
            },
            annotations: WRITE,
            run: async ({ path, ops }) => {
                const { hash } = await api('POST', '/api/item', { path });
                const r = await api('POST', '/api/item/entries', { path, hash, ops });
                return `已修改 ${path}（${ops.length} 个操作）。${r.created.length ? `新条目 uid：${r.created.join('、')}。` : ''}用 item_files 可以看到对应的条目文件。`;
            },
        },
        {
            name: 'item_create',
            description: '在工作区新建一张角色卡或一本世界书（不绑定酒馆；发布到酒馆由用户在 Cellar Studio 里做）。角色卡可同时建立它绑定的世界书。',
            inputSchema: { type: 'object', properties: { kind: { type: 'string', enum: ['character', 'lorebook'] }, name: str('名称'), world: str('角色卡绑定的世界书名（可选；工作区没有时一并新建）'), folder: str('放进哪个项目文件夹（可选）') }, required: ['kind', 'name'], additionalProperties: false },
            annotations: ADD,
            run: async args => {
                const r = await api('POST', '/api/create', args);
                return `已新建 ${r.path}${r.world ? `；绑定世界书 ${r.world.path}${r.world.created ? '（新建）' : '（已有）'}` : ''}。`;
            },
        },
        {
            name: 'item_undo',
            description: '撤回一项最近一步修改（与 Studio 检查栏的「撤回」是同一组步骤，用户和 AI 的修改都在里面）。',
            inputSchema: { type: 'object', properties: { path: str('资料项路径') }, required: ['path'], additionalProperties: false },
            annotations: WRITE,
            run: async ({ path }) => {
                const r = await api('POST', '/api/item/undo', { path });
                return `已撤回 ${path} 的一步修改。${r.undo ? '还可以继续撤回。' : '没有更早的步骤了。'}`;
            },
        },
        {
            name: 'history_commit',
            description: '存档：把选中的项（不填为草稿里全部）记录为一个版本，带说明。只在用户要求存档时调用。',
            inputSchema: { type: 'object', properties: { message: str('这次修改的说明'), paths: { type: 'array', items: { type: 'string' }, description: '要记录的项路径' } }, required: ['message'], additionalProperties: false },
            annotations: ADD,
            run: async args => `已存档：${(await api('POST', '/api/history/commit', args)).id.slice(0, 8)}。`,
        },
        {
            name: 'version_restore',
            description: '把一项恢复到某个存档（编号来自 history_list）。恢复本身进草稿，可以撤回。',
            inputSchema: { type: 'object', properties: { path: str('资料项路径'), rev: str('存档编号（前几位即可）') }, required: ['path', 'rev'], additionalProperties: false },
            annotations: WRITE,
            run: async ({ path, rev }) => { await api('POST', '/api/history/restore', { path, rev }); return `已把 ${path} 恢复到 ${rev}。`; },
        },
    ];
}
