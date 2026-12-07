---
id: card-ui/patterns
title: 界面实现路线与写法
summary: 原生 / 正则 / iframe 三条路线的选择、正则模板、iframe 界面的布局与脚本写法清单、开场白
when: 动手写开场白界面、状态栏、正则美化之前
---
# 实现路线与写法

## 1. 选路线

| 需求 | 路线 | 说明 |
|---|---|---|
| 开场白排版、说明页、静态状态栏、折叠块、纯 CSS 动画 | **原生**：Markdown + 紧凑 HTML + 裸 `<style>` | 不依赖插件，ST/TT 都能显示；没有 JS |
| 每楼都有的大界面（直播间、仪表盘、游戏 UI），要 JS 交互 | **正则**：AI 输出结构化纯文本，`markdownOnly` 正则替换成 ` ``` ` 包着的完整 HTML 文档，交给 JSR 或小白X | 上下文里只有纯文本，省 token；用户必须装渲染插件 |
| 依赖酒馆 API（变量、斜杠命令、调用生成） | 正则路线，明确只支持其中一个插件 | JSR 有 TavernHelper / jQuery；小白X 有 STscript / callGenerate，两者 API 不同 |
| 隔离的小演示页 | TT Code Render | 默认关闭，不适合作为卡片前提 |

可以混用：开场白走原生，正文楼层走正则。

## 2. 原生路线写法

- HTML 写成**一整行或紧凑块**：标签之间不留空行；行首不要有 4 个以上空格。
- 用 `div` 包住 `details`、`span`、`button`、`img` 这些行内标签，避免被包进 `<p>`、产生 `<br>`。
- 只写裸 `<style>`。选择器用独特前缀的类名（例如 `.yw-title`），不要写裸标签选择器，因为样式会作用到所有楼层。
- 不写 `<!DOCTYPE>`、`<head>`、`<title>`、`<script>`；不要依赖 `html`、`body`、`:root`。
- 外链图片默认被拦。要么让用户放行「Ext. Media」，要么用酒馆本地资源。
- 正文里的引号会被包成 `<q>` 并改色。不想改色时，自己写 `.mes_text q` 的覆盖样式（注意作用域），或者改用别的引号。
- **注意开场白会被 AI 输出正则匹配**：正则路线的 `findRegex` 要写得足够具体，不要误伤开场白。

## 3. 正则路线

### AI 输出约定（写进角色描述或世界书）

示例，以 `---` 分段：

````text
正文段落……（可含 "对话" 与 *心理描写*）

```
CG:[微笑]
---
观众甲: 弹幕内容
【赠送者 | 礼物名 x 3】
---
『 周五 - 19:30 - 地点 - 晴朗 』
可达地点: A、B
Tips: 一句话
```
````

### 正则脚本

```json
{
  "scriptName": "【角色名】界面-风格名",
  "findRegex": "/^([\\s\\S]*?)```\\s*([\\s\\S]*?)```\\s*$/",
  "replaceString": "```\n<!DOCTYPE html>\n<html lang=\"zh\">…$1…$2…</html>\n```",
  "placement": [2],
  "markdownOnly": true,
  "promptOnly": false,
  "runOnEdit": true,
  "substituteRegex": 0,
  "trimStrings": [],
  "disabled": false
}
```

- `markdownOnly: true`：只改显示，存档和上下文保持纯文本。
- 想进一步省 token，可以再加一条 `promptOnly` 正则，把较早楼层的代码块从上下文里删掉（用深度限制）。
- 替换串整体用 ` ``` ` 包住，围栏单独成行。
- 多套风格做成多条正则，同一时间只启用一条，在开场白或说明里写清楚切换方法。
- 换了正则，存档里的旧楼层也会按新正则显示。但开场白存在聊天文件里，旧聊天要新开才能看到新开场白。

### HTML 文档内部：硬性规则

1. **原文放进纯文本容器再读取**，不要直接拼进 JS 字符串：
   ```html
   <script type="text/plain" id="rawStory">$1</script>
   <script type="text/plain" id="rawPanel">$2</script>
   ```
   然后用 `document.getElementById('rawStory').textContent` 读取。原文里的引号、反引号、`${}` 都不会破坏脚本。唯一的例外是原文里出现 `</script>`。
2. **不写 HTML 实体**，转义用 DOM：
   ```js
   var box = document.createElement('div');
   function escapeHtml(s) { box.textContent = String(s); return box.innerHTML; }
   ```
3. **替换串里避开 `$数字` 和 `{{…}}`**：JS 正则替换里的 `'$1'` 会被正则引擎吞掉；`{{…}}` 可能被当成宏。真要用时拆开写，例如 `'$' + '1'`。
4. **正文按空行分段渲染成 `<p>`**。不要对整块源码用 `white-space: pre-line`，否则 HTML 源码里的换行和缩进都会显示成空行。
5. **`[hidden] { display:none !important; }`**。作者 CSS 里的 `display:flex` 会覆盖 `hidden` 属性。
6. **高度规则**（见 `card-ui/rendering#9. iframe 高度循环依赖（JSR、小白X 通用）`）：
   - 不用 `vh`；不给 `html`、`body` 设 `height:100%`；根布局不用 `position:fixed`；
   - 画面、聊天区用固定像素或 `aspect-ratio`；
   - 其余高度由内容决定。
7. **iframe 根节点不滚动**（JSR 强制 `overflow:hidden`）。长正文要放进自己的滚动区：
   ```css
   .story-wrap { position: relative; flex: 1; min-height: 320px; }
   .story { position: absolute; inset: 0; overflow-y: auto; }
   ```
   绝对定位的内容不参与行高计算，所以正文再长也不会把旁边的栏撑高。窄屏改成固定高度：`.story-wrap { height: 480px; }`。
8. **左右两栏等高**：grid 用 `align-items: stretch`，内容少的一栏 `align-self: start`，正文卡片会被拉伸到和另一栏等高。行高由内容决定，不会形成高度反馈。
9. **脚本里每行的 `*` 和 `"` 要成对**：酒馆显示前对整条消息做 `fixMarkdown`（`auto_fix_generated_markdown`，默认开，代码块也不例外），一行里 `*` 或 `"` 为奇数个时在行尾补一个，脚本会因此报语法错误、整个界面不出内容。正则里用 `{0,}` 代替 `*`、用 `\x2a` 匹配星号，字符串里的双引号写成 `\x22`；CSS 里的 `* { }` 改成具体选择器。见 `card-ui/rendering#1. ST 消息显示管线（`messageFormatting`，`script.js:1644-1803`）`。

### 常用组件写法

- **大图或弹窗居中**：iframe 和内容一样高，在 iframe 内部居中会跑到屏幕外。JSR 和小白X 的 iframe 都与酒馆同源，可以把遮罩挂到父页面：
  ```js
  function openViewer(url) {
    var host = null;
    try { if (window.parent !== window) host = window.parent.document; } catch (e) { host = null; }
    if (!host || !host.body) { /* 拿不到父页面（跨域沙箱）：退回在画面区域内显示 */ return; }
    var ov = host.createElement('div');
    ov.style.cssText = 'position:fixed;inset:0;z-index:2147483600;display:flex;align-items:center;justify-content:center;background:rgba(0,0,0,.85)';
    var img = host.createElement('img');
    img.src = url;
    img.style.cssText = 'max-width:92vw;max-height:92vh;object-fit:contain';
    ov.appendChild(img);
    function close() { ov.remove(); host.removeEventListener('keydown', onKey, true); window.removeEventListener('pagehide', close); }
    function onKey(e) { if (e.key === 'Escape') close(); }
    ov.addEventListener('click', close);
    host.addEventListener('keydown', onKey, true);
    window.addEventListener('pagehide', close); // 楼层重绘时 iframe 被拆，顺手清理
    host.body.appendChild(ov);
  }
  ```
  父页面上的 `vh` 是真实视口，所以这里可以用。样式全部写成内联，不要往酒馆页面插样式表。
- **弹幕区固定高度、新消息从底部进入**：
  ```css
  .chat { height: 100%; overflow: hidden; display: flex; flex-direction: column; justify-content: flex-end; }
  .chat > * { flex: none; }
  ```
  追加新消息后，移除已经完全滚出顶部的旧消息（`child.getBoundingClientRect().bottom <= chat.getBoundingClientRect().top`）。不要用「`scrollHeight` 超出就删」的写法，那样底部会留出空位。
- **可滚动聊天列表的自动贴底**：用一个 `stick` 状态记住用户是否在底部；只在用户自己滚动时更新它，忽略脚本设置 `scrollTop` 时触发的滚动事件。不要每次追加前现算「是否在底部」：iframe 还没显示时设置 `scrollTop` 不生效，算错一次就永远停住。
- **窄屏抽屉**：不要用 `position:fixed`。把抽屉 `position:absolute; top:0; right:0; bottom:0` 贴在卡片内部，高度等于卡片高度（卡片里的正文区设为固定高度）。卡片加 `overflow-x: clip`，藏住滑到外面的抽屉，又不裁掉纵向内容。开合时 iframe 高度不变。
- **单侧粗边框**：`border-left: 3px solid` 配合 `border-radius` 时，粗边和其他边在拐角斜着衔接（miter），再被圆角一弯，看起来像梯形。想要直角就去掉圆角，或者改用 `::before` 画一根竖条。
- **BGM**：`<audio preload="none">` 加按钮控制。浏览器会拦自动播放，要等用户点击后再 `play()`。替换串里可以用 `{{roll:1d16}}` 这类宏随机曲目。
- **动画**：循环动画会持续消耗性能，楼层多时很明显。给 `prefers-reduced-motion` 一个关闭开关；只对可见楼层运行定时器更好。

## 4. 开场白

- 开场白通常是使用说明页。用原生路线写，不要写完整 HTML 文档。
- 示例截图用 `<img>`：外链会被拦，要么提醒用户放行，要么换成本地资源。
- 用到的类名加前缀，样式写成一个裸 `<style>` 块。
- 写清：需要哪个渲染插件、只开其一、插件设置怎么配（隐藏原代码、激活楼层）、怎么切换界面风格。
