# 界面预览与调试（设计）

> 状态：7.1 已实施（正则语义、渲染内核、角色卡「界面预览」页签、调试端口开关），7.2 起为设计。对应 [ROADMAP](ROADMAP.md) 阶段 7。
> 渲染事实（ST / tt 管线、酒馆助手与小白X 的 iframe 机制、写法规则）见 AI 知识库 `companion/knowledge/card-ui/`（仓库 skill `.agents/skills/card-ui/` 是它的入口）。本文只记录 Cellar 怎么实现预览与调试，不重复那些事实。

## 1. 目标与范围

写卡者在 Cellar 里改了角色正则、开场白或界面 HTML 后，**不开酒馆**也能看到这一楼大致会显示成什么样；需要确认时，再到真实酒馆里验收。

| 能力 | 说明 | 阶段 |
|---|---|---|
| 正则语义对齐 | Studio「试一试」按酒馆的语义执行正则 | 7.1 |
| 离线近似预览（档 1） | Studio 内的消息渲染器：正则 → Markdown → 过滤 → 代码块 iframe | 7.1 |
| 离线高保真预览（档 2） | 伴侣程序托管本机酒馆前端和回放数据，JSR / 小白X 用本机安装的版本 | 7.2 |
| 正则界面工作流 | 预览样例 + 角色正则 + `.replace.html`，正文不需要常驻 HTML | 7.3 |
| 真实环境验收 | Cellar Link 在酒馆页面里跑原生正则、渲染临时楼层，回传 DOM 与报错；用户允许时另加真实酒馆截图 | 7.4 |
| 元素检查 | 预览里类似 F12 的元素拾取与样式查看；桌面版可打开完整的开发者工具 | 7.5 |
| AI 调试工具 | 预览、截图、元素检查、日志作为工具，经 MCP 提供给外部 agent | 7.6 |
| 调试通道 | 给维护者和 agent 用的 CDP 端口 | 随 7.1 |

不做：
- 把工作区里还没同步的修改注入酒馆内存（沿用阶段 5 的决定）；
- 在 Studio 里同源、无沙箱地运行卡片代码；
- 全局劫持 `innerHTML` 或 `fetch`；
- 照搬小白X 助手、卡片工作区那一整套。

## 2. 调试通道

调试端口只在显式开关打开时启用，不写进发布包的默认参数。原因：端口没有鉴权，本机任何进程都能控制页面。

面向用户的开关只有一个：Studio 设置「调试 · 允许调试与截图」，默认关闭。打开后：
- 设置里可以填每个酒馆的调试端口（只接受 127.0.0.1），并给出对应的启动方法（下表）；伴侣程序用 `/json/version` 确认端口属于该酒馆的页面后才使用，连不上就报错，不退回别的方式；
- 桌面版下次启动时为 Studio 自己开调试端口（等同 `CELLAR_DEBUG_PORT`），供外部 agent 连接；
- AI 调试工具（第 9 节）中的截图、元素检查才对外开放。

界面预览的截图（`webContents.capturePage(rect)`，只截 Studio 窗口里预览区域那一块）不需要端口，始终可用。

| 对象 | 方式 |
|---|---|
| Cellar Studio（Electron） | 环境变量 `CELLAR_DEBUG_PORT` 存在时，`main.cjs` 在 `app.whenReady()` 之前调用 `app.commandLine.appendSwitch('remote-debugging-port', port)`；或者不改代码，运行 `npm start -- --remote-debugging-port=9336`（`desktop/scripts/start.mjs` 透传参数）。端口不要用 tt 的 9335；启动前从托盘退出，单实例锁会让新进程直接退出 |
| Studio 网页 | `cellar serve` 后，用 Playwright 的 Chromium 打开 `http://127.0.0.1:7349/studio/`。preload 提供的原生接口（`studio/src/lib/desktop.js` 用到的那些）不可用，相关功能跳过 |
| ST（浏览器） | `chrome --remote-debugging-port=9222 --user-data-dir=<临时目录>`。不要用无头模式，实测无头加载酒馆会卡死 |
| tt | `WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS=--remote-debugging-port=<端口>`（Windows），或 tt 的 debug 包 `devtools-pilot` 加 `tauri-pilot`（跨平台，可作 MCP）。见 ROADMAP §10 |

连上之后统一用 `chromium.connectOverCDP()` 或自己写的最小 CDP 客户端（skill 的 `references/debugging.md`）截图、执行脚本。

## 3. 组件与代码位置

```
studio/src/render/            渲染内核：纯 ESM，不依赖 Vue，可在 VS Code Webview 里复用
  regex.js                    酒馆正则语义（7.1）
  pipeline.js                 messageFormatting 的移植：正则 → showdown → 过滤 → style 作用域
  frames.js                   代码块识别（按渲染器）、iframe 构造、按 iframe 记录的状态
  bootstrap/                  注入 iframe 的脚本：高度上报、报错收集、模拟接口
studio/src/screens/RenderPreview.vue   预览界面（使用渲染内核）
companion/src/render-host/    档 2：托管本机酒馆前端、最小接口、回放（7.2）
src/link/render.js            Cellar Link 的真实环境验收（7.4）
```

- 渲染内核放在 Studio 里，但**不依赖 Vue 和 Studio 的状态**。界面层只负责输入（样例、正则、渲染器选择）和展示。以后 VS Code 扩展以 Webview 嵌入 Studio 界面（ROADMAP §7），渲染链路不用重写。
- showdown、DOMPurify 作为 Studio 的依赖打包，版本跟随基线酒馆（ST 1.15.0 用 showdown 2.1、DOMPurify 3.2）。
- `shared/` 保持零依赖，不放渲染代码。

## 4. 档 1：离线近似预览

### 4.1 管线

按 ST `messageFormatting`（`public/script.js:1644-1803`）的顺序移植。每一步都对应酒馆里的具体代码；版本升级时逐条核对。

1. **显示阶段正则**：在 `placement` 为 AI 输出（2）的脚本里，只执行勾了 `markdownOnly` 的（第 5 节）。角色正则按「全局 → 预设 → 角色」顺序和工作区里的版本一起跑。
2. **开场白的宏**：只替换 `{{char}}`、`{{user}}` 和常见的 `{{random}}`、`{{roll}}`。其余宏原样保留，并在预览上标出「未展开的宏」。
3. **auto_fix_generated_markdown**、**引号包 `<q>`**：与酒馆一致，可以在预览设置里关掉，对应用户的酒馆设置。
4. **showdown**：配置与 ST 相同（`script.js:489-507`）。
5. **代码里的 `&amp;` 还原**（`script.js:1780-1782`）：这一步必须保留，它决定 iframe 里拿到的文本。
6. **style 编码 → DOMPurify（`MESSAGE_SANITIZE` 的 hook：类名加 `custom-`、外链媒体）→ style 作用域改写**（`chats.js:536-626`、`1904-2055`）。
7. **代码块交给渲染器**：用户选「酒馆助手」或「小白X」（不提供「两者都开」）。识别规则按所选渲染器（skill `rendering.md` 第 5、6 节）。

### 4.2 外壳样式

- 设置里有本机 SillyTavern 位置时，伴侣程序（`companion/src/render-shell.js`）读取：
  - `public/index.html` 链接的全部样式表（`style.css` 之外还有 `css/mobile-styles.css` 等，窄屏布局在后者里）；
  - 已启用扩展 manifest 里的 `css`（主题扩展靠它改聊天外观；禁用名单是 `extension_settings.disabledExtensions`）；
  - 用户的 `power_user`：`custom_css`，以及主题变量、字号、聊天宽度、头像样式等（`studio/src/render/theme.js` 按 `power-user.js` 的写法换算成 CSS 变量和 body 类）。
  
  这些文件经只读路由 `/tavern-assets/<位置>/` 提供（`companion/src/tavern-assets.js`，只放行样式、字体、图片），外壳按原路径 `<link>`，`@import` 与 `url()` 照常解析。预览套上 `#sheld > #chat > .mes > .mes_block > .mes_text` 的结构。
- tt 把前端打包进程序，读不到它的样式；只配置了 tt 时用内置最小外壳。没有本机酒馆时同样用最小外壳：只有 `.mes_text` 的段落间距和 `q` 的颜色。界面上标明样式来源。
- 宽度是**模拟的酒馆窗口宽度**，不是聊天栏宽度：手机 390、桌面 1280、自定义（上限 3840）。聊天栏宽度由酒馆自己的样式和 `chat_width` 算出，≤1000px 时与 ST 一样占满窗口。
- 默认渲染器跟随酒馆实际开着的那个：酒馆助手看 `extension_settings.tavern_helper.render.enabled`，小白X 看 `LittleWhiteBox.enabled` 与 `.renderEnabled`。两个都开时提示会重复渲染，都没开时提示代码块在酒馆里显示为原文。
- 已知不复现：主题扩展用脚本切换的聊天样式（例如 Moonlit Echoes 按 `chat_display` 加的 body 类），预览里会提示。

### 4.3 iframe

- 聊天外壳是独立页面 `studio/render-surface.html`（`studio/src/render/surface.js`），以 `<iframe sandbox="allow-scripts">` 嵌入，**不加 `allow-same-origin`**：它是不透明 origin，拿不到 Studio 的 Cookie，也调不了伴侣程序接口。伴侣程序只给这一页宽松的 CSP（允许内联脚本与外部资源，`frame-ancestors 'self'`），Studio 自身的 CSP 不放宽。srcdoc 会继承父文档的 CSP，所以卡片 iframe 不能直接挂在 Studio 里。
- Studio 负责格式化（`pipeline.js`），把 HTML 与外壳样式经 `postMessage` 发给外壳；外壳挂载卡片 iframe（`frames.js`），把高度、日志与模拟调用回传。外壳的模块脚本是从不透明 origin 请求的，所以 `/studio/assets/` 下的静态文件带 `Access-Control-Allow-Origin: *`（只是公开的打包代码）。
- 卡片 iframe 同样是 `sandbox="allow-scripts"`、内容用 `srcdoc`。Studio 运行在 Electron 里，有 preload 接口，卡片代码不能接触宿主。
- 消息来源用 `event.source` 比对到具体的 iframe（沙箱 iframe 的 origin 是 `"null"`，无法按 origin 校验）。
- 外壳按所选渲染器模拟：
  - **酒馆助手**：卡片放进自己的文档 `<body>`；全局 `*,*::before,*::after { box-sizing:border-box }`，`html, body { margin:0; overflow:hidden; max-width:100% }`；只把 `min-height: …vh` 换成父窗口高度；iframe 不设初始高度（浏览器默认 150px），用 `body.scrollHeight` 作为高度。缺了 box-sizing 或从 0 起步，`height:100%` 加内边距的卡片会无限变高，真实酒馆不会。
  - **小白X**：完整文档（同时含 `<html` 和 `</html`）原样使用，保留 body 默认 margin，样式与脚本依次插在 `<head>` 后、`</head>` 前或 `<body` 前，都没有就不注入；片段包进 margin 为 0 的文档。注入 `html, body { height:auto }` 和 `[style*="100vh"] { height:auto; min-height:600px }`，稍后再把样式表规则里的 vh 高度改成 auto。iframe 带 `min-height:50px`。高度取 body 与可见子元素（跳过没有 `offsetParent` 且不是 fixed 的）的包围盒：`ceil(最大 bottom − min(最小 top, 0))`。
  
  两种算法都照做，是为了在预览里**重现**真实酒馆里的高度循环问题，而不是把问题藏起来。
- **与真实环境的已知差异**（界面上常驻提示）：
  - 真实的酒馆助手和小白X 的 iframe 与酒馆同源，可以访问 `window.parent`；预览里不行。挂到父页面的浮层，在预览里会走降级路径。
  - 酒馆助手注入的 jQuery、Vue、Tailwind 等 CDN 资源，预览不提供。
  - 依赖变量、MVU、TavernHelper 的卡片只能得到模拟接口（4.5）。

### 4.4 注入脚本（`bootstrap/`，放在 `<head>` 最前面，同步执行）

**高度上报**
- 用 ResizeObserver 加 load、字体加载完成、transitionend、animationend 触发测量；
- 变化 ≥ 2px 才 `postMessage({ type: 'height', height })`；
- 父页面发 `probe` 时强制重测。

父页面**按每个 iframe 分别**记录待更新的高度，在 rAF 里应用。小白X 所有 iframe 共用一份节流状态，多个同时上报时会互相覆盖，不照抄。

父页面还记录每个 iframe 的高度序列。若干秒内持续单调增长时，在这一楼上标「高度在持续增长（可能用了 vh / 100% / fixed）」。这是 skill 里最常见的问题，预览应当直接指出来。

**报错收集**
- 捕获阶段的 `error` 事件（区分资源加载失败和脚本异常）、`unhandledrejection`、`console.error` / `console.warn`（包装后仍调用原函数）；
- 只存文本，每个 iframe 最多 200 条、总字符数有上限，超出先进先出；
- 不触发 getter 或 `toJSON`；Error 取 `stack`；
- 通过 `postMessage` 发给父页面，在预览下方按楼层显示。

### 4.5 模拟接口

只模拟、不实现：每次调用都记进日志面板（名称、参数、调用栈第一行），返回值明确可识别，不假装成功。

| 渲染器 | 提供 | 返回 |
|---|---|---|
| 小白X | `STscript` / `stscript`、`callGenerate` / `CallGenerate`、头像 CSS 变量、`st-context` 消息 | `STscript` 返回空串；`callGenerate` 返回带「[预览：未调用模型]」的固定文本；`st-context` 给出预览用的角色名和用户名 |
| 酒馆助手 | `SillyTavern.getContext()` 的只读子集（角色名、用户名、当前消息）、TavernHelper 中读取类方法的空实现 | 写入类方法抛出 `PreviewUnsupported` 错误，并记进报错面板 |

依据是两个插件的公开文档和识别规则，不复制它们的源码（第 10 节）。

### 4.6 元素检查（7.5）

目的是像 F12 一样认出页面元素、调样式。分两层，不自己重做一套 DevTools：

- **完整的开发者工具**：桌面版预览页的「开发者工具」按钮（以及 F12）调用 `webContents.openDevTools({ mode: 'detach' })`，就是 Chromium 的 DevTools，元素面板可以直接进入沙箱 iframe。浏览器形态用浏览器自己的 F12。这是本机工具，不涉及端口，不受第 2 节开关限制。
- **预览内的元素拾取**（给不熟悉 DevTools 的写卡者，也是 AI 工具的数据来源）：
  - 点「拾取」后，父页面向 iframe 发 `inspect:on`；注入脚本高亮悬停元素，点击后回传：稳定的选择器路径、标签与类名、盒模型（内容 / 内边距 / 边框 / 外边距）、常用的计算样式（display、position、尺寸、字体、颜色、overflow 等），以及**命中的 CSS 规则**（遍历该文档的 `document.styleSheets`，按 `element.matches(selectorText)` 筛选，给出选择器和声明）；
  - 顶层预览（不在 iframe 里的原生开场白）由 Studio 直接用同一段拾取代码；
  - 「临时样式」框：输入的 CSS 以 `<style data-cellar-scratch>` 注入当前 iframe，只影响预览；「复制」把它和选择器一起复制出来，写回 `.replace.html` 或开场白由作者自己做（不自动合并到源码，源码里样式可能来自正则替换的任意位置）。重新渲染时清掉。
  - 拾取结果里的文字内容限长，不返回整页 HTML。

## 5. 正则语义（7.1，档 1 和 7.3 的前提）

现在 `studio/src/editors/RegexList.vue` 的「试一试」与酒馆不一致。改成调用 `shared/regex.js`，按 ST `engine.js` 的 `runRegexScript` 实现：

- `findRegex` 用 `regexFromString` 的规则解析（`/…/flags` 与裸字符串的处理和酒馆一致）；
- `{{match}}` 即 `$0`；`$数字` 和 `$<名字>` 是捕获组，**组不存在时替换成空串**；
- `trimStrings` 只作用于捕获组内容；
- 替换后对整段结果做宏替换（与 4.1 第 2 步同一个宏子集）；
- 按 `placement`、`markdownOnly`、`promptOnly`、`minDepth` / `maxDepth` 筛选脚本。

「试一试」改为显示三栏结果：

| 栏 | 执行哪些脚本 | 对应酒馆的哪个时机 |
|---|---|---|
| 写入存档 | 两者都不勾的脚本 | 收到消息时改写存档 |
| 显示 | `markdownOnly` 的脚本 | 显示时，然后接档 1 渲染 |
| 发给 AI | `promptOnly` 的脚本 | 拼 prompt 时 |

测试：`node --test` 覆盖上面每一条语义，用例从酒馆源码的行为推出。阶段验收时，再经 7.4 的原生正则执行逐条比对。

## 6. 档 2：离线高保真预览（7.2）

档 1 按酒馆的做法重写了一遍，总有漏掉的细节，例如主题脚本、渲染器更新、挂到父页面的浮层、jQuery/Vue/MVU。档 2 改为**直接运行本机 ST 的前端和已装的酒馆助手 / 小白X**，只把数据换成工作区里的卡。

### 6.1 做法

伴侣程序在另一个端口（仍只绑 127.0.0.1）起一个「预览酒馆」：

- **前端**：只读托管本机 ST 的 `public/`。`/lib.js` 用 ST 启动时已经构建好的产物 `data/_webpack/<webpack 版本>/output/lib.js`（本机已有，约 1.9MB）。这个文件不存在时报错「请先启动一次 SillyTavern」，伴侣程序不自行构建。
- **接口**：只实现前端启动和显示一个聊天所需的接口，包括 CSRF、用户、设置、角色列表、单个角色、聊天、世界书、扩展列表、主题、背景、头像等，开工时以实际请求清单为准。**没实现的接口一律返回 501 并记入预览日志**，不猜测返回值。
- **数据**：
  - 设置：使用本机用户 `settings.json` 的副本。副本里强制关掉 `auto_connect`，把 API 设为未连接，并保留主题与扩展设置，所以渲染器开关和主题扩展都与用户的酒馆一致；
  - 角色：只有工作区里正在看的这张卡，世界书和角色正则用工作区版本；全局正则取本机的；
  - 聊天：合成一段聊天，楼层是所选开场白；
  - 外部媒体：副本的 `power_user.forbid_external_media` 取预览栏的「允许外部媒体」。
- **扩展**：默认跟随酒馆的启用列表；预览工具栏「近似 / 高保真」旁的「扩展」按钮可以单独勾选，存在 `config.renderHost.disabled`（`null` 表示跟随酒馆），改动后预览自动重新加载。小白X / 酒馆助手不在勾选列表里，由「渲染方式」决定只加载其中哪一个（「默认」两个都不加载）。TavernCellar 自己始终不加载（6.4）。
- **写入**：前端的保存请求只落在 `.cellar/render-host/<会话>/`，关掉预览就丢弃。**不读写酒馆的数据目录**（设置副本也是只读拷贝）。
- **显示**：「界面预览」左边编辑、右边预览。编辑栏用「开场白 / 正则」切换：改正则时右侧显示所选开场白套用它后的效果。分隔条可以拖动、双击恢复，编辑栏可以收起。预览宽度默认「适应窗口」（铺满预览栏），另有「手机 390」和「自定义」。工具栏右侧用「近似预览 / 高保真预览」切换。高保真预览把预览酒馆嵌在右侧的 iframe 里。预览酒馆是独立 origin（另一个端口），卡片代码拿不到伴侣程序的接口和 Studio 的 preload；Studio 的 CSP 为此在 `frame-src` 放行 `http://127.0.0.1:*`。另有「在浏览器中打开」。
- **热更新**：左侧编辑后约 0.8 秒，Studio 先等草稿写进工作区，再调 `POST /api/render-host/update` 让会话换上新版本的卡和所选开场白，然后向 iframe 发 `{cellar:'render-host', type:'refresh', seq}`。预览页里的桥接脚本（`host.js` 的 BRIDGE）只接受 Studio origin 发来的消息，重新取角色并 `reloadCurrentChat()`，回复 `refreshed`。失败或 15 秒无响应时显示错误，并提示点「重新加载」。渲染方式、外部媒体和用户名是会话的设置，改了会重新打开会话。
- **会话**：每次打开建一个会话，访问地址带一次性令牌；预览酒馆用它设置 cookie 后 303 跳到不带参数的 `/`。前端必须运行在不带查询串的地址：`index.html` 有 `<base href="/">`，地址不是 `/` 时 jQuery UI tabs 会把背景面板的 `#bg_chat_tab` 当成远程标签页，把整个页面再加载进面板，预览会反复闪动、所有脚本跑两遍。切回近似预览或离开界面预览时删除会话及其目录。
- **调试**：桌面版「开发者工具」停靠在窗口右侧（DevTools 菜单里可改到底部），元素面板能进入预览 iframe，选元素时焦点不离开窗口；「截图」用 `capturePage(rect)` 只截预览区域复制到剪贴板。Studio 每 2 秒拉取预览日志，列出 501 接口和写入次数。7.6 的 AI 工具也走这个入口。
- **模型**：不调用。

### 6.2 与档 1 的关系

档 1 保留并作为默认：它秒开，不需要本机 ST，还能看高度曲线和模拟调用。档 2 用来最后确认效果，需要本机 ST。tt 用户同样要有一份 ST 安装，tt 自己的前端不支持。

### 6.3 版本与接口

支持 ST 1.15.0 与 1.19.0，共用一份实现，按安装目录 `package.json` 的版本号区分少数几处。依据是两版源码对照：1.19 只新增路由，不删路由；启动用到的接口只有一处格式不兼容。

前端从加载到显示一个聊天所需的接口：

| 接口 | 返回 |
|---|---|
| `GET /lib.js` | `data/_webpack/*/output/lib.js`：1.15 的目录名是 webpack 版本，1.19 是哈希且只保留一个。`public/lib.js` 是未构建的入口，不能用 |
| `GET /csrf-token` | `{token}`，取不到时前端停止启动 |
| `GET /version` | 真实的 `pkgVersion`。与设置里的版本不同时，前端会去自动更新扩展 |
| `POST /api/settings/get` | `settings` 是设置副本的原文；在里面写入 `active_character` 和 `power_user.auto_load_chat=true`，前端就会打开这张卡的聊天；关掉 `auto_connect`。另外 `enable_extensions:true`、`enable_accounts:false`，1.19 加 `request_compression:{enabled:false}` |
| `POST /api/secrets/read` | `{}` |
| `GET /api/extensions/discover` | `[{type,name}]`，跳过没有 manifest 的目录 |
| `POST /api/avatars/get`、`/api/groups/all` | 数组 |
| `POST /api/characters/all`、`/api/characters/get` | 工作区的这张卡 |
| `POST /api/chats/get` | `[元数据头, ...消息]`，两版格式相同 |
| `POST /api/backgrounds/all` | **唯一不兼容**：1.15 `images` 是文件名数组，1.19 是 `{filename, isAnimated}` 数组 |
| `GET /thumbnail` | 直接返回原图 |
| `/characters/*`、`/User%20Avatars/*`、`/backgrounds/*`、`/user/images/*`、`/user/files/*`、`/assets/*` | 本机用户目录，只读；工作区的卡优先 |
| `/scripts/extensions/third-party/*` | 顺序同 ST：`public` 静态文件 → 用户的 `extensions` 目录 |
| `/css/user.css` | 1.19 优先取 `data/_css/user.css` |

其余接口（包括 1.19 的 `backgrounds/folders`、`image-metadata/*`，以及 `chats/recent`、`extensions/version`）返回 501，前端都能容错。酒馆助手和小白X 启动时只额外请求自己的静态文件、`/user/files/LittleWhiteBox_*.json`（不存在时 404 是正常的）和 `extensions/version`。

启动后前端一定会调 `POST /api/settings/save`（防抖保存）和 `POST /api/chats/save`（空聊天里插入开场白）。这两个接口如果返回 501，每次都会弹错，所以按 6.4 的「保存类接口」处理。

### 6.4 已定事项

- 第三方扩展默认按本机启用列表加载（TavernCellar 自己除外），可在设置里减少以节省内存。
- ST 版本支持 1.15.0 与 1.19.0。
- 预览位置：嵌在界面预览的右侧，宽度、截图和日志由 Studio 控制；另有「在浏览器中打开」按钮。
- 保存类接口：`settings/save`、`chats/save` 及其他写接口返回成功，写入临时会话目录，关掉预览后丢弃。预览窗口标题写明「预览：不保存到酒馆」，每次写入记进预览日志。

档 2 的工作量明显大于档 1，主要风险是接口清单会随 ST 版本变化；新版本缺少的接口由 501 日志暴露。

### 6.5 实测（1.15.0 与 1.19.0）

两版都能打开卡的聊天，用户名、开场白和小白X 的代码块 iframe 与真实酒馆一致（测试卡的普通代码块 80px，`100vh` 反例 600px）。本机扩展较多时首次加载需要二三十秒，期间先显示「No chat selected」。常见的 501：扩展自己的服务端插件（`/api/plugins/*`）、`secrets/rotate|write`、`backends/chat-completions/status`（自动连接）、`tokenizers/openai/count`、`quick-replies/save`、`characters/chats`、`extensions/version`；对应功能在预览里不可用，界面渲染不受影响。

## 7. 正则界面工作流（7.3）

目标：AI 只输出结构化纯文本，界面完全由角色正则生成，写卡者在 Cellar 里边改边看。

- **预览样例**：角色项目录下的 `preview/*.md`，每个文件是一段「AI 回复原文」。可以另加 `preview/*.json` 指定楼层号、是否为开场白。
  - 样例**不属于卡片数据**：不进内容哈希、不同步到酒馆，但随版本历史保存。
  - 开场白和其他开场自动作为样例，不需要复制。
- **`.replace.html`**：正则的 `replaceString` 整体是 ` ``` ` 包着的 HTML 文档时，提取为 `NN-名.replace.html`，文件里只有 HTML，写回时加回围栏。
  - 无损往返（原则 5）：围栏前后的确切字符记在正则的 JSON 里。不完全符合「一个围栏包住整段」形态的，仍用 `.replace.txt`。
  - 这是一次 codec 变更，要升 codec 版本并写迁移。
- **预览页**：左边选样例和渲染器，右边是 7.1 的渲染结果；保存 `.replace.html`、样例或正则后自动重渲染。高度异常、报错、未展开的宏显示在楼层下方。
- **省 token 提示**：检测到「显示用正则把代码块换成界面」时，提示可以再加一条 `promptOnly` 正则，把较早楼层的代码块从上下文里删掉，并给出带深度限制的模板。

## 8. 真实环境验收：Cellar Link（7.4）

与阶段 5 的提示词预览同一分工：Studio 管编辑与展示，**真实行为只由页面内的 Cellar Link 产生**，并且只针对酒馆当前的内容（先正常同步，再验收）。

- **`regex.run`**：调用酒馆原生的 `getRegexedString(text, placement, { isMarkdown, isPrompt, depth })`，返回结果。Studio 用它与 `shared/regex.js` 逐条比对；不一致时以酒馆为准，并报告差异。
- **`render.preview`**：在酒馆页面里放一个隐藏的临时容器，结构与 `.mes .mes_text` 相同。写入 `messageFormatting` 的结果，等渲染插件接管。然后采样 iframe 高度若干次、收集 iframe 里的报错（同源，可以直接注入 4.4 的脚本），连同临时容器的 DOM 快照（`outerHTML`，限长）回传给 Studio。**不发消息，不写聊天。**
  - 截图：页面里的脚本拿不到浏览器截图能力。用户打开「允许调试与截图」并填了该酒馆的调试端口（第 2 节）时，伴侣程序经 CDP 按临时容器的位置截图（`Page.captureScreenshot` 的 `clip`）；没开时只回传 DOM、尺寸与报错，并在结果里注明「无截图」，不拿 html2canvas 之类的重绘结果冒充截图。
  - 需要先核实：酒馆助手是否会处理不在 `#chat` 里的 `pre`。小白X 导出的 `renderHtmlInIframe` 可以直接渲染任意容器里的 `pre`。不支持的渲染器明确返回 `unsupported`，不退回到别的方式。
- 能力声明加入 `capabilities`（与 `item.create` 相同的做法），旧版 Cellar Link 不提供时，Studio 隐藏对应按钮。

## 9. AI 调试工具（7.6）

不像 TavernStudio 那样在 Studio 里内置 agent 循环（要管模型、密钥、对话界面，且和用户已有的 Codex / Claude Code / VS Code AI 重复）。而是把预览能力做成伴侣程序的工具，经阶段 6 的 MCP 服务提供给外部 agent；工具先以 HTTP 接口实现（与 Studio 同一条路径），MCP 只是外壳。

工具清单、知识库、写入权限与预览的执行方式（由打开的 Cellar Studio 渲染）见 [mcp.md](mcp.md)。要点：

- 预览类工具 `preview_render` / `preview_capture` / `preview_logs` 由 Studio 自己的界面预览执行（近似或高保真可选），结果与用户手动操作一致；`preview_inspect` 随 7.5 的元素拾取再加；真实酒馆的截图随 7.4。
- `regex_test` 跑第 5 节的三栏结果，正则语义迁到 shared/regex.js（新文件），不依赖 Studio 打开。
- 写入走伴侣程序已有的文件与条目接口，只到工作区草稿（可撤回、可存档），由现有的外部修改检测触发重渲染；同步到酒馆仍由用户做。
- 知识：card-ui 的参考文档迁入伴侣程序的知识库 `companion/knowledge/card-ui/`，与人物资料、世界书的写法指南放在一起，经 `docs_index` / `docs_read` 按需查阅（首个客户端不读 MCP 的 resources / prompts）。skill 里的 CDP 步骤在有了这些工具后改为「优先用工具，工具覆盖不到时再直接连 CDP」。
- 以后若确实需要内置助手，也只是这组工具的另一个客户端，不另写一套。

## 10. 借鉴来源与许可

| 来源 | 许可 | 借鉴什么 |
|---|---|---|
| TavernStudio | AGPL-3.0，README 另写「只用于非商业用途」 | 档 2 的思路（真实前端加内存接口、回放、未实现的接口返回 501）；`fence: html` 提取替换串 |
| 小白X | Apache-2.0 加额外的署名、开源和商标条款 | 沙箱预览、高度上报协议、报错收集（只存文本、限容量）、识别规则 |
| 酒馆助手 | PolyForm Noncommercial | 识别规则、外壳样式、vh 处理（按行为描述重写） |
| SillyTavern | AGPL-3.0 | 管线顺序、正则语义、DOMPurify hook（与本仓库许可相同，可以移植，注明出处） |

前三者**只借鉴思路，自己实现，不复制代码**。

## 11. 阶段拆分与验收

| 阶段 | 内容 | 验收 |
|---|---|---|
| 7.1 | 正则语义；渲染内核；档 1 预览页；调试通道开关 | 正则语义单元测试；用 skill 中的几种写法（原生开场白、代码块界面、带 vh 的反例）在三种宽度下与真实酒馆截图对照；反例要能被标出「高度持续增长」 |
| 7.2 | 档 2 | ST 前端在档 2 中启动，JSR 和小白X 各渲染一张样例卡，高度与真实酒馆一致 |
| 7.3 | 预览样例；`.replace.html`；预览页的正则工作流 | codec 往返测试；旧工作区迁移；编辑后自动重渲染 |
| 7.4 | `regex.run`、`render.preview`、调试端口设置与真实酒馆截图 | ST 1.15.0 与 tt 2.4.0 实机；只用 `TavernCellar_` 前缀的测试数据；开关关闭时不连任何端口 |
| 7.5 | 元素拾取、临时样式、开发者工具按钮 | 拾取结果的命中规则与 DevTools 一致（抽查几个元素） |
| 7.6 | 预览工具的 HTTP 接口；随阶段 6 接入 MCP（[mcp.md](mcp.md) 的 M3） | 外部 agent 只用工具完成一次「发现高度循环 → 改文件 → 复测」 |

实机验证结果记在本机的 `*.local.md` 里（不提交）。
