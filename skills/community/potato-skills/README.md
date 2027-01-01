# Potato Skills

我在小红书上刷到别人推荐的 Skill，装了不少，写代码时也挨个试过。说明全是英文，读起来挺费劲。有时候好几个看着都能用，我还是拿不准该选哪个。

所以我做了 `/potato-router`。**用中文说说你做到哪一步、还拿不准什么。** 它可以结合项目里的代码和约定，推荐一个技能，解释理由，再给你一句能直接发给 AI 的话。

[安装](#安装) · [写作与审稿](#写作与审稿) · [按问题找技能](#按问题找技能) · [精选清单](#精选清单) · [读专家工作流](#读专家工作流)

## 使用示例

**课程复制的测试过了，该让 AI 审代码，还是验收功能？**

在 Matt Pocock 的 [Course Video Manager](skills/potato-router/references/matt-course-video-manager.md#gap) 里，有一门课的视频还在草稿里，主线是空的。测试助手默认选了草稿，真实的复制任务却去读主线。测试读得到视频，用户从主线点复制却遇到了报错。

假设你刚修完这个问题，可以这样问。

```text
/potato-router 课程复制的测试过了。我想确认用户从主线点复制后，
打开副本还能看到草稿里的视频。该用哪个技能？先别改代码。
```

> 推荐 `/potato-verify`。你要验收的是副本里的视频。只看测试结果，可能漏掉用户实际走的那条路径。

如果你决定验收，再把 Router 给出的开场话发给助手。

```text
/potato-verify 在隔离环境里，选一门主线为空、开放的 draft 分支里有一个视频的课程。
从主线页面发起复制，等任务完成后打开副本，确认只有一个视频，名称和原视频一致。
附上证据，没法验证的地方请标明。先别改代码。
```

**改简历时，怎么判断一句话有没有夸大自己的贡献？**

已经知道要审稿，可以跳过 Router，直接用[写作审稿](#写作与审稿)。

```text
/potato-writing-review 简历写着“我主导改造，效率提升 40%”。
我只整理了工单，40% 是团队估算。帮我看哪里写过头了，先别改。
```

审稿时可以分别核对两件事。整理工单能否支持“主导改造”？团队估算的 40% 有没有被写成个人实绩？

## 安装

### 在 Claude Code 里用

全局版和项目版选一种就够了。如果只想用中文写作或先试试 Router，可以直接[下载中文包](#只装中文技能)。

想在多个项目里用，选**全局版**。需要 Bash、Git 和 Node.js 22.20+（含 npx），无需登录 npm。在任意目录运行一次。

```bash
curl -fsSL https://raw.githubusercontent.com/Chee-0806/potato-skills/main/install.sh | bash
```

[脚本](install.sh)从四个原仓库安装[精选清单](#精选清单)里的技能。同源技能的链接完整时会跳过，Magpie 链接和其他冲突项会保留。安装后看终端里的「待选择」，有同名技能时先[核对来源](installer/README.md#核对来源)，再决定是否替换。

只在当前项目用，或需要 pstack 的配套文档和两个 Agent，选**项目版**。需要 Node.js 18+ 和 npm。在项目根目录运行。

```bash
npx potato-skills
```

项目版使用 npm 包 v1.11.0，固定专家版本，写入项目的 `.claude/`。全局版安装时取各家上游的当前版本，其中 `/how` 等 7 个 pstack 入口会引用安装目录外的适配说明。[两种安装方式的差别](installer/README.md)

### 装好后试一句

在项目里新开 Claude Code 会话，输入下面两行。

```text
/potato-router 规格已经评审通过，想把它拆成能独立验收的任务。
只从已装的技能里选一个，先别建票。
```

如果已装好 Matt 的 `/to-tickets`，预期会推荐它，并提醒你先确认任务放在哪里。没找到命令时，按安装方式检查[全局来源](installer/README.md#核对来源)或[项目文件](installer/README.md#项目版如何确认装对了)。

### 只装中文技能

[下载 v1.12.1 中文技能包](https://github.com/Chee-0806/potato-skills/releases/download/v1.12.1/potato-skills-only-1.12.1.zip)，解压后把所需文件夹并排放进助手的技能目录，保留子目录。只想选技能就装 `potato-router/`，验收开发成果可加 `potato-verify/`。完整写作流程需要 `potato-writing/` 和五个 `potato-writing-*/` 目录。

[Claude Code 插件、skills CLI、Magpie 和手动安装](installer/README.md#只装中文技能) · [全局更新与单项替换](installer/README.md#全局安装与更新) · [项目版升级](installer/README.md#已经装过怎么办)

## 精选清单

面向 Claude Code 的两种精选安装都选了 **48 个用户入口**，包括 [22 个中文技能](#按问题找技能)和下表的 26 个专家入口。另有 3 个供流程调用的依赖。只装中文包时，表里的专家命令需要另外安装。

| 你现在要做什么 | 专家 | 选入的命令 |
| --- | --- | --- |
| 已有方案，想把关键问题问透 | Matt Pocock | `/grill-me`、`/grill-with-docs` |
| 把决定写成规格，或按已有规格拆票 | Matt Pocock | `/to-spec`、`/to-tickets` |
| 实现一张票或一整份规格 | Matt Pocock | `/implement`、`/implement-spec` |
| 写测试、审查改动、交接进度 | Matt Pocock | `/tdd`、`/code-review`、`/handoff` |
| 排查并修复故障，或找重构切入点 | Matt Pocock | `/diagnosing-bugs`、`/improve-codebase-architecture` |
| 讨论模块接口，统一领域术语 | Matt Pocock | `/codebase-design`、`/domain-modeling` |
| 了解 Matt 的流程，配置项目 | Matt Pocock | `/ask-matt`、`/setup-matt-pocock-skills` |
| 看代码怎么跑、当年为什么这样设计、改动影响哪里 | Lauren Tan · pstack | `/how`、`/why`、`/blast-radius` |
| 比较多路方案，做对抗审查 | Lauren Tan · pstack | `/arena`、`/swarm`、`/interrogate` |
| 选择调查或交付流程 | Lauren Tan · pstack | `/poteto-mode` |
| 了解 pstack，配置模型 | Lauren Tan · pstack | `/poteto-help`、`/setup-pstack` |
| 留下已验证的经验，或把旧经验带进新计划 | Compound Engineering | `/ce-compound`、`/ce-plan` |

**已有同名技能时用的是哪一份？** 精选清单只选 Matt 的 `/tdd`。如果之前已装了 pstack 的同名技能，全局脚本会保留它。实际调用哪一份，要看助手加载的路径。

首次使用 Matt 工程流程前，确认任务系统和文档位置。首次使用 pstack 前，确认模型和费用。安装时不会自动运行两个配置命令。[筛选依据与安装前提](installer/README.md#怎么选出这些入口)

## 按问题找技能

点开技能名可以看具体做法、可复制的提示词和来源。

### 需求还没说清楚

| 我遇到的问题 | 用哪个技能 | 来源 | 使用方式 |
| --- | --- | --- | --- |
| 不知道该从哪个技能开始 | [`/potato-router`](skills/potato-router/SKILL.md) | 项目原创 | 按需协作 |
| 只有个模糊的想法，希望助手一次问我一个问题 | [`/potato-interview`](skills/potato-interview/SKILL.md) | 方法提炼 | 按需协作 |
| 知道想要的效果，叫不出专业名称 | [`/potato-reframe`](skills/potato-reframe/SKILL.md) | 原版翻译 | 明确调用 |
| 已经写了要求，得到的总是泛泛而谈的回答 | [`/potato-sharpen`](skills/potato-sharpen/SKILL.md) | 原版翻译 | 明确调用 |
| 任务步骤多，想先听助手复述它打算怎么做 | [`/potato-restate`](skills/potato-restate/SKILL.md) | 方法提炼 | 按需协作 |

### 写作与审稿

有一段经历，想写成文章，可以这样开头。

```text
/potato-writing 我想写一篇项目复盘。有人开始用我的工具了，我高兴又有点怕。
先采访我，等我确认主线再写。写完帮我检查有没有替我加感悟。
```

只想聊素材时，可以直接用 `/potato-writing-interview`。要等你确认后再成稿、审读，用 `/potato-writing`。

已有初稿，想先审再改，也可以用总入口。它会先指出一处影响改法的疑点，问过你再动笔。已有明确修改意见时，可以直接指定要改的段落。

| 我遇到的问题 | 用哪个技能 | 来源 | 使用方式 |
| --- | --- | --- | --- |
| 想一起写完并审稿，或先审再问再改 | [`/potato-writing`](skills/potato-writing/SKILL.md) | 项目原创 | 按需协作 |
| 只想聊聊经历、读者和口吻 | [`/potato-writing-interview`](skills/potato-writing-interview/SKILL.md) | 项目原创 | 按需协作 |
| 有口述和笔记，想选材料、排结构 | [`/potato-writing-outline`](skills/potato-writing-outline/SKILL.md) | 项目原创 | 按需协作 |
| 材料已确认，直接写一份新稿 | [`/potato-writing-write`](skills/potato-writing-write/SKILL.md) | 项目原创 | 按需协作 |
| 找出稿子里替我下的结论，只审不改 | [`/potato-writing-review`](skills/potato-writing-review/SKILL.md) | 项目原创 | 按需协作 |
| 按确认的分工改简历，或把内部记录改成客户手册 | [`/potato-writing-rewrite`](skills/potato-writing-rewrite/SKILL.md) | 项目原创 | 按需协作 |

举个[审稿练习](bench/VALIDATION.md#复测五个环节如何接续)。你给开源项目报了一个错别字，维护者回了句谢谢。你只想写到这里，稿子末尾却多了一句“我终于懂得了开源的意义。”这句话是谁的感悟？

### 项目需要做决定

| 我遇到的问题 | 用哪个技能 | 来源 | 使用方式 |
| --- | --- | --- | --- |
| 做了很多功能，怎么判断项目有没有进展？ | [`/potato-project-goals`](skills/potato-project-goals/SKILL.md) | 方法提炼 | 按需协作 |
| 速度和准确性总有冲突，以后优先保哪个？ | [`/potato-design-principles`](skills/potato-design-principles/SKILL.md) | 方法提炼 | 按需协作 |
| 这个新需求值得做吗？用什么证据判断？ | [`/potato-empirical-research`](skills/potato-empirical-research/SKILL.md) | 方法提炼 | 按需协作 |
| 如果目标提高一个数量级，做法会怎么变？ | [`/potato-delusional`](skills/potato-delusional/SKILL.md) | 社区扩展 | 明确调用 |

### 已经动手，想检查结果

| 我遇到的问题 | 用哪个技能 | 来源 | 使用方式 |
| --- | --- | --- | --- |
| 同一类故障反复出现，每次都在加例外 | [`/potato-no-patch`](skills/potato-no-patch/SKILL.md) | 方法提炼 | 工程原则 |
| 方案越做越复杂，想知道哪些可以删掉 | [`/potato-simplify`](skills/potato-simplify/SKILL.md) | 方法提炼 | 工程原则 |
| 助手说做完了，我想逐项核对实际结果 | [`/potato-verify`](skills/potato-verify/SKILL.md) | 方法提炼 | 工程原则 |

### 想把重复工作交给 AI

| 我遇到的问题 | 用哪个技能 | 来源 | 使用方式 |
| --- | --- | --- | --- |
| 还没跑通过，想先用手头的工具试一次 | [`/potato-plain-first`](skills/potato-plain-first/SKILL.md) | 方法提炼 | 按需协作 |
| 准备交给 AI，但很多判断标准只在我脑子里 | [`/potato-blindspots`](skills/potato-blindspots/SKILL.md) | 方法提炼 | 按需协作 |
| 规则文档越写越长，助手还在犯同样的错 | [`/potato-no-prose`](skills/potato-no-prose/SKILL.md) | 方法提炼 | 明确调用 |
| 这次配合得很好，想把做法存成技能 | [`/potato-save-skill`](skills/potato-save-skill/SKILL.md) | 项目原创 | 按需协作 |

「明确调用」需要你在请求开头输入对应命令。「按需协作」可以由助手根据需求选用。「工程原则」也适用于日常开发，想专项检查时可以直接调用。

## 读专家工作流

### Lauren Tan（土豆姐，[@poteto](https://x.com/poteto)）

什么时候应该让 AI 先采访你？交给它独立处理之前，还得说清哪些判断？从 [Lauren 的文章](https://x.com/poteto/status/2123159537016533493) 和 [pstack](https://github.com/cursor/plugins/tree/aa9d1dfec8a1e0a24e6cd71fb4f85d8ce66e75cb/pstack) 可以看到这些做法的出处。[方法对照](bench/COMMUNITY.md) 说明了哪些内容来自原作、哪些是社区扩展或 Potato 自己的设计。

### Matt Pocock

同样是开发课程复制功能，如果你已经写好规格，要分几次交付，先用 `/to-tickets` 拆出能单独验收的任务。如果手里已经有一张可以开工的任务票，想一次只做这一张，可以从 `/implement` 开始。

| 想了解什么 | 中文解读 |
| --- | --- |
| 一句模糊的需求怎样变成能验收的代码？ | [从草稿试读链接看完整开发流程](skills/potato-router/references/matt-workflow.md) |
| 有了规格，还要不要追问？什么时候拆任务？ | [根据手头的材料选下一步](skills/potato-router/references/matt-guide.md) |
| 开头那个复制故障，为什么测试没发现？ | [从课程复制的规格、任务票追到代码和测试](skills/potato-router/references/matt-course-video-manager.md) |

三篇文章随 Router 一起提供，文中标有「需另装」的命令不在精选清单里。完整流程见 [Matt 的安装说明](https://github.com/mattpocock/skills/blob/558baad362af1352fb24c7998d758ba15ed8d581/README.md#installation-30-second-setup) 和 [pstack 的安装说明](https://github.com/cursor/plugins/tree/aa9d1dfec8a1e0a24e6cd71fb4f85d8ce66e75cb/pstack#install)。

### Compound Engineering · Kieran Klaassen 和 Trevin Chow

这次修好的故障，下次做新功能时怎样避免重犯？[从一次版本事故看经验怎样进入新计划](skills/potato-router/references/compound-engineering.md)，了解什么时候用 `/ce-compound` 保留判断，什么时候用 `/ce-plan` 把历史教训变成验收条件。

```text
/potato-router 我们在做新平台适配，想把以前发布踩过的坑变成这次的验收项。
项目里有 docs/solutions，允许写计划，先别实施。推荐一个入口。
```

### 项飙谈写作与经验

[项飙与刘博的访谈](https://m.huxiu.com/article/4838030.html?type=text)谈到，文字很流畅，读者却可能看不出写作者为什么要说这些话。在一个写作练习里，作者只说过“上线时间还没定”，编辑希望突出担当，稿子就写成了“从那天起，我下定决心……”。这句决心需要问过作者。

Potato 据此设计了写作搭档。五个环节的具体做法由项目维护，项飙没有发布这套技能。[看方法来源](bench/COMMUNITY.md#写作与署名) · [看写作场景用例](bench/tasks/potato-writing.json)

## 验证与反馈

想知道 Router 在哪些问题上选对了、哪些地方还会出错，可以看 [Router 的对照场景](bench/tasks/potato-router.json) 和 [版本验证记录](bench/VALIDATION.md)。如果推荐不合适，欢迎[告诉我们](https://github.com/Chee-0806/potato-skills/issues/new/choose)你当时怎么问、手里有什么材料、为什么用不上那条建议。请先去掉敏感信息。

[发布记录](https://github.com/Chee-0806/potato-skills/releases) · [评测方法](bench/README.md) · [参与贡献](CONTRIBUTING.md) · [MIT 许可证](LICENSE)
