---
id: workspace
title: 工作区里的文件
summary: 角色卡、世界书、全局正则在工作区里由哪些文件组成，哪些可以改、怎么改，哪些不能碰
when: 要读或改资料项里的文件之前；不确定某个字段在哪个文件里时
---
# 工作区里的文件

每个资料项是一个文件夹，路径总是两段：`<顶层文件夹>/<名称>`。顶层文件夹是默认的 `characters/`、`lorebooks/`、`regex/`、`presets/`，或用户建的项目文件夹（角色卡和它的世界书可以放在同一个项目里）。一项是什么类型以 `items_list` 给出的类型为准，不看文件夹名。完整规则见仓库的 `docs/workspace-format.md`，这里只写改文件需要知道的部分。

## 通用规则

- `cellar-item.json` 由 TavernCellar 维护，**不要改**。
- `.md` 文件的内容就是字段原文：不加标题，不需要结尾换行。
- 删除一个字段文件等于从卡里删除该字段；新建对应文件等于新增该字段。原卡没有的字段不会有文件。
- 文件夹里用户自己的文件（例如 `调研.md`、`notes/`）不进卡、不会被删，可以用来放草稿和笔记；但 `entries/` 下的 `.md` 和 `alternate_greetings/` 下的数字文件名属于卡内容，笔记不要放在这些位置。
- 换行写 `\n` 即可，TavernCellar 会按原卡的换行习惯写回。

## 角色卡

```
characters/Alice/
├─ cellar-item.json               不要改
├─ card.json                      其余字段（标签、扩展数据、未拆出的部分）
├─ description.md                 描述
├─ personality.md                 性格
├─ scenario.md                    场景
├─ first_mes.md                   第一条消息
├─ alternate_greetings/01.md …    其他开场（按文件名数字排序）
├─ mes_example.md                 对话示例
├─ creator_notes.md               创作者的注释
├─ depth_prompt.md                角色备注（深度提示词的正文）
├─ system_prompt.md               主提示词（覆盖）
├─ post_history_instructions.md   后续历史指令
├─ character_book/0000-<注释>.md  卡内嵌世界书的条目（写法同下面的世界书条目）
├─ regex/01-<名称>.json           一条角色正则（除替换串外的字段）
├─ regex/01-<名称>.replace.txt    它的替换串
├─ scripts/01-<名称>.json / .js   酒馆助手脚本
└─ xiaobaix/…                     小白X 的数据
```

- 其他开场：新增一条就新建下一个编号的文件（如 `03.md`）；顺序只看编号。
- 角色备注的深度、角色（system / user / assistant）在 `card.json` 的 `data.extensions.depth_prompt` 里，正文在 `depth_prompt.md`。
- 角色绑定的世界书（`data.extensions.world`）是一个独立的世界书项（`items_list` 里会标出绑定关系），不在角色文件夹里。
- 正则和脚本：文件名 `NN-名称`，**编号决定顺序**，名称只是方便辨认。改编号即调整顺序；`.json` 与 `.replace.txt`（或 `.js`）成对出现，删掉一对即删除该条，复制一对并改编号即新增。新增的正则 `.json` 不写 `id`，写回酒馆前会自动生成；复制别的正则时要删掉它的 `id`，否则两条同 `id`。

## 世界书

```
lorebooks/MyWorld/
├─ cellar-item.json        不要改
├─ book.json               除条目外的其他字段
└─ entries/
    ├─ 0000-城市设定.md
    └─ 世界背景/地理/0003-龙脊山脉.md     子文件夹 = 条目的分组
```

条目文件：

```markdown
---
uid: 0
key:
  - 王都
  - capital
comment: 城市设定
order: 250
---
王都位于大陆中央……
```

- `---` 之间是 YAML 头，之后的全部内容就是条目正文（`content`）。
- YAML 头**只写和条目模板不同的字段**；`uid`、`key`、`comment` 总会写出。删掉一个字段 = 改回模板默认值。字段含义见 `lorebook`。
- **新建条目**：在 `entries/` 下新建一个 `.md`，YAML 头可以不写 `uid`，保存后自动编号、缺的字段按模板补齐。文件名只是方便浏览，条目身份以 `uid` 为准。
- **删除条目**：删除文件。
- **分组**：把文件移进 `entries/` 下的子文件夹即分组，移回根下即取消；不要同时在 YAML 头里写分组。
- YAML 写法按 JSON 兼容的方式：字符串含 `:`、`#`、开头是 `[`、`{` 等符号时加引号；`yes` / `no` 不会被当成布尔值，布尔值写 `true` / `false`。

## 全局正则

```
regex/global/
├─ cellar-item.json                不要改
├─ 001-<名称>.json                 一条正则（除替换串外的字段）
└─ 001-<名称>.replace.txt          它的替换串
```

规则和角色正则相同：编号决定顺序，成对增删。全局正则对所有角色生效，改它之前先确认用户确实想影响所有卡；只给某张卡用的放进那张卡的 `regex/`。字段含义见 `regex`。

## 预设

`presets/<类型>-<名称>/` 下的结构较复杂（提示词拆成单独文件、顺序另存），目前不建议直接改；需要时请用户在 Cellar Studio 的预设编辑里操作。
