---
name: card-ui
description: 为 SillyTavern（ST）与 TauriTavern（TT）编写、调试角色卡界面：开场白排版、正则美化、代码块+HTML 交给酒馆助手（JS-Slash-Runner）或小白X（LittleWhiteBox）渲染的 iframe 界面。用于“给角色卡做界面/状态栏/直播间 UI”“正则把正文替换成界面”“界面高度不停变长”“开场白 HTML 有大片空行”“在 ST/TT 里实测界面”这类任务，也作为 Cellar Studio 实现界面预览功能时的事实参考。
---

# 角色卡界面：编写与调试

先读懂渲染管线再动手。三份参考按需打开：

- `references/rendering.md`：ST/TT 原生管线、HTML 白名单、Markdown 坑、JSR / 小白X / TT Code Render 的识别与 iframe 机制。**涉及“为什么显示成这样”时必读。**
- `references/patterns.md`：三条实现路线的选择、正则模板、iframe 界面的布局与脚本写法清单。
- `references/debugging.md`：在 TT / ST 里用 CDP 实测（高度稳定性、截图、交互），以及写回角色卡的方法。

事实基于 ST 1.15、TT 2.4.0、JSR 4.12、小白X 3.3。版本变化后，先核对 `rendering.md` 里标了源码位置的条目。

## 流程

1. **确认需求与路线**（见 `patterns.md` 开头的选择表）
   - 只要排版和样式、不需要脚本：走**原生路线**（Markdown + HTML + `<style>`）。
   - 需要交互、动画循环、复杂布局，又不想让 HTML 占上下文：走**正则路线**。AI 只输出结构化纯文本，`markdownOnly` 正则在显示时把它替换成 ` ``` ` 代码块包着的完整 HTML 文档，交给 JSR 或小白X 渲染。
   - 不要依赖 TT 自带的 Code Render：它默认关闭，装了 JSR 或小白X 就失效，而且 iframe 不同源、没有任何酒馆 API。
2. **先备份**角色卡 PNG 和要改的正则（导出 JSON），再改。
3. **写界面**，遵守 `patterns.md` 的硬性规则，尤其是：
   - 根布局不用 `vh`、`height:100%`、`position:fixed`，否则 iframe 高度会循环增长；
   - 源码里不写 HTML 实体（`&amp;` 等），转义交给 DOM 完成；
   - 替换串里不要出现 `$` 加数字、`{{…}}`，除非是有意的捕获组或宏。
4. **实测**（`debugging.md`）：至少在宽屏、普通 PC、手机三种宽度下各采样几次 iframe 高度，确认稳定不增长；截图检查；点击交互逐项验证；读页面异常。
5. **写回两端**：TT 和 ST 的角色卡都要更新；离线改 PNG 时 `chara` 和 `ccv3` 两个文本块都要改。
6. **交付说明**里告诉用户：
   - JSR 与小白X 只启用其一，同时开会重复渲染；
   - 旧聊天里存的是旧开场白，要新开聊天才能看到新版；
   - 渲染插件的“激活楼层 / 渲染楼层”设置会影响多少楼显示界面。

## 收尾自查

- 三种宽度下高度稳定；长、短正文两种情况都看过。
- 界面相关的报错为零（`Runtime.exceptionThrown` 和 iframe 内的 console.error）。
- 正则 `findRegex` 足够具体：不会误匹配开场白、用户消息或别的正文。
- 新旧界面切换方式（启用一套、停用另一套）写进开场白或说明里。
