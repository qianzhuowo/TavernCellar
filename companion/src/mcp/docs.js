/**
 * The AI knowledge base (companion/knowledge/): Markdown files with a YAML head (id, title, summary, when). The index
 * is built from those heads and the `## ` headings, so there is no second list to keep in step. See docs/mcp.md §4.
 */
import { readdir, readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { join, relative, sep } from 'node:path';
import yaml from 'js-yaml';

export const KNOWLEDGE_DIR = fileURLToPath(new URL('../../knowledge/', import.meta.url));

/** Characters per docs_read page: the client keeps about 4000 tokens of one tool result. */
export const PAGE_CHARS = 6000;

const HEAD = /^---\r?\n([\s\S]*?)\r?\n---\r?\n/;
const HEADING = /^## +(.+?)\s*$/gm;

async function markdownFiles(dir) {
    const out = [];
    for (const entry of await readdir(dir, { withFileTypes: true })) {
        const path = join(dir, entry.name);
        if (entry.isDirectory()) out.push(...await markdownFiles(path));
        else if (entry.name.endsWith('.md')) out.push(path);
    }
    return out.sort();
}

/** All documents: { id, title, summary, when, body, sections: [{ title, start, end }] }. Throws on a malformed head. */
export async function loadDocs(dir = KNOWLEDGE_DIR) {
    const docs = [];
    for (const file of await markdownFiles(dir)) {
        const name = relative(dir, file).split(sep).join('/');
        const text = (await readFile(file, 'utf8')).replace(/\r\n/g, '\n');
        const match = HEAD.exec(text);
        if (!match) throw new Error(`knowledge/${name}: missing YAML head`);
        const head = yaml.load(match[1]);
        for (const key of ['id', 'title', 'summary', 'when']) {
            if (typeof head?.[key] !== 'string' || !head[key].trim()) throw new Error(`knowledge/${name}: head needs "${key}"`);
        }
        if (docs.some(d => d.id === head.id)) throw new Error(`knowledge/${name}: duplicate id ${head.id}`);
        const body = text.slice(match[0].length);
        const starts = [...body.matchAll(HEADING)].map(m => ({ title: m[1], start: m.index }));
        const sections = starts.map((s, i) => ({ ...s, end: starts[i + 1]?.start ?? body.length }));
        docs.push({ id: head.id, title: head.title, summary: head.summary, when: head.when, body, sections });
    }
    return docs;
}

export function formatIndex(docs) {
    const lines = [
        `TavernCellar 知识库：${docs.length} 份文档。用 docs_read 读取，id 后可加 #小节名 只读一节（例如 lorebook#关键词）。`,
        '',
    ];
    for (const d of docs) {
        lines.push(`## ${d.id} — ${d.title}`, `内容：${d.summary}`, `何时读：${d.when}`);
        if (d.sections.length) lines.push(`小节：${d.sections.map(s => s.title).join(' / ')}`);
        lines.push('');
    }
    return lines.join('\n').trimEnd();
}

/** "1. 选路线" and "选路线" name the same section. */
const bare = title => title.replace(/^[\d.]+\s*/, '').trim();

/** The section of `doc` named `name`: exact title, then title without its number, then a unique partial match. */
export function findSection(doc, name) {
    const wanted = name.trim();
    const exact = doc.sections.filter(s => s.title === wanted);
    if (exact.length) return exact[0];
    const same = doc.sections.filter(s => bare(s.title) === bare(wanted));
    if (same.length === 1) return same[0];
    const partial = doc.sections.filter(s => s.title.includes(wanted));
    if (partial.length === 1) return partial[0];
    const list = doc.sections.map(s => s.title).join(' / ') || '（这份文档没有小节）';
    throw new Error(`${doc.id} 里${partial.length > 1 ? '有多个小节匹配' : '没有小节'}「${wanted}」。可用的小节：${list}`);
}

/**
 * One page of `id` (optionally `id#section`) from `offset`: { text, nextOffset }. Pages end at a paragraph break
 * when one is near the limit, so a page does not stop mid-sentence.
 */
export function readDoc(docs, ref, offset = 0) {
    const [id, ...rest] = String(ref ?? '').split('#');
    const doc = docs.find(d => d.id === id.trim());
    if (!doc) throw new Error(`没有文档「${id}」。先调用 docs_index 查看目录。`);
    const section = rest.length ? findSection(doc, rest.join('#')) : null;
    const full = section ? doc.body.slice(section.start, section.end) : doc.body;
    const start = Math.max(0, Math.floor(Number(offset) || 0));
    if (start >= full.length && full.length) throw new Error(`offset ${start} 超出文档长度 ${full.length}`);
    let end = Math.min(full.length, start + PAGE_CHARS);
    if (end < full.length) {
        const cut = full.lastIndexOf('\n\n', end);
        if (cut > start + PAGE_CHARS / 2) end = cut + 2;
    }
    const title = `# ${doc.title}${section ? ` › ${section.title}` : ''}（${doc.id}${section ? `#${section.title}` : ''}）`;
    const more = end < full.length ? `\n\n[未完：共 ${full.length} 字符，已读到 ${end}。继续读：docs_read({ id: "${ref}", offset: ${end} })]` : '';
    return { text: `${start ? `${title}（续，从 ${start} 起）` : title}\n\n${full.slice(start, end).trim()}${more}`, nextOffset: end < full.length ? end : null };
}
