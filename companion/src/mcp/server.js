/**
 * `cellar mcp`: a Model Context Protocol server over stdio (newline-delimited JSON-RPC 2.0), docs/mcp.md §3.
 * Only the messages tool clients use: initialize, notifications/initialized, ping, tools/list, tools/call.
 * Nothing goes to stderr (some clients pipe it and never read it); diagnostics go to `log`.
 */
import { createInterface } from 'node:readline';
import { readFileSync } from 'node:fs';

/** Version of this package (the packaged app ships companion/package.json too). */
const VERSION = JSON.parse(readFileSync(new URL('../../package.json', import.meta.url), 'utf8')).version;

export const PROTOCOL_VERSIONS = ['2025-06-18', '2025-03-26', '2024-11-05'];

const INSTRUCTIONS = 'TavernCellar：帮用户在本机工作区里写角色卡、世界书、正则与界面。开始前先调用 docs_index 看知识库目录，再用 docs_read 按需读取；修改只进入工作区草稿，同步到酒馆由用户在 Cellar Studio 里做。';

/** JSON-RPC error codes. */
const PARSE_ERROR = -32700;
const INVALID_REQUEST = -32600;
const METHOD_NOT_FOUND = -32601;
const INVALID_PARAMS = -32602;

/**
 * Handles one decoded message; returns the response object, or null for notifications.
 * @param {ReturnType<import('./tools.js').createTools>} tools
 */
export async function handleMessage(message, tools, log = () => {}) {
    if (!message || typeof message !== 'object' || message.jsonrpc !== '2.0' || typeof message.method !== 'string') {
        return { jsonrpc: '2.0', id: message?.id ?? null, error: { code: INVALID_REQUEST, message: 'Invalid request' } };
    }
    const { id, method, params } = message;
    if (id === undefined) return null; // notification (initialized, cancelled …): nothing to answer
    const reply = result => ({ jsonrpc: '2.0', id, result });
    const fail = (code, text) => ({ jsonrpc: '2.0', id, error: { code, message: text } });
    switch (method) {
        case 'initialize': {
            const asked = params?.protocolVersion;
            return reply({
                protocolVersion: PROTOCOL_VERSIONS.includes(asked) ? asked : PROTOCOL_VERSIONS[0],
                capabilities: { tools: {} },
                serverInfo: { name: 'cellar', title: 'TavernCellar', version: VERSION },
                instructions: INSTRUCTIONS,
            });
        }
        case 'ping':
            return reply({});
        case 'tools/list':
            return reply({ tools: tools.map(({ name, description, inputSchema, annotations }) => ({ name, description, inputSchema, annotations })) });
        case 'tools/call': {
            const tool = tools.find(t => t.name === params?.name);
            if (!tool) return fail(INVALID_PARAMS, `Unknown tool: ${params?.name}`);
            try {
                const text = await tool.run(params.arguments ?? {});
                return reply({ content: [{ type: 'text', text }] });
            } catch (error) {
                log(`${tool.name} failed: ${error.message}`);
                // Tool errors are results the model can read and act on, not protocol errors.
                return reply({ content: [{ type: 'text', text: error.message }], isError: true });
            }
        }
        default:
            return fail(METHOD_NOT_FOUND, `Method not found: ${method}`);
    }
}

/** Serves `tools` on `input` / `output` until input ends. Requests run concurrently; each answer is one line. */
export function serveStdio(tools, { input = process.stdin, output = process.stdout, log = () => {} } = {}) {
    const write = message => output.write(`${JSON.stringify(message)}\n`);
    const lines = createInterface({ input, crlfDelay: Infinity });
    const pending = new Set();
    lines.on('line', line => {
        if (!line.trim()) return;
        let message;
        try {
            message = JSON.parse(line);
        } catch {
            write({ jsonrpc: '2.0', id: null, error: { code: PARSE_ERROR, message: 'Parse error' } });
            return;
        }
        const job = handleMessage(message, tools, log).then(answer => { if (answer) write(answer); });
        pending.add(job);
        job.finally(() => pending.delete(job));
    });
    return new Promise(resolve => lines.on('close', () => Promise.allSettled([...pending]).then(() => resolve())));
}
