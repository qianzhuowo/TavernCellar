---
name: card-ui
description: 为 SillyTavern（ST）与 TauriTavern（TT）编写、调试角色卡界面：开场白排版、正则美化、代码块+HTML 交给酒馆助手（JS-Slash-Runner）或小白X（LittleWhiteBox）渲染的 iframe 界面。用于“给角色卡做界面/状态栏/直播间 UI”“正则把正文替换成界面”“界面高度不停变长”“开场白 HTML 有大片空行”“在 ST/TT 里实测界面”这类任务，也作为 Cellar Studio 实现界面预览功能时的事实参考。
---

# 角色卡界面：编写与调试

正文在 TavernCellar 的 AI 知识库里（与 Cellar 的 MCP 工具 `docs_read` 读到的是同一份），按需打开：

- [overview.md](../../../companion/knowledge/card-ui/overview.md)：路线选择、流程、硬性规则、收尾自查。**先读这一份。**
- [rendering.md](../../../companion/knowledge/card-ui/rendering.md)：ST/TT 原生管线、HTML 白名单、Markdown 坑、酒馆助手 / 小白X / TT 的 iframe 机制与高度循环。
- [patterns.md](../../../companion/knowledge/card-ui/patterns.md)：三条实现路线、正则模板、iframe 界面的布局与脚本写法。
- [debugging.md](../../../companion/knowledge/card-ui/debugging.md)：用 CDP 在 TT / ST 里实测、截图、交互，写回角色卡。

文中 `card-ui/patterns#…` 这样的写法是知识库 id，对应同一目录下的文件与小节。
