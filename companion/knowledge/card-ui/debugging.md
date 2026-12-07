---
id: card-ui/debugging
title: 界面实测与写回
summary: 用 CDP 连接 TT / ST 实测高度、截图、交互，在线改角色正则，离线写回 PNG
when: Cellar 的预览工具覆盖不到、需要在真实酒馆里实测时
---
# 实测与写回

## 1. 连接页面（CDP）

### TauriTavern（Windows / WebView2）

TT 本身不开调试端口。用 WebView2 运行时的环境变量，在启动 exe 的那个终端里设置：

```powershell
$env:WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS = '--remote-debugging-port=9335'
Start-Process '<TT 安装目录>\tauritavern.exe'
```

- **先从托盘彻底退出 TT**。它是单实例程序，关窗口只是缩到托盘；旧进程还在时，新参数不生效。
- 启动后访问 `http://127.0.0.1:9335/json/version` 确认端口已开。端口被占用时不会报错。
- 页面 URL 是 `http://tauri.localhost/…`。
- 不要把这个环境变量设成用户级全局变量，其他 WebView2 程序也会读到。
- 端口只监听本机，但没有鉴权，调完就关掉程序。
- 第三方扩展目录在 TT 数据目录的 `extensions/third-party/` 下。测试时把 JSR 或小白X 临时复制进去，测完删掉。
- 跨平台的官方 agent 调试通道是带 `devtools-pilot` 的 debug 包加 `tauri-pilot`。

### SillyTavern（浏览器）

```powershell
chrome --remote-debugging-port=9222 --user-data-dir=<独立的临时目录> http://127.0.0.1:8000
```

- 新版 Chrome 不允许在默认用户目录上开远程调试，所以要用独立目录。
- 酒馆开了 basicAuth 时，用 `http://用户名:密码@host` 或手动登录一次。
- 实测**无头 Chrome 加载酒馆会卡死**，请用有界面的窗口。

### 最小 CDP 客户端（Node ≥ 22，自带 WebSocket）

```js
const sleep = ms => new Promise(r => setTimeout(r, ms));
export async function connect(port, urlPrefix) {
  const target = (await (await fetch(`http://127.0.0.1:${port}/json`)).json())
    .find(t => t.type === 'page' && t.url.startsWith(urlPrefix));
  if (!target) throw new Error('page not found');
  const ws = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise(r => ws.addEventListener('open', r, { once: true }));
  let seq = 0; const pending = new Map(); const errors = [];
  ws.addEventListener('message', ev => {
    const m = JSON.parse(ev.data);
    if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id); }
    if (m.method === 'Runtime.exceptionThrown') errors.push(m.params.exceptionDetails);
  });
  const send = (method, params = {}) => new Promise(r => { const id = ++seq; pending.set(id, r); ws.send(JSON.stringify({ id, method, params })); });
  const evaluate = async expr => {
    const r = await send('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true });
    if (r.result?.exceptionDetails) throw new Error(r.result.exceptionDetails.exception?.description);
    return r.result?.result?.value;
  };
  await send('Runtime.enable'); await send('Page.enable');
  return {
    send, evaluate, errors, sleep,
    shot: async () => Buffer.from((await send('Page.captureScreenshot', { format: 'png' })).result.data, 'base64'),
    viewport: (width, height) => send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: width < 600 }),
    close: () => ws.close(),
  };
}
```

`evaluate` 里的代码运行在酒馆主页面。JSR 和小白X 的 iframe 与主页面同源，可以直接用 `iframe.contentDocument` 读写里面的内容。

## 2. 改角色卡上的正则（在线，不重启）

```js
// evaluate 里执行
const c = SillyTavern.getContext();
const idx = c.characters.findIndex(x => x.avatar === '<卡文件名>.png');
// TT 的角色列表可能是浅加载，先 selectCharacterById(idx)，等 data.extensions 出现再读
const scripts = structuredClone(c.characters[idx].data.extensions.regex_scripts);
const s = scripts.find(x => x.scriptName === '<正则名>');
s.replaceString = NEW_HTML; s.disabled = false;
await c.writeExtensionField(idx, 'regex_scripts', scripts);
await c.reloadCurrentChat();
```

- 复制一条正则时，生成新的 `id`（`crypto.randomUUID()`）。
- 改完要读回核对：`scriptName`、`disabled`、`replaceString.length`。

## 3. 实测清单

1. **宽度矩阵**：至少测宽屏（例如 2400×1100，并把 `--sheldWidth` 设为 1500px）、普通 PC（1280×900）、手机（390×844）。先隐藏左右抽屉面板，免得挤压聊天区。
2. **高度稳定性**：每个宽度等布局稳定后，每 2 秒采样一次 iframe 高度，共 4 次以上。数值必须完全一致；持续增长就是循环依赖。
   ```js
   [...document.querySelectorAll('#chat iframe')].map(f => Math.round(f.getBoundingClientRect().height))
   ```
   有轮播或弹幕的界面再多跑 20–30 秒，确认长时间运行后也不增长。
3. **布局断言**：直接量 iframe 内部元素的 `getBoundingClientRect()`。例如：两栏底部对齐、正文区 `clientHeight < scrollHeight`（确实可滚动）、弹幕最后一条与底边的距离、手机端各模块的上下顺序、抽屉开合前后 iframe 高度不变。
4. **截图**：先 `iframe.scrollIntoView({ block: 'start' })`（注意滚动的是 iframe 本身，同一楼可能有两个 iframe），再用 `Page.captureScreenshot` 截图并人工查看。
5. **交互**：在 `contentDocument` 里 `.click()` 按钮、立绘，检查结果。例如父页面上是否出现浮层、浮层图片的中心是否等于视口中心、点击后是否关闭、弹幕开关是否联动礼物横幅。
6. **报错**：收集 `Runtime.exceptionThrown`。需要时在 iframe 里包装 `console.error`。
7. **长、短正文**：除了样例楼层，再造一段很短和一段很长的正文各测一次。可以临时编辑消息，测完撤销；不要污染用户聊天。
8. **两种渲染器**：分别只开 JSR、只开小白X 各测一遍，两者的高度算法和 vh 改写不同。

## 4. 离线写回角色卡 PNG

角色卡数据在 PNG 的 `tEXt` 块里，内容是 base64 编码的 JSON：

- `chara`：V2，`data.extensions.regex_scripts`、`data.first_mes`；
- `ccv3`：V3，结构相同。**两个块都要改**，否则不同版本的酒馆读到的内容不一致。

```js
import fs from 'node:fs'; import zlib from 'node:zlib';
const chunks = b => { const o = []; let p = 8; while (p < b.length) { const n = b.readUInt32BE(p); o.push({ type: b.toString('ascii', p + 4, p + 8), data: b.subarray(p + 8, p + 8 + n) }); p += 12 + n; } return o; };
function patchCard(file, mutate) {
  const buf = fs.readFileSync(file), cs = chunks(buf);
  for (const c of cs) {
    if (c.type !== 'tEXt') continue;
    const z = c.data.indexOf(0), key = c.data.toString('latin1', 0, z);
    if (key !== 'chara' && key !== 'ccv3') continue;
    const json = JSON.parse(Buffer.from(c.data.toString('latin1', z + 1), 'base64').toString('utf8'));
    mutate(json);
    c.data = Buffer.concat([Buffer.from(key + '\0', 'latin1'), Buffer.from(Buffer.from(JSON.stringify(json), 'utf8').toString('base64'), 'latin1')]);
  }
  const out = [buf.subarray(0, 8)];
  for (const c of cs) {
    const h = Buffer.alloc(8); h.writeUInt32BE(c.data.length, 0); h.write(c.type, 4, 'ascii');
    const crc = Buffer.alloc(4); crc.writeUInt32BE(zlib.crc32(Buffer.concat([h.subarray(4), c.data])) >>> 0, 0);
    out.push(h, c.data, crc);
  }
  fs.writeFileSync(file, Buffer.concat(out));
}
```

- 改之前备份原 PNG。
- 改完重新解析，核对字段。
- 在线的酒馆需要刷新页面才能读到新文件。
- 一端在线改好后，可以把正则数组原样复制到另一端的卡里，保证两端一致。

## 5. 给 Cellar Studio「界面预览」与 AI 调试工具

预览、元素检查、截图与 AI 工具的设计见 `docs/ui-preview.md`。Cellar 的 MCP 工具（`preview_render`、`preview_capture`、`preview_logs`、`regex_test`，见 `docs/mcp.md` §5）可用时优先用工具；工具覆盖不到（例如点击交互、真实酒馆里的高度循环）时，再按本文第 1–3 节直接连 CDP。

