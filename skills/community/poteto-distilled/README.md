# poteto-distilled · 土豆姐（Lauren Tan / @poteto）蒸馏技能 + 自进化 Orca Bot

> 把 X 上爆火的「土豆姐」**Lauren Tan (`@poteto`)** 蒸馏成一个开箱即用、还能**每天自动增量进化**的 AI Skill。  
> 用它帮你**写更狠的提示词**、**写地道不装腔的土豆姐风格 X 文案**、**用确定性工程方法管 AI Agent**。

[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](./LICENSE)

---

## 这是什么（What it is）

**Lauren Tan (`@poteto`)** 是 SpaceX SI Grok `@Bot` 核心工程师、开源插件 [`cursor/plugins/pstack`](https://github.com/cursor/plugins/tree/main/pstack) 作者、React Compiler 核心团队成员（前 Meta / Netflix / Cursor）。中文 AI 圈常称她为「土豆姐」。

本仓库基于以下一手与社区信源系统提炼，并直接采集分析了她 **260 条 X 原帖与回复（250 条非空样本量化指纹，含 2026-12-06 至 12-16 最新动态）**：

- 官方开源仓库：`cursor/plugins/pstack` v0.15.51（60 技能 + 24 工程原则 + 22 剧本）、`poteto/brainmaxxing`、`poteto/how`、`poteto/verification-skill-example`、`poteto/noodle`
- 社区一手整理站：[`poteto.fyi`](https://poteto.fyi)（39 条 X 提示词帖、8 篇 X 长文、10 场访谈与演讲纪要）与 [`awesome-100x-prompts`](https://github.com/songth1ef/awesome-100x-prompts)（112 条提示词索引）
- 直接采集的 `x.com/poteto` 一手推文与长帖全文（补全了「速涂最大熵 Prompt」「Super Overlord 暴走提示词 + 28 个游戏/交互专业词」「知识诅咒会憋死模型」「7 层确定性工程清单」等最新内容）

> **免责声明 / Attribution**：本项目为非官方社区蒸馏整理产物，与 Lauren Tan 本人、SpaceX SI、xAI、Cursor 均无隶属关系。所有核心思想、原版提示词与 `pstack` 原则归原作者 Lauren Tan (`@poteto`) 所有；技能遵循「学方法与表达节奏，不冒充本人身份、不编造未实测经历」的底线。

---

## 核心能力（4 大模式）

主文件 [`skills/poteto-distilled/SKILL.md`](./skills/poteto-distilled/SKILL.md) 仅 113 行，严格按需加载 5 份模块化参考文档，避免挤占上下文窗口：

| 模式 | 解决什么问题 | 核心参考文档 |
|---|---|---|
| **模式 A：提示词设计与诊断** | 需求模糊、AI 理解歪、改得太保守、设计千篇一律、假完成/假提速、规则越写越厚、睡前跑通宵任务 | [`prompt-patterns.md`](./skills/poteto-distilled/references/prompt-patterns.md)<br>（12 大中英模板 + 24 原则点名词典 + 40 专业词 + 14 踩坑） |
| **模式 B：X 风格写作与去 AI 味** | 写土豆姐风格中/英文 X 推文、工具分享、反共识短评、Demo 晒货、互动回复，彻底洗掉 AI 腔 | [`x-voice-playbook.md`](./skills/poteto-distilled/references/x-voice-playbook.md) + [`unslop-and-writing-rules.md`](./skills/poteto-distilled/references/unslop-and-writing-rules.md)<br>（N=250 量化语言指纹 + 6 推文原型 + 中英去翻译腔对照 + 33 条去味规则） |
| **模式 C：Harness 与 Agent 管理** | 设计验证闭环 CLI + Feature Map、精简 `AGENTS.md`、按 TRM 调速管多 Bot、跑去观察者效应 Skill 盲测 | [`harness-and-management.md`](./skills/poteto-distilled/references/harness-and-management.md)<br>（7 层反金字塔 + 五级信任阶梯 + 格鲁夫管理课） |
| **模式 D：每日增量自进化** | 每天定时从非 X 公开渠道（`pstack` 与 `poteto/*` 上游仓库、`poteto.fyi` 索引、`awesome-100x-prompts` 等）增量巡检，高信号合并/覆盖，防膨胀迭代 | [`evolution-protocol.md`](./skills/poteto-distilled/references/evolution-protocol.md)<br>（游标去重 + 合并覆盖规则 + 160 行体积红线） |

---

## 快速安装（Install）

### 方式 1：用通用 Skills CLI 一行安装（推荐，支持 Antigravity / Claude Code / Codex / Cursor / Hermes 等）

```bash
npx skills add DeaglePC/poteto-distilled
```

或全局安装到所有已检测 Agent：

```bash
npx skills add DeaglePC/poteto-distilled -g --all
```

### 方式 2：手动复制到你的技能目录

将 [`skills/poteto-distilled/`](./skills/poteto-distilled/) 整个目录复制到你的 Agent 技能文件夹：

- **Orca Bot**：`~/.orca/bots/<bot-name>/skills/poteto-distilled/`
- **Claude Code**：`~/.claude/skills/poteto-distilled/` 或 `.claude/skills/poteto-distilled/`
- **Codex / 通用 Agent**：`~/.agents/skills/poteto-distilled/` 或 `.agents/skills/poteto-distilled/`

---

## 一键复制提示词：安装 Skill + 创建「每天自动进化」的土豆姐 Orca Bot

把下面整段直接复制发给你的 **Orca Bot / AI Agent**，它会自动完成技能安装、下载头像、发起新建 `poteto` Bot 卡片，并配置每日定时增量抓取与 Skill 自动进化：

```text
请帮我安装开源技能 poteto-distilled，并专门为我创建一个会自动进化的「土豆姐（poteto）」Orca Bot。按下面步骤执行并逐项验证：

1. 安装技能：从 https://github.com/DeaglePC/poteto-distilled 拉取 skills/poteto-distilled/（含 SKILL.md 和全部 references/*.md），安装到我当前 Agent 的个人技能目录（以及新建 poteto Bot 的 skills/poteto-distilled/ 目录）。
2. 下载头像：从 `https://github.com/poteto.png` 下载一份高清本地图片保存为 `poteto-avatar.png`，并把路径告诉我（禁止直接请求 X；如果 Orca 需要我在界面上点一下上传头像，请直接把本地图片路径给我）。
3. 创建土豆姐 Orca Bot：
   - 若环境是 Orca，请调用 `orca bot create --offer --name 'poteto' --purpose '土豆姐（@poteto）方法论分身：帮我写高杠杆提示词、按土豆姐真实 X 语感写中英文文案去 AI 味，并每日增量抓取最新动态自动进化 Skill。'`（并参考仓库里的 bot/SOUL.md 补全职责边界）。
   - 等我点击 Create bot 确认后，把仓库里的 bot/SOUL.md 写入该 Bot，并将 poteto-distilled 技能装配到该 Bot 的 skills/ 目录。
4. 开启每日增量进化定时任务：
   - 先运行 `orca automations trigger-options --bot poteto`，再创建一条每天早上 09:00（本地时间）运行的定时任务：`orca automations create --bot poteto --name '土豆姐 Skill 每日增量进化' --trigger '0 9 * * *' --runs-in new`，提示词直接使用仓库里的 bot/daily-evolution-prompt.md。
   - 初始化 `memory/poteto-evolution-state.json` 游标，确保以后只抓增量、严格按 evolution-protocol.md 防膨胀更新，不把 SKILL.md 越写越肿。
5. 验证交付：回报技能安装路径、头像文件路径、Bot 状态、定时任务 ID，并帮我用 poteto-distilled 试跑一个小例子确认生效。
```

---

## 日常怎么用（Usage Examples）

- **意图对齐 & 升级提示词**
  - `用土豆姐的方式帮我 sharpen 一下这条需求：优化我的数据导出脚本，先别动手写代码`
  - `用土豆姐的 reframe：我想做“按钮点下去立刻反馈，失败再回滚”而且界面别太乱，行业里叫什么？用专业词帮我重写需求`
  - `按土豆姐的 100 倍提示词帮我写一条带基准验证和禁改测试护栏的性能优化 prompt`
  - `用土豆姐最新的速涂最大熵方法，帮我给这个产品首页出 5 个完全反套路的原型 prompt`
- **写土豆姐风格 X 文案 & 去 AI 味**
  - `用土豆姐风格写一条中文 X：聊一下为什么 AGENTS.md 写太长反而让 AI 变笨`
  - `用 poteto 的英文 X 语感把这段产品更新改写一下，彻底 unslop`
- **AI 工程与 Skill 架构**
  - `按土豆姐的 7 层确定性反金字塔，审一下我这个仓库里哪些 AGENTS.md 规则该删、哪些该转 lint`

---

## 仓库结构（Repo Layout）

```text
poteto-distilled/
├── README.md
├── LICENSE
├── CHANGELOG.md
├── skills/
│   └── poteto-distilled/
│       ├── SKILL.md                           # 精简主入口（<=160 行，4 模式路由）
│       └── references/
│           ├── prompt-patterns.md             # 12 大提示词模板 + 24 原则 + 40 术语 + 14 坑
│           ├── x-voice-playbook.md            # N=250 X 语感量化指纹 + 6 原型 + 中英迁移
│           ├── unslop-and-writing-rules.md    # unslop 去 AI 味 + technical-writing + /bro
│           ├── harness-and-management.md      # 7 层反金字塔 + 信任阶梯 + 格鲁夫管理 + 盲测
│           └── evolution-protocol.md          # 每日增量抓取与防膨胀自进化协议
└── bot/
    ├── SOUL.md                                # 土豆姐 Orca Bot 灵魂设定模板
    ├── daily-evolution-prompt.md              # 每日定时进化任务的完整执行 Prompt
    └── setup-prompt.md                        # 一键复制安装 + 建 Bot 提示词独立文件
```

---

## English Summary

**`poteto-distilled`** distills Lauren Tan's (`@poteto`) AI prompting methodology, `pstack` engineering discipline, and authentic X writing voice (quantified from 250 real `@poteto` X posts) into a lean, modular agent skill plus a self-evolving Orca Bot blueprint.

- **Install:** `npx skills add DeaglePC/poteto-distilled`
- **Modes:** (A) Prompt architect & clinic (`in-your-own-words`, `reframe`, `sharpen`, delusional 100x prompts with verification guardrails, speedpainting max-entropy prototyping, overnight contracts, 24 steering principles); (B) `@poteto` X voice writing & `unslop` editing (English & Chinese); (C) 7-layer deterministic harness & agent management; (D) Daily incremental self-evolution protocol with anti-bloat caps.
- **License:** MIT. Unofficial community distillation; credit for original methodologies belongs to Lauren Tan (`@poteto`).
