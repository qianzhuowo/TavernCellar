/** HTTP client of the control API for processes outside the companion (the CLI and `cellar mcp`): internal token, no Origin. */

export class NotRunningError extends Error {}

/**
 * Calls `method path` on the companion at `config.port` and returns `result`; an API error becomes an Error with the
 * companion's code and message (`error.code`, `error.details` kept for callers that react to conflicts).
 */
export async function callApi(config, method, path, body, headers = {}) {
    let res;
    try {
        res = await fetch(`http://127.0.0.1:${config.port}${path}`, {
            method,
            headers: { Authorization: `Bearer ${config.token}`, 'Content-Type': 'application/json', ...headers },
            body: body === undefined ? undefined : JSON.stringify(body),
        });
    } catch {
        throw new NotRunningError(`无法连接伴侣程序（127.0.0.1:${config.port}）。请先运行 cellar serve`);
    }
    const json = await res.json();
    if (!json.ok) {
        const error = new Error(`${json.error?.code}: ${json.error?.message}`);
        error.code = json.error?.code;
        error.details = json.error?.details;
        throw error;
    }
    return json.result;
}
