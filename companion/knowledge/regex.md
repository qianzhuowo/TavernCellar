---
id: regex
title: 酒馆正则怎么写
summary: 正则脚本字段、作用范围、写入存档 / 仅显示 / 仅提示词三条路、捕获组与宏、全局 / 预设 / 角色正则的区别与执行顺序，以及对应的工作区文件
when: 新建或修改正则脚本、正则不生效或误伤、要决定正则放全局还是放卡里时
---
## 字段

数据结构见 `public/scripts/char-data.js:RegexScriptData`，编辑器在 `public/scripts/extensions/regex/index.js`，执行在 `engine.js`。中文名取自 `zh-cn.json`。字段、取值和执行规则在 ST 1.15 / 1.19、TT 2.4 一致（1.15 与 1.19 的 `engine.js` 完全相同；TT 2.4 没有新增字段），差异只在 TT 的执行方式，见「三条路」末尾。

| 字段 | 中文名 | 说明 |
|---|---|---|
| `id` | — | UUID。工作区按它合并。新建时不写，伴侣程序写回前会自动生成并写进文件（`companion/src/codec/character-parts.js:assignScriptIds`）。ST 1.15 / 1.19、TT 2.4 自己也会在迁移、渲染时补缺失的 id（`index.js:migrateSettings`、`renderScript`） |
| `scriptName` | 脚本名称 | 不能为空 |
| `findRegex` | 查找正则表达式 | `/pattern/flags` 写法，见「查找与替换」 |
| `replaceString` | 替换为 | 可以用 `{{match}}`、`$1`、`$<name>` 和宏 |
| `trimStrings` | 修剪掉 | 字符串数组：从每个捕获组的内容里删掉这些字符串，再代入替换串 |
| `placement` | 作用范围 | 数组：1 用户输入、2 AI输出、3 快捷命令、5 世界信息、6 推理（`engine.js:regex_placement`；0 已废弃，4 是旧版遗留） |
| `disabled` | 已禁用 | |
| `markdownOnly` | 仅格式显示 | 见「三条路」 |
| `promptOnly` | 仅格式提示词 | 见「三条路」 |
| `runOnEdit` | 在编辑时运行 | 用户编辑消息后，对编辑结果执行一次 |
| `substituteRegex` | 正则表达式查找时的宏 | 0 不替换 / 1 替换（原始）/ 2 替换（转义）（`substitute_find_regex`） |
| `minDepth` / `maxDepth` | 最小深度 / 最大深度 | null 表示不限，见「深度」 |

- 作用范围里，「AI输出」也包括开场白：新聊天的第 0 楼和其他开场在写入存档时就经过 AI 输出的正则（`script.js` 中的 `getRegexedString(firstMes, regex_placement.AI_OUTPUT)`）。
- 「快捷命令」作用于 `/sendas`、`/sys` 这类命令发出的消息，以及旁白消息的显示。
- 「世界信息」只在勾了「仅格式提示词」时才有效：条目正文只在拼提示词时经过正则（`world-info.js` 中 `getRegexedString(…, WORLD_INFO, { isPrompt: true })`）。
- 「推理」作用于思维链：解析出来时改写存档，显示时可以配合仅格式显示，拼提示词时可以配合仅格式提示词。

## 三条路

判断条件在 `engine.js:getRegexedString`：

| 勾选 | 何时执行 | 效果 |
|---|---|---|
| 都不勾 | 用户发送时（`script.js:sendMessageAsUser`）、AI 回复收尾时（`script.js:cleanUpMessage`），以及「在编辑时运行」 | **直接改写存档里的 `mes`，无法还原**。显示和提示词都基于改写后的文本 |
| 仅格式显示 `markdownOnly` | 渲染消息时（`script.js:messageFormatting`，`isMarkdown: true`） | 只改显示。存档和提示词不变。**界面正则用这个** |
| 仅格式提示词 `promptOnly` | 拼提示词时（`script.js` 中对 `coreChat` 的 `isPrompt: true`） | 只改发给 AI 的内容。存档和显示不变 |
| 两项都勾 | 显示和提示词两处 | 两处都改，存档不变 |

- 都不勾的正则在显示和拼提示词时**不会**再执行，因为源码假设存档已经改过了。所以这类正则加上或改动之后，只对之后的新消息生效，旧楼层不会变。
- 「在编辑时运行」只对都不勾的正则起作用：编辑调用时既不传 `isMarkdown` 也不传 `isPrompt`（`script.js:updateMessage` 的 `isEdit: true`），仅格式类的正则在这条路上不会执行。
- 选择：
  - 想把显示美化、换成界面 → 仅格式显示。
  - 想在上下文里删掉或缩短内容（旧楼层的状态栏、HTML、思维链）、省 token → 仅格式提示词，加深度限制。
  - 想永久清理 AI 输出里的固定垃圾（比如多余的前缀）→ 都不勾。务必写得精确，因为这条路无法还原。
- TT 2.4 中，显示和拼提示词这两处改为批量异步执行（`engine.js:getRegexedStringBatchAsync`），能移植的脚本放到 V8 worker 里跑（`tauri/regex/v8-regex-worker-client.js`），结果和顺序与 ST 相同。单条脚本超过 1.5 秒（`REGEX_EXECUTION_TIMEOUT_MS`）会被判超时，本次会话内暂停，并弹窗让用户选择「Allow anyway」。所以在 TT 里，回溯爆炸的正则不会卡死界面，但会突然失效。写入存档那条路仍是同步的 `getRegexedString`。

## 深度

- 深度从最新一条往前数：0 = 最后一条，1 = 倒数第二条。隐藏消息和系统消息不计入。
- 只在传了深度的地方检查（`getRegexedString` 的 `depth`）：拼提示词时的每条消息、显示时的每条消息、世界书 @D 条目（用条目的 depth）。写入存档那条路不检查深度。
- `minDepth`：深度小于它的不执行。`maxDepth`：深度大于它的不执行。为空或为 null 时不限。
- 典型用法：仅格式提示词 + `minDepth: 3`，删掉 3 楼以前的状态栏，最近几楼保留原样，让模型照着继续输出。

## 查找与替换

**写法**（`utils.js:regexFromString`）：

- 写成 `/pattern/flags`。**不带 `g` 只替换第一处匹配**，需要全局替换时加 `g`。常用的还有 `s`（`.` 匹配换行）、`m`、`i`。
- 不写两边的斜杠时，整串作为模式，没有标志。
- 标志不合法时，整串会被当成模式，结果是匹配不到。正则编译失败时，这条脚本静默跳过。
- `substituteRegex` 为 1 时，先把 `{{char}}` 等宏展开再编译；为 2 时，宏的值先转义正则特殊字符，适合名字里有 `.`、`(` 的情况。

**替换串**（`engine.js:runRegexScript`）：

- `{{match}}` 等于 `$0`，即整段匹配。
- `$1`、`$2`… 是编号捕获组，`$<name>` 是命名捕获组 `(?<name>…)`。**组不存在或没有匹配到时替换成空串。**
- 每个组代入前先删掉 `trimStrings` 里的字符串。修剪只作用于组的内容，不作用于整段输出。
- ST 用的是回调替换，所以 JS 原生的 `$&`、`` $` ``、`$'`、`$$` **不是**特殊写法，会原样输出。要输出整段匹配就用 `{{match}}`。
- 代入完成后，整段结果再做一次宏替换（`substituteParams`）。替换串里可以用 `{{user}}`、`{{char}}`、`{{roll:1d6}}`、`{{getvar::名}}`。

**坑**：

- 替换串里写的 JS 代码，或者任何文本，只要出现 `$数字` 就会被当成捕获组吞掉（例如 `'$1'`、`price $5`）。需要字面量时拆开写（`'$' + '1'`）。
- 替换串里偶然出现的 `{{…}}` 会被当成宏处理，未知的宏原样保留，但 `{{setvar::…}}` 这类宏会真的执行。
- 多条正则按顺序串联执行，后一条处理的是前一条的输出。
- 显示阶段的正则匹配的是存档原文（尚未经过 Markdown），但宏已经替换过。细节见 `card-ui/rendering`。

## 全局、预设与角色正则

`engine.js:SCRIPT_TYPES`、`getScriptsByType`：

| 类型 | 中文 | 存放 | 作用范围 | 是否需要许可 |
|---|---|---|---|---|
| 全局 | 全局正则脚本 | 酒馆设置 `extension_settings.regex` | 所有角色 | 不需要 |
| 预设 | 预设正则脚本 | 预设的 `extensions.regex_scripts` | 使用该预设时 | 用户允许过该预设（`preset_allowed_regex`） |
| 角色 | 局部正则脚本 | 卡片 `data.extensions.regex_scripts` | 当前角色 | 用户允许过该角色（`character_allowed_regex`，按头像文件名记录） |

- **执行顺序：全局 → 预设 → 角色**（`getRegexScripts` 按 `SCRIPT_TYPES` 的键顺序执行），每类内部按列表顺序执行。ST 1.15 / 1.19、TT 2.4 一致，许可记录方式也相同。
- 角色正则在用户打开聊天时弹窗请求许可（`index.js:checkCharEmbeddedRegexScripts`）。用户拒绝或者没看到弹窗时，角色正则**不会执行**，而且没有任何报错。卡片说明或开场白里应该提醒用户允许。
- 随卡分发的效果（界面、清理）放角色正则。用户自己通用的清理放全局正则。不要把某张卡专用的正则写进全局。
- 卡片的正则写得要具体（带专用标记、作用范围只选需要的），不要误伤其他内容和开场白。

## 界面正则

把 AI 输出的结构化纯文本替换成界面：AI 按约定格式输出（约定写在角色备注或世界书里），一条「仅格式显示 + AI输出」的正则把这段文本替换成交给渲染插件的 HTML 文档。上下文里只有纯文本，省 token，也不会让模型学着输出 HTML。

具体写法（输出约定、正则示例、HTML 内部规则、高度问题）详见 `card-ui/patterns` 的「正则路线」，渲染管线与替换串的特殊语法见 `card-ui/rendering`。可以再加一条仅格式提示词的正则，按深度删掉旧楼层的结构化块。

## 工作区里的文件

以 `docs/workspace-format.md` §3、§5 为准。

**角色正则**在角色项的 `regex/` 下：

```
characters/Alice/regex/
├─ 01-美化界面.json          除 replaceString 外的全部字段
└─ 01-美化界面.replace.txt   replaceString 原文
```

**全局正则**是一个单独的资料项 `regex/global/`（每个酒馆一份，第二个起为 `global-2`…）：

```
regex/global/
├─ cellar-item.json               不要改
├─ 001-<scriptName>.json
└─ 001-<scriptName>.replace.txt
```

**预设正则**在预设项的 `regex/` 下，规则相同（§6）。

规则：
- **文件名开头的编号决定顺序**，名称只是方便辨认。改编号就是调整顺序。
- 新增一条：同时新建一对 `.json` 和 `.replace.txt`，编号放在想要的位置。`.json` 里不写 `id`（或写空串），写回酒馆前会自动生成并写回文件。其余字段补齐（`trimStrings: []`，`placement` 数组，`markdownOnly`/`promptOnly`/`runOnEdit`/`disabled` 布尔值，`substituteRegex: 0`，`minDepth`/`maxDepth` 为 null）。
- 复制已有的一对来改时，**删掉副本 `.json` 里的 `id`**，否则两条同 id：酒馆按 id 认脚本（`regex/index.js` 的 `getScriptType`、编辑器、正则调试器），会把两条当成一条。
- 删除一条：删掉那一对文件。
- `.json` 是普通 JSON，`findRegex` 里的反斜杠要写两次（`"\\s"`）。`.replace.txt` 是原文，不需要转义。
- 工具列表里有 `regex_test` 时，改完用它检查「写入存档 / 显示 / 发给 AI」三栏的结果。
