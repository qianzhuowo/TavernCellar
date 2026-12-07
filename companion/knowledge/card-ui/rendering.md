---
id: card-ui/rendering
title: 渲染事实：ST / TT 原生管线与酒馆助手、小白X
summary: ST 消息显示管线、HTML 白名单、Markdown 的坑、代码块实体、酒馆助手 / 小白X / TT 的 iframe 机制与高度循环
when: 界面显示得和预期不一样、要判断一段 HTML 在酒馆里会变成什么样时
---
# 渲染事实：ST / TT 原生管线与 JSR、小白X

版本：ST 1.15（DOMPurify 3.2、showdown 2.1）、TT 2.4.0、JS-Slash-Runner（JSR）4.12、LittleWhiteBox（小白X，LWB）3.3。
位置写法：`script.js` 指 ST 的 `public/script.js`；`chats.js`、`power-user.js` 在 `public/scripts/`；正则引擎在 `public/scripts/extensions/regex/engine.js`。标 **[推断]** 的条目没有实测。

## 1. ST 消息显示管线（`messageFormatting`，`script.js:1644-1803`）

消息存档里的 `mes`（或 `extra.display_text`）按下面的顺序变成 DOM：

| # | 步骤 | 对界面编写的影响 |
|---|---|---|
| 0 | 宏替换：渲染时只对第 0 楼（开场白）跑 `substituteParams`；其他楼在生成或保存时已替换 | 开场白里的 `{{user}}` 等在显示时才替换 |
| 1 | **显示阶段正则**：`getRegexedString(mes, placement, { isMarkdown: true })`（`script.js:1676-1705`） | 只有勾了 `markdownOnly`（仅格式显示）的脚本在这里执行 |
| 2 | `auto_fix_generated_markdown`（默认开）：一行里 `*` 或 `"` 为奇数个时在行尾补一个 | 正文里落单的星号、引号会被补齐 |
| 3 | `encode_tags`（默认关）：开启后所有 `<` 被转义 | 用户开了这个，原生 HTML 全部失效 |
| 4 | 把正文里的 `"…"`、`“…”`、`「…」`、`『…』`、`«…»` 包成 `<q>`，跳过 `<style>` 与代码 | 原生 HTML 文本里的引号会被改色（`.mes_text q`） |
| 5 | **showdown** 转 HTML | 见第 3 节的 Markdown 坑 |
| 6 | 对 `<code>…</code>` 里的 `&amp;` 还原成 `&`（`script.js:1780-1782`） | 代码块里的实体会被多解码一次，见第 4 节 |
| 7 | `<style>` 编码保护 → **DOMPurify**（`MESSAGE_SANITIZE`）→ `<style>` 作用域改写 | 见第 2 节 |
| 8 | 写入 DOM 后，对 `pre code` 跑 hljs，并在 code 里追加复制按钮 | 渲染插件读 `code.textContent` 时，按钮文字不在其中 |
| 9 | 触发 `CHARACTER_MESSAGE_RENDERED` / `USER_MESSAGE_RENDERED` | JSR、小白X 在这些事件里接管代码块 |

### 正则的三种时机（`engine.js:347-378`）

- **勾 `markdownOnly`**：只改显示，存档和发给 AI 的内容都不变。**界面正则用这个。**
- **勾 `promptOnly`**：只在拼 prompt 时执行。适合把历史楼层里的大段状态栏从上下文里删掉、省 token。
- **两者都不勾**：收到消息时直接改写存档（`script.js:6199`、`5647`），以后无法还原。
- 执行顺序：全局 → 预设 → 角色。角色正则和预设正则需要用户授权才会运行。
- `placement`：1 = 用户输入，2 = AI 输出，3 = 斜杠命令，6 = 思维链。开场白属于 AI 输出（第 0 楼），所以 AI 输出的正则也会作用到开场白上。

### 替换串的特殊语法（`engine.js:419-441`）

- `{{match}}` 等于 `$0`。
- `$数字` 和 `$<名字>` 是捕获组；**组不存在时替换成空串**。替换串里的 JS 代码如果写了 `'$1'` 这类字面量，也会被吞掉。
- 替换完成后，对**整段结果**再跑一次 `substituteParams`。替换串里的 `{{roll:1d16}}`、`{{user}}` 会生效；代码里偶然出现的 `{{…}}` 也可能被当成宏。
- `trimStrings` 只作用于捕获组内容，不作用于整段输出。

## 2. 原生 HTML 白名单与改写（DOMPurify + ST hook）

| 内容 | 结果 |
|---|---|
| `<script>`、`<iframe>`、`<link>`、`<meta>`、`<object>`、`<embed>` | 删除 |
| `on*` 事件属性、`javascript:` 链接 | 删除 |
| `details`/`summary`、`audio`/`video`/`source`、`img`、`button`、`input`、`label`、`select`、`textarea`、`dialog`、`svg`、`canvas`、`table`、`font`、`center`、`marquee` | 保留 |
| `class` | 每个类名加 `custom-` 前缀（`fa-*`、`note-*`、`monospace` 除外）（`chats.js:1913-1938`） |
| `id` | 不加前缀 |
| 内联 `style="…"` | 原样保留 |
| `<style>` | 保留并改写：每个选择器前加 `.mes_text `；选择器里的 `.xxx` 改成 `.custom-xxx`；删除 `@import`；禁止外链时删除含 `://` 的声明（`chats.js:551-626`） |
| `<style type="…">` 等带属性的 style | 不会被编码和作用域化，引号保护也不跳过它，容易出问题。**只写裸 `<style>`** |
| `html`、`body`、`:root` 选择器 | 会被改成 `.mes_text body` 之类，永远匹配不上 [推断] |
| 未知标签（如 `<status>`） | 标签被去掉，内容保留；内部换行转成 `<br>` |
| 外链图片和媒体 | `forbid_external_media` **默认开启**：跨域的 src 被删除。用户可以对单个角色点「Ext. Media」放行 |
| 链接 | 统一加 `target=_blank rel=noopener` |

要点：

- CSS 里照常写原类名（`.card`），HTML 里写 `class="card"`。两边会一起被改成 `custom-card`，能对上。
- **`<style>` 的作用域是所有楼层的 `.mes_text`**，不是当前楼。开场白里的样式会影响整个聊天。类名要加独特前缀（例如 `yw-`），不要写 `p`、`h1` 这类裸标签选择器。
- 用户的「自定义 CSS」是全局注入的，不经过作用域处理。那是主题的领地，角色卡管不到。

## 3. Markdown 的坑（showdown，`simpleLineBreaks: true`）

1. **行首 4 个空格或 Tab 会变成代码块**（前面是空行或开头时）。HTML 不要缩进，或者缩进少于 4 格。
2. **只有部分标签会被识别为 HTML 块**：`div`、`p`、`pre`、`table`、`ul`/`ol`、`h1-6`、`blockquote`、`section`、`header`/`footer`、`article`、`aside`、`nav`、`figure`、`style`、`audio`/`video`、`canvas` 等。条件是开标签在行首、前面最多 3 个空格。被识别的块原样保留，不加 `<br>`。
3. `details`、`summary`、`span`、`button`、`label`、`img`、`input`、`center` **不在列表里**，会被当作行内内容包进 `<p>`，换行变成 `<br />`。用 `div` 包住它们。
4. **HTML 块之间的空行**会产生 `<p>` 段落间距（`.mes_text p { margin-bottom: 10px }`）；**行内 HTML 之间的单换行**会变成 `<br>`。原生 HTML 要写得紧凑：标签之间不留空行，最好不换行。
5. 开场白里的 `<!DOCTYPE>`、`<head>`、`<title>` 会被删掉，但它们之间的换行会留下来变成空行。**原生路线不要写完整 HTML 文档。**
6. 围栏 ` ``` ` 前面最多 3 个空格，否则不被识别为代码块。

## 4. 代码块里的实体会被多解码一次

showdown 把代码里的 `&` 转成 `&amp;`、`<` 转成 `&lt;`，ST 随后又把 `&amp;` 还原成 `&`（`script.js:1780-1782`）。结果：源码里的 `&lt;` 在浏览器里显示为 `<`。JSR、小白X 都用 `textContent` 取代码，拿到的是**解码过一次**的文本。

- 源码写 `&amp;`，iframe 里得到 `&`；写 `&lt;`，得到 `<`。
- **iframe 界面的源码里不要写任何实体。** 转义交给 DOM：`box.textContent = s; return box.innerHTML;`。
- AI 正文经 `$1` 插入后同样会被解码一次。正文里如果真有 `&lt;`，会变成 `<`。

## 5. 酒馆助手 JS-Slash-Runner（JSR）

- **识别条件**：任意 `<pre>` 的文本包含 `html>`、`<head>` 或 `<body`（大小写敏感）。**HTML 片段和单独的 `<script>` 不会被识别。** 所以要写 `<!DOCTYPE html><html>…`。
- **iframe**：默认 srcdoc，可选 blob。**没有 sandbox，与酒馆同源**：可以访问 `window.parent.document`。
- **注入**：jQuery、jQuery-UI、Vue、VueRouter、Tailwind、FontAwesome（部分走 CDN）；`TavernHelper` 的全部方法展开到 window；`SillyTavern`、`toastr`、`YAML`、`showdown`、`_`、`z`；存在时还有 `Mvu`。
- **外壳样式**：`html, body { margin:0 !important; overflow:hidden !important; max-width:100% !important }`。界面内部的滚动区要自己做，根节点不会滚动。
- **高度**：对 body 挂 ResizeObserver，每帧读取 `body.scrollHeight` 并写入 iframe 高度。
- **vh 处理**：**只**把 `min-height: …vh` 换成 `var(--TH-viewport-height)`（父窗口高度）。`height: 100vh`、`max-height` 和 `100%` 都不处理。
- **设置**：渲染深度（即「激活楼层」，默认 0 表示全部）；代码折叠（即「隐藏原代码」，默认只折叠前端代码块）；Blob URL 渲染（方便 F12 调试）。

## 6. 小白X（LittleWhiteBox）

- **识别条件**比 JSR 宽，满足任一即可：
  - 含 `<!doctype`、`<html` 或 `<script`（不分大小写）；
  - 以 `div`、`style`、`svg`、`table`、`button`、`details` 等 HTML 片段开头；
  - 整块只是一个网址，或带 `<!-- xb-src: URL -->`。
- **iframe**：默认 srcdoc，可选 blob；**没有 sandbox，同源**。wrapper 插在 pre 前面，pre 被隐藏。
- **注入**：`STscript()`（执行斜杠命令）、`callGenerate()`（在页面里调用 AI）、头像 CSS 变量、上下文与酒馆事件的 postMessage 广播。**没有 jQuery 和 TavernHelper。**
- **高度**：测量 body 直接子元素的包围盒（跳过隐藏元素，但**计入 fixed 元素**），变化 ≥2px 才上报。
- **vh 处理很激进**：强制 `html, body { height:auto; min-height:0; max-height:none }`；内联 `100vh` 改成 `height:auto; min-height:600px`；样式表里所有 vh 高度改成 auto。全屏布局会变样。
- **渲染楼层**：默认只保留最近 **5** 楼的 iframe，更早的楼层恢复显示源码。
- 开启渲染后会全局隐藏 `.mes_text pre`，所以**普通代码块在被处理前也看不见**。

## 7. JSR 与小白X 同时启用

- 原生 ST 里两者都会接管同一个 pre，没有任何协调逻辑。实测**同一楼会出现两份界面**。
- TT 的 bounded ChatSurface 模式下，两者都开着代码块渲染会直接报错、拒绝启动。
- 结论：**告诉用户只启用其一。**

## 8. TauriTavern 2.4.0

- `messageFormatting` 与 ST 基本一致，第 1–4 节都适用。多出 `AFTER_REGEX` / `AFTER_MARKDOWN` 两个格式化 hook。
- **TT 原生 Code Render**（TT 源码中的 `html-code-preview.js`）：
  - 默认**关闭**；只要启用了 JSR 或小白X 扩展，它就被抑制。
  - 识别 `<html`、`<!doctype`、`<script`。
  - iframe 是 srcdoc 加 `sandbox="allow-scripts allow-forms allow-modals"`，**不同源，没有任何酒馆 API**。
  - 最小高度 220px，高度大概率只增不减 [推断]。
  - 只适合「隔离的静态小页面」。
- **兼容第三方渲染器**：
  - Static + Embedded Runtime：按可见性和预算停放或恢复 JSR / 小白X 的 iframe，超预算时显示占位。
  - Bounded ChatSurface：要求渲染器注册 participant，JSR 和小白X 都已接入。
- **视口**：`vh`、`fixed` 按普通浏览器坐标计算；Android 上 `100vh` 会随软键盘收缩。

## 9. iframe 高度循环依赖（JSR、小白X 通用）

渲染器让 iframe 高度跟随内容高度，而 `vh`、`%`、`fixed` 又以 iframe 为参照：

- **JSR**：内容写 `height:100vh` 或 `html, body { height:100% }` 时，内容高度等于 iframe 高度，iframe 永远缩不回去；再有 padding、margin 或边框，就会**每轮增长**。
- **fixed 元素**：不计入 `scrollHeight`，在 JSR 里可能量出 0；在小白X 里又会被计入，fixed 底栏也会形成循环。
- **`overflow:hidden` 根节点**：「全屏遮罩」「居中弹窗」只能显示在 iframe 内部。iframe 很高时，居中位置会落在屏幕外。

**做法**：

- 根布局只用固定像素、内容自然高度或 `aspect-ratio`。
- 需要视口高度时，用 JSR 的 `min-height:…vh`（会被换成 px）。
- 弹窗、大图挂到父页面（同源时可以），见 `card-ui/patterns`。
