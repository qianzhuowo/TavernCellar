/**
 * Tools of `cellar mcp` (docs/mcp.md §5). Knowledge tools read companion/knowledge/ directly; the others call the
 * companion's control API, so all workspace logic stays in one place. Each tool returns plain text sized for the
 * client's per-result budget (about 4000 tokens): long text is paged with `offset`.
 */
import { callApi } from '../client.js';
import { formatIndex, loadDocs, PAGE_CHARS, readDoc } from './docs.js';

const READ = { readOnlyHint: true };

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
    ];
}
