---
id: lorebook
title: 世界书怎么写
summary: 条目字段与默认值、关键词与选择逻辑、常驻与触发、插入位置与顺序、递归、概率、粘滞冷却延迟、分组、预算、正文写法、绑定与内嵌世界书、工作区文件
when: 新建或修改世界书条目、条目不触发或触发太多、决定设定放卡里还是世界书时
---
## 字段

默认值以 `world-info.js:newWorldInfoEntryDefinition` 为准，中文名取自 `zh-cn.json`。条目字段、默认值、位置和逻辑枚举在 ST 1.15 / 1.19、TT 2.4 一致，没有新增字段；全局默认设置（扫描深度、预算、递归、全词）也相同。本文下面的匹配、排序、递归、分组、粘滞规则同样三者一致（`checkWorldInfo`、`WorldInfoBuffer`、`WorldInfoTimedEffects`、`filterByInclusionGroups`），差异单独注明。

| 字段 | 中文名 | 默认 | 作用 |
|---|---|---|---|
| `key` | 主要关键字 | `[]` | 扫描文本中出现任意一个就算命中 |
| `keysecondary` | 可选过滤器 | `[]` | 次关键词，配合 `selectiveLogic` 使用 |
| `selectiveLogic` | 逻辑 | 0 | 0 与任意 / 1 非所有 / 2 非任何 / 3 与所有（`world_info_logic`） |
| `comment` | 条目标题/备忘录 | `''` | 只给人看 |
| `content` | 内容 | `''` | 进提示词的正文 |
| `constant` | 🔵 永久 | false | 常驻，不需要关键词 |
| `vectorized` | 🔗 向量化 | false | 交给向量扩展处理 |
| `disable` | （启用的反面） | false | 禁用 |
| `position` | 位置 | 0 | 见「插入位置」 |
| `depth` / `role` | 深度 / 角色 | 4 / 0 | 只在 @D 时有用；role 0 系统、1 用户、2 AI（`extension_prompt_roles`） |
| `order` | 顺序 | 100 | 见「顺序」 |
| `probability` / `useProbability` | 触发概率% / 使用概率 | 100 / true | 见「概率」 |
| `excludeRecursion` / `preventRecursion` / `delayUntilRecursion` | 不可递归 / 防止进一步递归 / 延迟到递归 | false / false / 0 | 见「递归」 |
| `ignoreBudget` | 无视预算 | false | 见「预算」 |
| `group` / `groupOverride` / `groupWeight` / `useGroupScoring` | 包含组 / 确定优先级 / 组权重 / 组评分 | `''` / false / 100 / null | 见「分组」 |
| `sticky` / `cooldown` / `delay` | 黏性 / 冷却 / 延迟 | null | 见「粘滞冷却延迟」 |
| `scanDepth` / `caseSensitive` / `matchWholeWords` | 扫描深度 / 区分大小写 / 完整单词 | null | null = 用全局设置 |
| `match*`（6 项） | 额外匹配来源 | false | 除聊天记录外，还扫描用户设定描述、角色描述、性格、角色备注、情景、创作者的注释 |
| `outletName` | Outlet 名称 | `''` | 位置为 Outlet 时使用 |
| `triggers` | 生成触发器 | `[]` | 非空时只在这些生成类型下触发（normal、continue、swipe……） |
| `automationId` | 自动化 ID | `''` | 触发时运行快捷回复 |
| `addMemo` / `selective` | — | false / true | 界面状态，一般不用管 |

## 关键词

匹配逻辑在 `WorldInfoBuffer.matchKeys` 和 `checkWorldInfo`：

- **扫描什么**：最近 N 条消息（全局「扫描深度」，ST 默认 2；条目的 `scanDepth` 可以覆盖），再加上递归文本和勾选的额外来源。开着「包括名称」（默认开）时，每条消息的格式是 `名字: 内容`，所以角色名本身也会命中关键词。
- 关键词先做宏替换（可以写 `{{char}}`），再匹配。默认不区分大小写。
- **主关键词**只要命中一个就进入下一步。没有关键词、也不是常驻的条目永远不会触发。
- **次关键词**（非空时）：与任意 = 再命中任意一个；与所有 = 全部命中；非任何 = 一个都不能出现；非所有 = 至少有一个没出现。用来消歧，例如主关键词 `苹果`，次关键词 `手机、电脑`，选「与任意」。
- **正则关键词**：写成 `/pattern/flags` 就按 JS 正则匹配（`utils.js:parseRegexFromString`），这时忽略大小写和全词设置。模式里的 `/` 要写成 `\/`。被扫描的文本每条消息前都有一个不可见的 `\x01`，所以不要依赖 `^` 匹配消息开头。
- **完整单词**（全局默认开，见 `default/content/settings.json`）：单个词的关键词要求前后是非 `\w` 字符或文本边界。汉字本身就是非 `\w` 字符，所以对中文几乎没有约束：`王都` 照样能匹配「王都城」。反过来，关键词紧挨字母或数字时会**匹配不上**，例如 `王都` 匹配不到「王都2号」，`A` 匹配不到「A1」。含空格的关键词改为直接包含匹配。

选关键词：
- 用专有名词、全称和常见别称，不用单字或常用词（`火`、`他`、`门`）。
- 中文没有词边界。短词容易误触发时，换成更长的词，或者用正则加排除条件，例如 `/林(?!子|业)/`。
- 写 `/林(默|老师)/` 这样的正则，可以把同一人物的多种叫法合进一个关键词。

## 常驻与触发

- 🔵 **常驻**（`constant: true`）：每轮都进（仍受概率、预算、分组、粘滞冷却延迟影响）。用于世界观总纲这类每轮都需要知道的内容。常驻条目和角色描述一样每轮占 token，要少用。
- 🟢 **关键词**（默认）：命中关键词才进。地点、人物、物品、规则大多用这种。
- 正文第一行写 `@@activate` 会强制激活，写 `@@dont_activate` 会强制不激活（`KNOWN_DECORATORS`）。这一行不会进提示词。
- 角色与标签过滤（`characterFilter`）可以让条目只对某些角色生效，或者排除某些角色。

## 插入位置

`world_info_position`，构建逻辑在 `checkWorldInfo` 末尾：

| 值 | 界面 | 去处 |
|---|---|---|
| 0 | ↑Char 角色定义之前 | 预设里的「世界书（角色定义之前）」 |
| 1 | ↓Char 角色定义之后 | 「世界书（角色定义之后）」 |
| 2 / 3 | ↑AN / ↓AN 作者注释前 / 后 | 拼进作者注释。**只在本轮插入了作者注释时才生效**（`shouldWIAddPrompt`），否则丢弃 |
| 4 | @D 指定深度 | 按 `depth`、`role` 插进聊天记录：0 = 最后一条之后，数字越大越靠前 |
| 5 / 6 | ↑EM / ↓EM 示例消息前 / 后 | 当作对话示例处理（按 `<START>` 解析，上下文不够时会被挤掉） |
| 7 | ➡️ Outlet | 不会自动插入，只在提示词里写 `{{outlet::名称}}` 的地方出现 |

- 一般设定用 0 或 1。必须让模型「刚刚看到」的状态和约束用 @D，并设一个较小的深度。
- 条目正文进提示词之前会经过「世界书」位置的正则，只有勾了「仅格式提示词」的正则才会执行（`getRegexedString(…, WORLD_INFO, { isPrompt: true })`）。

## 顺序

- `order` **越大越靠后**：同一个位置里，条目按 `order` 从小到大排列（`sortFn` 按降序排序后逐个 `unshift`）。靠后的条目离聊天记录更近，模型通常更重视。
- `order` **越大越优先**进预算：激活后按条目排序依次占用预算，不够时后面的先被丢掉。排序先按书（见下一条），同一组书内再按 `order` 从大到小（`getSortedEntries`）。在默认的「角色世界书优先」策略下，角色书的条目全部排在全局书之前。
- 同一深度、同一角色的 @D 条目合成一条消息，内部同样按 `order` 从小到大排列。
- 几本书之间的顺序：聊天世界书 → 用户设定世界书 → 角色与全局世界书（全局设置「插入策略」，默认角色世界书优先，`world_info_character_strategy`）。
- 1.19 起，世界书编辑器的「应用当前排序」可以设起始值、步长和升序（`world-info.js` 中的 `wi_sort_start` / `wi_sort_step` / `wi_sort_ascending`），只是批量改写 `order` 的工具，规则不变。

## 递归

- 全局「递归扫描」开启时（ST 默认设置为开），本轮激活条目的正文会加入扫描文本，再扫一轮，直到没有新条目或达到「最大递归深度」。
- **正文里出现别的条目的关键词，就会把那个条目带进来。** 这可以用来做链式补充（城市 → 城主），也可能在不经意间带出一串条目。
- `preventRecursion` 防止进一步递归：本条目的正文不参与递归扫描。
- `excludeRecursion` 不可递归：本条目不会被递归扫描激活，只能被聊天记录直接触发。
- `delayUntilRecursion` 延迟到递归：第一轮不激活，只能在递归扫描中触发。可以填等级 1、2…，按等级先后放开。
- 预算用完后，递归停止。

## 概率

- `useProbability` 开启且 `probability` 小于 100 时，命中后掷一次骰，没掷中的条目本次扫描不再考虑（`verifyProbability`）。
- 处于粘滞状态的条目不再掷骰。
- 用于随机事件和偶发细节。核心设定保持 100。

## 粘滞冷却延迟

`WorldInfoTimedEffects`，按聊天里的消息条数计算，状态存在聊天元数据 `timedWorldInfo` 中：

- **黏性** `sticky: N`：激活后，接下来 N 条消息内保持激活，不需要再命中关键词。适合「提到一次就持续一段时间」的场景状态。
- **冷却** `cooldown: N`：激活后 N 条消息内不能再激活。和黏性一起用时，从黏性结束起算。
- **延迟** `delay: N`：聊天达到 N 条消息之前不能激活。适合后期剧情。
- 「试运行」（如统计 token）不会写入黏性和冷却状态。

## 分组

`filterByInclusionGroups`：

- `group` 是组名，逗号分隔可以写多个组。同一轮里同组有多条被激活时，只留一条。
- 选择顺序：组里有黏性条目时只留黏性条目 → 开启组评分（`useGroupScoring`，或全局设置）时，只留关键词命中数最高的 → 之前的扫描轮已经选出过本组条目时，其余全部丢弃 → 有 `groupOverride`（确定优先级）的条目时，取其中 `order` 最大的 → 否则按 `groupWeight` 加权随机。
- 用于互斥的变体，例如同一角色的几种心情、随机天气。
- 这里的 `group` 与工作区的文件夹分组无关，见「工作区里的文件」。

## 预算

- 预算 = 全局「上下文百分比」（默认 25%）× 最大上下文，再受「Token预算上限」限制（`checkWorldInfo` 开头）。
- 超出预算后，后续条目（排序靠后的）不再加入。勾了 `ignoreBudget` 的条目不受限制。
- 条目写短，要触发的条目才会都进得去。
- TT 2.4 中，`checkWorldInfo` 会批量预先计算 token 数（`getWorldInfoTokenPrefetchBatch`、`getTokenPrefixCountsAsync`），只是提速，判断条件与 ST 相同。

## 正文写法

- **第三人称陈述事实**：「王都位于大陆中央，人口约三十万。」不要写成对模型的指令，也不要写成对话。
- **一条一事**：一个地点、人物或规则写一条，关键词只对应这一件事。条目越大，误触发的代价越高。
- 开头点明主语（写出名称），因为模型看到的正文没有标题。
- 正文里出现其他条目的关键词会引起递归触发（见「递归」）。不希望这样时，换一种写法，或者给条目勾 `preventRecursion`。
- 正文可以写 `{{char}}`、`{{user}}`，激活时会替换。
- 不要和角色描述重复。每轮都需要的内容放卡里或做成常驻条目，按需的内容做成关键词条目。

## 绑定与内嵌世界书

- **角色绑定的世界书**：卡片 `data.extensions.world` 写着一本独立世界书的名字（界面上的「主要知识书」），另外还可以有附加书（`world_info.charLore`）。**运行时生效的是这一本**（`getCharacterLore`）。同一本书已经作为全局、聊天或用户设定世界书启用时会跳过，不重复加入。在工作区里，它是 `lorebooks/` 下（或项目文件夹里）的一个独立世界书项。
- **卡内嵌世界书** `data.character_book`：V2 卡规范的副本，用来随卡分发。ST 运行时不直接读它。导入卡时，ST 提示用户「导入卡内世界书」，把它转成独立世界书并绑定（`importEmbeddedWorldInfo`）。ST 保存角色时，会用绑定的书重新生成这个副本（`src/endpoints/characters.js:convertWorldInfoToCharacterBook`，1.15 / 1.19 相同）。TT 2.4 由 Rust 后端做同一件事：保存角色表单时带 `materialize_primary_lorebook: true`，后端 `tt-application/src/services/character_service.rs:materialize_primary_lorebook_value` 调用 `lorebook_codec.rs:world_info_to_character_book` 重新生成；导出卡时也会刷新。差别是：世界书文件里有 `originalData` 时，TT 保留它的书级字段，只替换 `name` 和 `entries`；ST 整个重新生成。读不到绑定的书时，TT 报一条用户可见错误，按卡里原有副本保存。
- 所以：写设定改**绑定的那本世界书**。内嵌副本在 ST 下次保存角色时会被覆盖。内嵌条目的字段也是另一套命名（`keys`、`secondary_keys`、`insertion_order`、`enabled`、`extensions.*`），不是上面的字段表。

## 工作区里的文件

以 `docs/workspace-format.md` §4 为准：

```
lorebooks/MyWorld/
├─ cellar-item.json      不要改
├─ book.json             书的其他字段
└─ entries/
    ├─ 0000-城市设定.md
    └─ 世界背景/地理/0003-龙脊山脉.md
```

条目文件：

```markdown
---
uid: 0
key:
  - 王都
  - '/帝都|京城/'
comment: 城市设定
order: 250
position: 1
---
王都位于大陆中央……
```

- YAML 头**只写与条目模板不同的字段**；`uid`、`key`、`comment` 总是写出。结束的 `---` 之后全部是 `content` 原文。
- 从 YAML 头删掉一个字段 = 恢复成模板值（不是从条目里删除）。
- YAML 用 JSON 模式解析：`yes`/`no` 是字符串。正则关键词建议用单引号括起来，反斜杠不需要转义。
- **新建条目**：新建一个 `.md` 文件，可以不写 `uid`，写回时会自动分配（最大值 + 1），其余字段按模板补齐。新条目追加在末尾。
- **删除条目**：删掉文件。文件名只是方便辨认，条目身份以 `uid` 为准。
- **子文件夹 = Cellar 分组**（存在 `extensions.cellar.group`，与 ST 的「包含组」`group` 无关）。移动文件就是换组。文件夹和 YAML 头里不要同时写分组。
- 卡内嵌世界书在角色项的 `character_book/NNNN-*.md`：YAML 头是除 `content` 外的**全部**字段（没有模板精简），编号决定顺序。
- 工具列表里有 `lorebook_edit`（结构化地增删改条目、自动编号并补齐字段）时优先用它，比手写 YAML 头可靠；没有时按上面的规则改文件。
