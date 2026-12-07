---
id: character
title: 人物资料怎么写
summary: 角色卡各字段的作用与进提示词的位置、对话示例格式、常用宏、篇幅取舍、开场白写法，以及对应的工作区文件
when: 新建或修改角色卡的描述、性格、情景、开场白、对话示例、角色备注或提示词覆盖时
---
## 字段一览

依据 ST 1.15 / 1.19、TT 2.4 源码，三者字段与进提示词的规则一致。字段名沿用 ST 中文界面（`public/locales/zh-cn.json`）。

| 卡片字段 | 中文名 | 作用 | 进提示词 |
|---|---|---|---|
| `description` | 角色描述 | 角色的主要设定：外貌、身份、关系、说话方式 | 每轮都进 |
| `personality` | 角色设定摘要 | 一段简短的性格概括 | 每轮都进 |
| `scenario` | 情景 | 故事当前的处境与前提 | 每轮都进 |
| `first_mes` | 第一条消息 | 新聊天的第 0 楼，以 AI 身份发出 | 作为聊天记录进，被挤出上下文后就不在了 |
| `alternate_greetings` | 其他开场 | 第 0 楼可以左右滑动切换的备选开场 | 只有选中的那条进 |
| `mes_example` | 对话示例 | 示范语气和格式，用 `<START>` 分段 | 上下文放得下时才进，见「对话示例」 |
| `creator_notes` | 创作者的注释 | 给用户看的说明 | **不进**（除非提示词里写了 `{{creatorNotes}}`，或世界书条目勾了从这里匹配） |
| `extensions.depth_prompt` | 角色备注 | 插在聊天记录中指定深度的一段文字 | 每轮都进，见「角色备注」 |
| `system_prompt` | 主要提示词 | 覆盖预设里的主要提示词 | 用户开着「角色卡提示词优先」时进 |
| `post_history_instructions` | 后续历史指令 | 覆盖预设里的后续历史指令 | 同上（「首选角色卡说明」） |

- 读取字段：`script.js:getCharacterCardFieldsLazy`（TT 2.4 拆成 `getCharacterCardFieldsSource` + `createCharacterCardFields`，取值相同）。所有字段在每次生成时都要做一遍宏替换（`baseChatReplace`），所以字段里可以写 `{{char}}`、`{{user}}`。
- 聊天元数据可以覆盖情景、对话示例和主要提示词（`chat_metadata.scenario` / `mes_example` / `system_prompt`）。用户在某个聊天里改过的话，改卡不会影响那个聊天。

## 进提示词的位置

聊天补全（OpenAI 类接口）默认的提示词顺序（`PromptManager.js:promptManagerDefaultPromptOrders`）：

```
主要提示词 → 世界书（角色定义之前）→ 用户设定描述 → 角色描述 → 角色设定摘要 → 情景
→ NSFW 提示词 → 世界书（角色定义之后）→ 对话示例 → 聊天记录 → 后续历史指令
```

- TT 2.4 的默认顺序在对话示例后、后续历史指令后各多一个 Agent 模式专用槽（`agentTask`、`agentResults`，`PromptManager.js`），普通聊天不用。
- 用户可以在预设里调整顺序或关掉某一项。具体以用户的预设为准，不要假设一定是这个顺序。
- 角色设定摘要和情景还会套用预设里的格式模板 `personality_format` / `scenario_format`，默认就是 `{{personality}}` / `{{scenario}}`（`openai.js:default_personality_format`）。
- 角色备注和世界书的「@D」条目插在聊天记录内部（`openai.js:populationInjectionPrompts`）。
- 文本补全接口用上下文模板（story string）拼接这些字段（`script.js` 的 `storyStringParams`）。字段的含义不变。

写作建议：角色描述写稳定的事实，情景写当前处境。性格概括如果已经写进角色描述，角色设定摘要可以留空，不必重复。

## 对话示例

格式由 `script.js:parseMesExamples` 和 `openai.js:parseExampleIntoIndividual` 决定：

```
<START>
{{user}}: 你好。
{{char}}: *抬眼看你* ……有事？
<START>
{{user}}: 今天天气不错。
{{char}}: 是吗。我没注意。
```

- 每个 `<START>` 开始一段独立的示例对话。不以 `<START>` 开头时，ST 会自动补一个。
- 每行以 `{{user}}:` 或 `{{char}}:` 开头，ST 靠这个前缀区分说话人。前缀之后的多行内容都算同一条。宏会先替换成真实名字，再按名字匹配。
- 聊天补全里，每段示例前加一条 `[Example Chat]`（预设项 `new_example_chat_prompt`），示例消息以 system 角色发送，并带上 `example_user` / `example_assistant` 名字。
- 默认的「示例消息行为」是「逐渐推出」：先放聊天记录，剩余预算放不下一整段示例时就停（`openai.js:populateDialogueExamples` 的 `canAffordAll`）。聊天变长后，示例会先被挤掉。用户选「始终包含示例」（`pin_examples`）时，示例先于聊天记录放入。
- 示例只用来示范语气和格式，不要往里写设定，因为它可能不进上下文。

## 主要提示词与后续历史指令

- **主要提示词** `system_prompt`：替换预设里 `main` 一项的内容（`openai.js` 中的 `systemPromptOverride`）。
- **后续历史指令** `post_history_instructions`：替换预设里 `jailbreak`（后续历史指令）一项，位置在聊天记录之后（`jailbreakPromptOverride`）。
- 生效条件：用户开着「角色卡提示词优先」/「首选角色卡说明」（`power-user.js` 的 `prefer_character_prompt` / `prefer_character_jailbreak`，默认都开），预设里有这一项且启用，并且这一项没有设 `forbid_overrides`。条件不满足时，卡里写的内容直接被忽略，ST 不会提示。
- 覆盖后的文本里，`{{original}}` 会替换成预设原来的内容（`PromptManager.js:preparePrompt`）。一个字段里 `{{original}}` 只替换一次，重复写的会变成空串（新旧宏引擎都是如此：`macros/engine/MacroEnvBuilder.js` 的 `originalSubstituted`、旧引擎 `script.js:substituteParamsLegacy`）。
- 写法：要保留用户预设里的规则，就写 `{{original}}` 再追加角色专属要求。不写 `{{original}}` 就会整段替换掉用户预设，大多数用户不希望这样，只在确实需要时这么做。
- 文本补全接口下，这两个字段分别对应系统提示词模板的 `content` 与 `post_history`（`script.js`，`power_user.sysprompt`）。

## 角色备注

- 存在 `data.extensions.depth_prompt`：`prompt`（正文）、`depth`（默认 4）、`role`（**字符串** `system` / `user` / `assistant`，默认 `system`）。默认值见 `script.js:depth_prompt_depth_default`、`depth_prompt_role_default`。注意世界书条目的 `role` 是数字 0/1/2，两者不同。
- 每轮插在聊天记录中：深度 0 = 最后一条消息之后，深度 4 = 倒数第 4 条消息之前（`script.js` 中的 `setExtensionPrompt(inject_ids.DEPTH_PROMPT, …)`）。
- 离最新消息越近，模型越重视。适合放必须每轮遵守的短约束，例如输出格式（界面正则要求的结构化文本）、文风、禁止事项。只写几行，不要放大段设定。
- 世界书条目勾选「额外匹配来源 → 角色备注」后，会扫描这里的文字来触发。

## 宏

宏引擎有新旧两套，由用户设置「实验性宏引擎」（`power_user.experimental_macro_engine`）切换：

- ST 1.15 默认旧引擎（`power-user.js`、`default/content/settings.json` 均为 false）。
- 1.19 起默认新引擎（两处均为 true；`script.js:substituteParamsLegacy` 开关打开时转调新引擎）。
- TT 2.4：`power-user.js` 默认 false，但新安装读的 `default/content/settings.json` 为 true（分派：`macros/macro-system.js:evaluateMacroEnv`）。
- 老用户升级保留原值，写卡以两套通用写法为主。

两套共有的常用宏（新引擎定义在 `scripts/macros/definitions/*.js`，旧引擎在 `macros.js:evaluateMacros`、`variables.js`）：

| 宏 | 结果 |
|---|---|
| `{{char}}` / `{{user}}` | 角色名 / 用户名，不要写死名字 |
| `{{original}}` | 只在主要提示词、后续历史指令里有效：预设原文 |
| `{{random::甲::乙::丙}}`，或用逗号分隔 | 每次替换都重新随机 |
| `{{pick::甲::乙}}` | 随机选一个，同一聊天、同一位置不变 |
| `{{roll:1d20}}`、`{{roll 6}}` | 掷骰，只写数字等于 `1dN` |
| `{{setvar::名::值}}` / `{{getvar::名}}` | 设置 / 读取当前聊天的变量（`chat_metadata.variables`），`setvar` 自身替换成空串 |
| `{{addvar::名::值}}`、`{{incvar::名}}`、`{{decvar::名}}` | 加值 / 加一 / 减一；`*globalvar` 是跨聊天的全局版本 |
| `{{// 注释}}` | 删除 |
| `{{trim}}`、`{{newline}}` | 删掉前后换行 / 插入换行 |
| `{{lastMessage}}`、`{{lastUserMessage}}`、`{{lastCharMessage}}` | 最近的消息 |
| `{{time}}`、`{{date}}`、`{{weekday}}`、`{{idle_duration}}` | 时间 |
| `{{outlet::名称}}` | 世界书 Outlet 位置的条目 |

只有新引擎支持（1.19 起、TT 2.4 开新引擎时；旧引擎下原样留在文本里）：`{{if 条件}}…{{else}}…{{/if}}` 条件块；变量简写 `{{.名}}`（本地）/`{{$名}}`（全局），以及 `{{.名++}}`、`{{.名+=3}}`、`{{.名==值}}` 等运算（`macros/engine/MacroLexer.js`）。依赖这些写法的卡要提醒用户开新引擎。

坑：
- 角色字段用 `baseChatReplace` 替换，其中 `replaceCharacterCard: false`，所以角色描述里写 `{{personality}}`、`{{scenario}}` 这类引用别的卡字段的宏不会展开（新旧一致，`MacroEnvBuilder.js`）。
- `{{random}}` 每次生成都会变，放在常驻字段里会让设定每轮不同；要固定就用 `{{pick}}`。
- 宏的名字不区分大小写。
- 群聊里 `{{notChar}}` 等名单宏：旧引擎含用户和静音成员，新引擎排除（`MacroEnvBuilder.js`）。

## 篇幅与 token

- **每轮都在**：角色描述、角色设定摘要、情景、角色备注、主要提示词和后续历史指令的覆盖、世界书中的常驻（🔵）条目。这些字段每多 1 token，每一轮都要多花 1 token。
- **能放下才放**：对话示例、第一条消息（它属于聊天记录，聊天变长后会被挤出）。
- 角色描述一般控制在一两千 token 内，只写核心身份、外貌、性格、关系、说话方式。
- 下面这些内容拆到世界书，靠关键词按需触发：地点、组织、配角、物品、历史事件、只在特定场景用到的规则。见 `lorebook`。
- 拆分方法：问「这段信息是否每一轮都必须知道」。是 → 留在卡里或做成常驻条目；只在提到某物时才需要 → 做成关键词条目。
- 不要在多个字段里重复同一件事。重复只会浪费 token，前后不一致时还会让模型混乱。

## 开场白

- 第一条消息和其他开场在新建聊天时写入存档（`script.js` 中 `getRegexedString(firstMes, regex_placement.AI_OUTPUT)`）。所以「AI 输出」的正则会作用于开场白：两项都不勾的正则会直接改写存进存档的开场白，「仅格式显示」的正则改它的显示。
- 每次生成前，第 0 楼会重新做一遍宏替换（`chat[0].mes = substituteParams(chat[0].mes)`），`{{user}}` 会跟着用户当前的名字变。
- 开场白也是聊天记录，会一直进上下文，直到被挤出。所以：
  - 开场白里**不要常驻大段 HTML/CSS**。它占 token，还会让模型模仿着输出 HTML。每楼都有的界面应该走「AI 输出结构化纯文本 → 仅格式显示正则替换成界面」这条路，详见 `card-ui/patterns`（「选路线」「正则路线」两节）。
  - 开场白本身要做排版或使用说明页时，用原生路线写紧凑 HTML，详见 `card-ui/patterns` 的「开场白」一节。必要时再加一条「仅格式提示词」正则，把第 0 楼的说明页从提示词里去掉（深度限制见 `regex`）。
- 开场白的文风、人称和长度会被模型当作样板。想要什么样的回复，开场白就照那个样子写。
- 其他开场写成彼此独立的开局（不同场景或时间点），每条都能单独成立。
- 改了卡的开场白，已有聊天里的第 0 楼不会变，需要新开聊天才能看到。

## 工作区里的文件

以 `docs/workspace-format.md` §3 为准。一张卡在 `characters/<名称>/`（或某个项目文件夹）下：

| 文件 | 字段 |
|---|---|
| `description.md` | 角色描述 |
| `personality.md` | 角色设定摘要 |
| `scenario.md` | 情景 |
| `first_mes.md` | 第一条消息 |
| `alternate_greetings/01.md`、`02.md` … | 其他开场，按文件名中的数字排序 |
| `mes_example.md` | 对话示例 |
| `creator_notes.md` | 创作者的注释 |
| `depth_prompt.md` | 角色备注的正文（`extensions.depth_prompt.prompt`） |
| `system_prompt.md` | 主要提示词 |
| `post_history_instructions.md` | 后续历史指令 |
| `card.json` | 没有拆出来的其余字段：名称、标签、角色备注的 `depth`/`role`、`extensions.world`（绑定的世界书）等 |
| `regex/NN-名称.json` + `.replace.txt` | 角色正则，见 `regex` |
| `character_book/NNNN-*.md` | 卡内嵌世界书，见 `lorebook` |

规则：
- 改这些文件就是改卡。`.md` 的内容就是字段原文，不要加标题，也不要在末尾加换行。
- 删除一个 `.md` = 从卡里删掉这个字段；新建一个对应文件 = 新增这个字段。其他开场可以新建 `03.md`，也可以删掉某个编号的文件。
- 角色备注的深度和角色在 `card.json` 的 `data.extensions.depth_prompt` 里改。
- **不要改 `cellar-item.json`**，那是编解码元数据。V1 顶层的镜像字段（`description`、`creatorcomment` 等）由伴侣程序自动保持一致，不用手改。
- 文件夹里可以放自己的笔记（如 `调研.md`），它们不会进卡。不要把笔记放在 `alternate_greetings/` 或 `character_book/` 里，那里的文件属于卡内容。
- 有些部分可能没有拆出来（`layout.exclude`），这时它们留在 `card.json` 里。
