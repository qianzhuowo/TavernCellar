# AI 工具（MCP 服务）

> 状态：M1、M2 已实施（`cellar mcp`、知识库、工作区读写工具、`lorebook_edit`、`regex_test`、写入开关、Studio 设置里的启动配置）；M3（预览工具）为设计。对应 [ROADMAP](ROADMAP.md) 阶段 6 的「MCP 服务」与阶段 7.6「AI 调试工具」（`docs/ui-preview.md` §9）。
> 首个验证客户端是 VS Code 扩展 LimCode test；按 MCP 标准实现，其他客户端（Claude Code、Codex、Copilot 智能体模式等）同样可用。

## 1. 目标与范围

让 VS Code 里的 AI 帮用户写人物资料、世界书和界面，并且自己能看到界面效果：

- **查资料**：写法指南、界面渲染事实、工具说明放在同一个知识库，先看目录，需要哪块读哪块；
- **读写工作区**：读卡、改文件、增删世界书条目、新建资料项，全部只落在工作区草稿，可撤回、可存档；
- **试正则**：按酒馆语义跑「写入存档 / 显示 / 发给 AI」三栏；
- **看效果**：让 Cellar Studio 渲染界面预览（近似或高保真），返回高度序列、报错、截图。

不做：

- 同步、推送、发布到酒馆，取出、拉取、绑定、改名、换头像、移除、设置类操作——这些仍由用户在 Studio 里点（原则 1「只有 Cellar Link 写酒馆」不变，AI 碰不到酒馆）；
- 在 Studio 里内置 agent 循环（`ui-preview.md` §9 的决定）；
- 执行命令、读写工作区以外的路径（原则 7）。

## 2. 客户端事实（LimCode test，HEAD `1f5968c4`）

设计受下面这些事实约束，依据是对其源码的只读调研：

| 事实 | 影响 |
|---|---|
| 只支持 **tools**；不读 resources、prompts，也不把 initialize 的 `instructions` 放进系统提示 | 知识库只能经工具提供（`docs_index` / `docs_read`），不用 resources / prompts |
| 传输只有 stdio 和 Streamable HTTP，没有旧版 SSE | 用 stdio |
| 连接断开后不自动重连，只在设置页保存、扩展宿主启动时重连；工具列表只在连接时取一次 | MCP 进程不能随伴侣程序重启而断：做成独立的薄客户端（§3）；工具列表固定，功能关闭时工具照样列出、调用时报错 |
| AI 看到的工具名是 `<服务名>_<工具名>`，只允许 `[A-Za-z0-9_-]`，最长 64；点号会被改写 | 服务名 `cellar`，工具名用下划线，如 `cellar_docs_read` |
| 单个工具结果约 4000 token，超出只保留开头预览 | 每个结果控制在约 6000 个汉字以内；长内容分页（`offset` / `nextOffset`） |
| 结果里的 `image`（png / jpeg / webp）会作为图片交给模型 | 截图用 image content 返回 |
| `structuredContent` 与 text 一起原样交给模型 | 只返回 text，不重复给 `structuredContent` |
| 风险等级：`readOnlyHint` → 读；`destructiveHint` → 写；都没有 → 命令；两个都为 true 会报错 | 读工具只标 `readOnlyHint`；写工具只标 `destructiveHint`（虽可撤回，但它确实改内容） |
| 默认每次调用都要用户批准；可以按工具设置自动批准；`readOnlyHint` 不等于自动放行 | 文档里告诉用户：读工具建议设为自动批准，写工具按需 |
| stdio 的 stderr 接成管道但从不读取 | MCP 进程不往 stderr 写日志，日志写 `~/.tavern-cellar/mcp.log` |
| 每个对话轮次 MCP 工具最多同时跑 4 个；请求超时用 SDK 默认值（约 60 秒，未核实） | 渲染类工具必须在超时内返回：等不到就报错，不让客户端挂住 |

## 3. 进程与传输

```
LimCode test ──stdio(JSON-RPC)──► cellar mcp（独立 Node 进程，随客户端启停）
                                   ├ 知识库工具：直接读 companion/knowledge/（不需要伴侣程序在运行）
                                   └ 其余工具：HTTP ──► 伴侣程序 /api/*（内部令牌，与 CLI 同一条路）
                                                          └ 预览类：SSE ──► Cellar Studio 渲染，结果 POST 回来
```

- **`cellar mcp`** 是 CLI 的一个子命令（`companion/src/cli.js` → `companion/src/mcp/`）。它和 `cellar status` 等命令一样，用 `~/.tavern-cellar/config.json` 里的端口与内部令牌调用 HTTP 控制接口，不在进程里跑引擎。好处：
  - 伴侣程序、Studio 重启时 MCP 连接不断，下一次调用自动连上（每次调用单独发 HTTP 请求）；
  - 一切业务逻辑仍只在伴侣程序里一份，MCP 只是外壳（`ui-preview.md` §9）。
- 伴侣程序没在运行时，除知识库外的工具都返回错误「没连上 TavernCellar：请先打开 Cellar Studio（或运行 `cellar serve`）」。不自动替用户启动。
- 日志写 `~/.tavern-cellar/mcp.log`（`CELLAR_HOME` 下），stdout 只输出协议消息。
- **协议实现**：自己写最小的 stdio JSON-RPC（换行分隔），只实现 `initialize`、`notifications/initialized`、`ping`、`tools/list`、`tools/call`，不引入 `@modelcontextprotocol/sdk`（它连带 zod 等依赖，而我们只用到这几条消息）。协议版本按客户端请求的版本协商，支持 `2025-06-18` 与 `2025-03-26`。initialize 结果里也给一段简短的 `instructions`（支持它的客户端能用上），内容就是「先调 `cellar_docs_index`」。
- **桌面安装版怎么启动**：用户机器上不一定有 Node。Electron 的可执行文件在环境变量 `ELECTRON_RUN_AS_NODE=1` 下就是一个 Node：
  - 命令：`<安装目录>\Cellar Studio.exe`
  - 参数：`<安装目录>\resources\app.asar\companion\src\cli.js mcp`
  - 环境变量：`ELECTRON_RUN_AS_NODE=1`

  已实测：Node 模式下 `cli.js` 直接从 `app.asar` 加载运行（Electron 33 / Node 20.18），不走 `main.cjs`，与正在运行的 Studio 互不影响。命令与参数由伴侣程序按当前运行的程序给出（`mcpLaunch()`，`GET /api/settings` 的 `mcp`），源码运行时就是 `node` 加仓库里的 `cli.js`。知识库随打包复制（`desktop/scripts/stage.mjs`）。
- **源码运行**：命令 `node`，参数 `<仓库>\companion\src\cli.js mcp`。
- Studio 设置新增「AI 工具（MCP）」一节：显示本机对应的命令、参数、环境变量，带「复制」按钮；另有 §6 的写入开关。用户把这三项填进 LimCode 的 MCP 设置页（stdio）。

### 3.1 一键安装到 AI 客户端

Studio 设置「AI 工具（MCP）」列出本机找到的客户端（配置文件夹存在，或配置里已经有 `cellar`），每个一个「安装 / 更新」按钮；实现在 `companion/src/mcp/install.js`，接口 `GET /api/mcp/clients`、`POST /api/mcp/install`（不在 AI 可访问的白名单里）。

| 客户端 | 配置文件 | 写入位置 |
|---|---|---|
| Claude Code | `~/.claude.json` | `mcpServers.cellar`，带 `type: "stdio"` |
| Codex | `~/.codex/config.toml` | `[mcp_servers.cellar]` 与 `[mcp_servers.cellar.env]` |
| VS Code（Copilot） | `%APPDATA%/Code/User/mcp.json` | `servers.cellar`，带 `type: "stdio"` |
| Cursor | `~/.cursor/mcp.json` | `mcpServers.cellar` |
| Claude Desktop | `%APPDATA%/Claude/claude_desktop_config.json` | `mcpServers.cellar` |

- 写入的命令、参数、环境变量就是 `mcpLaunch()`。状态分「已安装 / 路径已变，需更新 / 未安装 / 配置文件无法解析」：移动或升级 Cellar Studio 后显示「需更新」，点一次即可。
- 只增改 `cellar` 这一项，其余内容保留；写之前把原文件备份为 `<文件>.cellar.bak`，写入用临时文件加改名。JSON 配置解析不了（如带注释的 JSONC）就报错、不写；TOML 只按行替换 `cellar` 的两张表，不重排其他内容。
- 另有「写卡 skill」：`~/.agents/skills/cellar/SKILL.md` 与 `~/.claude/skills/cellar/SKILL.md`，告诉 AI 写卡前先调 `docs_index`，补上 LimCode 等不读 `instructions` 的客户端。
- LimCode 的 MCP 配置存在它自己的存储里，外部改了不会重连，所以不在一键安装里，仍用上面的「复制」三项。

## 4. 知识库

### 4.1 位置与组织

所有给 AI 的资料放在一个目录 **`companion/knowledge/`**，随伴侣程序打包（`desktop/scripts/stage.mjs` 增加复制这一目录）：

```
companion/knowledge/
├─ start.md                  从这里开始：能做什么、工作流、写入与存档规则、同步由用户做
├─ workspace.md              工作区里一张卡、一本世界书由哪些文件组成，AI 该改哪个文件
├─ character.md              人物资料怎么写（新写）
├─ lorebook.md               世界书怎么写（新写）
├─ regex.md                  正则：放置位置、显示 / 提示词 / 存档三条路、捕获组与宏
├─ preview.md                预览工具的结果怎么看：高度序列、增长标记、501 调用、截图
└─ card-ui/                  角色卡界面（由 .agents/skills/card-ui/ 迁入）
   ├─ overview.md            原 SKILL.md 正文：路线选择、流程、收尾自查
   ├─ rendering.md
   ├─ patterns.md
   └─ debugging.md
```

- **一个来源**：`.agents/skills/card-ui/references/` 的三份文件迁到 `card-ui/`，原 skill 只留 `SKILL.md`，正文改成指向这些文件的相对路径（仓库里的开发 agent 照常能用）；`studio/src/render/frames.js` 等处的引用同步改路径。知识库里不再出现第二份 card-ui。
- 每个文件开头有 YAML 头，**目录由它生成**，不另外维护一份清单：

  ```markdown
  ---
  id: lorebook
  title: 世界书怎么写
  summary: 条目的关键词、触发方式、插入位置与深度、顺序、递归、概率；条目正文的写法
  when: 新建或修改世界书条目、条目不触发或触发太多时
  ---
  ```
- 与开发文档的关系：`workspace.md` 是 `docs/workspace-format.md` 中 AI 需要的那部分（文件布局、哪些文件可以改、YAML 头怎么写），按「怎么用」写，不讲编解码内部。改动工作区格式时两边一起改，列入 `docs/development.md` 的推送前检查。
- 内容的事实依据与 card-ui 相同：以 ST 1.15 / 1.19 与 tt 2.4 的源码为准，涉及源码位置的写明出处；字段名与酒馆中文界面一致（`docs/studio-design.md` 附录 A）。

### 4.2 新写的两份指南

**`character.md` 人物资料怎么写**

- 各字段的作用和它们进提示词的位置：描述、性格、场景、第一条消息、其他开场、对话示例、创作者注释（不进提示词）、角色备注（深度提示词）、主提示词与后续历史指令覆盖；
- 宏：`{{char}}`、`{{user}}` 等常用宏，什么时候用；
- 篇幅与 token：哪些字段常驻上下文，拆到世界书的时机；
- 开场白：和界面的关系（界面走正则，开场白不常驻大段 HTML，见 `card-ui/`）；
- 对应的工作区文件（`description.md`、`first_mes.md`、`alternate_greetings/NN.md` ……）。

**`lorebook.md` 世界书怎么写**

- 条目字段：主关键词与次关键词、选择逻辑、常驻（蓝灯）、插入位置与深度、顺序、概率、递归相关开关、粘滞与冷却、分组；默认值以 `newWorldInfoEntryDefinition` 为准；
- 关键词怎么选（避免误触发、正则关键词）；
- 条目正文怎么写（第三人称事实、一条一事、互相引用时的递归）；
- 角色绑定的世界书与卡内嵌世界书的区别（工作区里分别是独立世界书项和 `character_book/`）；
- 对应的工作区文件与 YAML 头写法；新建条目可以直接用 `cellar_lorebook_edit`。

### 4.3 两个工具

| 工具 | 参数 | 返回 |
|---|---|---|
| `docs_index` | 无 | 全部文档的 `id`、标题、`summary`、`when`，以及每份文档的二级标题（可直接按小节读）。描述里写明「处理角色卡、世界书、正则、界面任务前先调用」 |
| `docs_read` | `id`（如 `lorebook`、`card-ui/patterns`；可带小节 `lorebook#关键词`）、`offset` | 文本；超出单次预算时在段落边界截断并给出 `nextOffset` |

- 文档本身也互相引用（「详见 `card-ui/rendering#Markdown 的坑`」），AI 照这个 id 再读。
- 不做全文检索：文档少、目录带小节，读目录就够了（60/95）。
- 这两个工具在 `cellar mcp` 进程里直接读文件，不经伴侣程序。

## 5. 工具清单

名称前缀 `cellar_` 由客户端加上。下表只写语义，参数细节实施时以 companion/src/mcp/tools.js（新文件） 的 schema 为准。

### 5.1 工作区：读（`readOnlyHint`）

| 工具 | 对应接口 | 说明 |
|---|---|---|
| `items_list` | `GET /api/status` | 工作区里的资料项：路径、类型、名称、草稿里有没有修改、文件能否解析（`error`）、卡依赖的脚本框架。不含酒馆侧细节 |
| `item_files` | `POST /api/item/files` | 一项由哪些文件组成：相对路径、大小、是不是卡内容（`owned`）、是否只读 |
| `file_read` | `POST /api/item/file` | 读一个文件，返回文本与 `hash`；长文件分页 |
| `history_list` | `POST /api/history` | 一项的存档列表（编号、时间、说明、标签） |
| `history_diff` | `POST /api/history/diff` | 两个版本（或某版本与草稿）之间这一项的差异，按文件给出 |

### 5.2 工作区：写（`destructiveHint`，受 §6 开关控制）

| 工具 | 对应接口 | 说明 |
|---|---|---|
| `file_write` | `PUT /api/item/file` | 写一个文件。改已有文件必须带 `file_read` 拿到的 `hash`（不符即冲突，返回当前 `hash`，AI 重新读后再改）；新建文件不带 `hash`，文件已存在则报错。不带 `hash` 即新建（例如新增 `alternate_greetings/03.md`），中间文件夹自动创建 |
| `file_delete` | `POST /api/item/file/delete` | 删除一个文件（如删掉一条其他开场），带 `hash`；`cellar-item.json` 不能删 |
| `lorebook_edit` | `POST /api/item/entries` | 世界书条目的结构化增删改（`create` / `set` / `delete`，与 Studio 同一条路），新条目自动编号、按模板补齐字段；比手写 YAML 头可靠 |
| `item_create` | `POST /api/create` | 新建未绑定的角色卡 / 世界书（只在工作区，发布由用户做） |
| `item_undo` | `POST /api/item/undo` | 撤回这一项最近一步修改（与 Studio 检查栏的「撤回」是同一组步骤） |
| `history_commit` | `POST /api/history/commit` | 存档：把选中的项记录为一个版本，带说明。知识库 `start.md` 规定只在用户要求时存档 |
| `version_restore` | `POST /api/history/restore` | 把一项恢复到某个存档（恢复本身进草稿、可撤回） |

所有写入走伴侣程序已有的写入路径：项锁、哈希防覆盖、撤回步骤、草稿快照、外部修改检测，Studio 打开着这一项时照常自动刷新。写入后若该项开了「随时同步」，伴侣程序照常推送——这是用户自己对这一项的选择，不是 AI 发起的同步。

### 5.3 正则（`readOnlyHint`）

| 工具 | 对应接口 | 说明 |
|---|---|---|
| `regex_test` | `POST /api/regex/test`（`companion/src/regex-test.js`） | 用指定项里的正则脚本（或临时给出的脚本）处理一段文本，返回「写入存档 / 显示 / 发给 AI」三栏结果、每条脚本是否命中、未展开的宏。与 Studio「试一试」同一份语义 |

正则语义在 `shared/regex.js`（零依赖，原在 Studio 的 render 目录），Studio 与伴侣程序共用，测试在 `companion/test/regex-semantics.test.mjs`；渲染相关的代码（showdown、DOMPurify、iframe）仍留在 `studio/src/render/`，`shared/` 保持零依赖。

### 5.4 界面预览（需要 Studio 打开，方案 A）

| 工具 | 说明 |
|---|---|
| `preview_render` | 渲染一项的一条开场白（或一段给定正文），参数：`mode`（`approx` 近似 / `hifi` 高保真，默认用 Studio 里上次选的）、渲染方式（`default` / `xiaobaix` / `helper`）、宽度（`fit` / `390` / 自定义像素）、`capture`（是否附截图）。返回：每个 iframe 的高度采样序列与「持续增长」标记、页面与 iframe 内的报错、未展开的宏；高保真另附 501 接口调用与保存次数。`readOnlyHint` |
| `preview_capture` | 截当前预览区域，返回 PNG（image content）。`readOnlyHint` |
| `preview_logs` | 读最近一次预览的完整日志（报错、模拟接口调用、高保真会话日志），分页。`readOnlyHint` |

流程：

1. `cellar mcp` 调 **新增** `POST /api/render/run`；
2. 伴侣程序经 Studio 的事件流（`/studio/events`）发 `render-request`（带请求编号）。没有已连接的 Studio 页面时直接报错「界面预览需要打开 Cellar Studio」，不排队等待；
3. Studio 打开这一项的「界面预览」，按参数切换模式、渲染方式、宽度，顶部显示「AI 正在预览」。用 Studio 自己的预览而不是隐藏窗口：用户能看到 AI 在看什么，渲染与截图也和用户手动操作完全一致，不另写一套；
4. 渲染稳定后（高度采样结束，约 3 秒，与现有的增长判断同一套），Studio 把结果 `POST /api/render/result`（带请求编号），截图用现有的 `cellar:capture-rect`，但写入返回值而不是剪贴板；
5. 伴侣程序把结果交回 `cellar mcp`。总超时 30 秒（高保真首次启动酒馆可能更久：超时报错并说明「酒馆前端还在启动，稍后再调」，不阻塞客户端）。

- 近似预览的测量在 Studio 页面里直接拿得到。高保真页面在另一个端口（不同源）：由高保真页面里已有的 Cellar 预览脚本（顶部的 Cellar preview 栏）采样高度、收集报错，用 `postMessage` 回给 Studio。
- 浏览器形态的 Studio 没有截图能力（没有 preload），`capture` 时报错说明，不退回别的方式。
- 高保真会话的保存只进临时目录，关闭即删（`ui-preview.md` §6），AI 预览不会改到任何东西。

### 5.5 暂不提供

| 能力 | 原因与时机 |
|---|---|
| `preview_inspect`（按选择器取元素盒模型与命中样式） | 依赖 7.5 的元素拾取，拾取做完后加 |
| 提示词预览（`POST /api/preview`，酒馆 dryRun） | 看的是酒馆里已同步的版本，而同步要用户做；等有明确需求再加 |
| 真实酒馆里渲染与截图（7.4） | 随 7.4 与「允许调试与截图」开关一起做 |
| 方案 B：不开 Studio，伴侣程序用无界面浏览器渲染 | 预览工具的结果格式不变，只换执行方；以后再做 |

## 6. 写入权限与可追溯

- Studio 设置「AI 工具（MCP）」里的开关「**允许 AI 修改工作区**」，**默认打开**（用户决定：改的只是草稿，能撤回、能存档）。关闭后写工具照样列出（客户端只在连接时取一次工具列表），调用时返回「已在 Cellar Studio 设置里关闭」。
- 开关存在伴侣程序配置里（`ui.aiWrite`），由伴侣程序在接口处检查：`cellar mcp` 的请求带请求头 `X-Cellar-Client: mcp`，写类接口见到它且开关关闭就拒绝；带这个请求头的请求也只能访问工具用到的接口（`server.js` 的 `AI_READ_ROUTES` / `AI_WRITE_ROUTES`），同步、取出、发布、设置等一律拒绝。CLI 与 Studio 的请求不受影响。
- AI 的每次写入在伴侣程序日志里记一行「AI 修改了 `<项>/<文件>`」，Studio 底部日志与状态刷新照常显示；Studio 打开着该项时右下角提示一次。
- 撤回与存档沿用现有机制，不另做：撤回是每项最多 30 步的撤回栈（Studio「撤回」与 `item_undo` 共用），「撤销当前的修改」回到最近一次存档；存档是 git 历史里的版本（`docs/versioning.md`）。

## 7. 结果格式与错误

- 每个结果是一段 text，先给一行结论（例如「3 个 iframe，#1 高度持续增长：320 → 640 → 1280」），再给细节；路径用工作区相对路径。
- 单个结果不超过约 6000 个汉字；超出的分页，附 `nextOffset`。截图另作 image content，不计入文本预算。
- 错误用 `isError: true`，文本说明原因和下一步，例如：
  - 「`characters/X/first_mes.md` 在别处被修改了，当前 hash 为 …；请重新 `file_read` 后再改」；
  - 「`characters/X/` 的文件无法解析：`character_book/0003-城门.md` 第 4 行 YAML 有误」；
  - 「没连上 TavernCellar：请先打开 Cellar Studio」。
- 不猜默认结果：渲染没稳定、Studio 没回应、伴侣程序版本过旧（缺接口）都直接报错。

## 8. 代码位置

```
companion/src/mcp/
  server.js        stdio JSON-RPC：initialize / tools/list / tools/call / ping
  tools.js         工具定义（名称、描述、schema、annotations）与到 HTTP 接口的映射
  docs.js          知识库：读 YAML 头生成目录、按 id / 小节 / offset 读取
companion/knowledge/          知识库（§4）
shared/regex.js               正则语义（Studio 与伴侣程序共用）
companion/src/server.js       新增 /api/regex/test、/api/render/run、/api/render/result、/api/item/file/delete；写入开关检查
studio/src/editors/RenderPreview.vue   响应 render-request，回传结果
desktop/main.cjs              截图结果返回给页面（现有 capture-rect 增加「返回而不复制」）
```

## 9. 阶段拆分与验收

| 阶段 | 内容 | 验收 |
|---|---|---|
| M1 | `cellar mcp` 骨架；知识库（迁入 card-ui，新写 `start`、`workspace`、`character`、`lorebook`、`regex`）；`docs_index` / `docs_read`；工作区读工具；Studio 设置里的启动配置 | 在 LimCode test 里配置 stdio，AI 只靠工具说清楚一张测试卡的结构，并按需读到 `lorebook#关键词` 一节；伴侣程序重启后无需重新保存 MCP 设置即可继续调用 |
| M2 | 写工具；写入开关；`regex_test`（迁移 shared/regex.js（新文件））；历史工具 | AI 给 `TavernCellar_Test_WI` 新增、修改、删除条目，Studio 实时刷新，逐步撤回回到原样；开关关闭时写入被拒；`regex_test` 结果与 Studio「试一试」一致 |
| M3 | 预览工具（先近似，后高保真）；截图 | `ui-preview.md` §11 的 7.6 验收：外部 agent 只用工具完成一次「发现高度循环 → 改文件 → 复测」；Studio 未打开时报错清楚 |
| 以后 | `preview_inspect`（随 7.5）、真实酒馆验收（随 7.4）、方案 B、VS Code 扩展（ROADMAP §8） | — |

实机验证只用 `TavernCellar_` 前缀的测试数据（ROADMAP §10），结果记在本机 `*.local.md`。

## 10. 待定事项

- 预览稳定判定的等待时长是否需要按卡调整（先用固定 3 秒采样，实测后再定）。
- 是否给 LimCode 等支持 skill 的客户端额外生成一个入口 skill（只写「先调 `cellar_docs_index`」）。目前靠工具描述与 `instructions` 足够，等实测发现 AI 不会先查目录再加。
