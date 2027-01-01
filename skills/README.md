# lanyue agent 技能库

土豆姐（Lauren Tan / @poteto）的 [pstack](https://github.com/cursor/plugins/tree/main/pstack)，连同社区移植版，装在这里给 crew 线程和日常开发用。

这里只有技能、说明和许可文件：不参与构建，不会被打进安装包，也不影响 `npm run verify` 的任何一步。

## 目录

| 路径 | 来源 | 内容 |
|---|---|---|
| [`pstack/`](pstack/README.md) | [cursor/plugins `pstack/`](https://github.com/cursor/plugins/tree/main/pstack)（官方，MIT） | 60 个技能、22 个 playbook、24 条 principle、`poteto-agent` / `comment-sicko` 子代理、benny 自动化包、完整指南 |
| [`community/poteto-distilled/`](community/poteto-distilled/README.md) | [DeaglePC/poteto-distilled](https://github.com/DeaglePC/poteto-distilled)（MIT） | `poteto-distilled` 技能：把土豆姐的提示词风格蒸馏成可直接套用的模板，附 X 口播 / 反 slop 写作参考与每日自我进化 bot 蓝图 |
| [`community/potato-skills/`](community/potato-skills/README.md) | [Chee-0806/potato-skills](https://github.com/Chee-0806/potato-skills)（MIT） | 中文版 13 个 `potato-*` 技能（router / sharpen / delusional / no-prose / verify / simplify 等） |
| [`community/pstack-skills/`](community/pstack-skills/README.md) | [pedroknigge/pstack-skills](https://github.com/pedroknigge/pstack-skills)（MIT） | 只收 `pstack` 父路由技能（`ps-*` 是官方技能的一比一改名副本，未重复收录） |
| `community/backnotprop-pstack/` | [backnotprop/pstack](https://github.com/backnotprop/pstack)（MIT） | 说明文档：60 个技能与官方同名同源，供 claude / codex 适配，未重复收录 |
| `community/pickleboxer-pstack/` | [PickleBoxer/pstack](https://github.com/PickleBoxer/pstack)（MIT） | 说明文档：49 个技能是官方子集（Claude Code 插件外壳），未重复收录 |
| `community/takurot-poteto-skills/` | [takurot/poteto-skills](https://github.com/takurot/poteto-skills)（MIT） | 说明文档：Claude Code / Codex 转换产物，技能同官方，未重复收录 |

来源、许可、抓取日期与取舍理由见 [`SOURCES.md`](SOURCES.md)。

## 怎么用

技能就是一份带 front-matter 的 `SKILL.md`，任何能读文件的 agent 都能用。

- **Cursor**：`pstack/` 是一个完整的 Cursor 插件目录（含 `.cursor-plugin/plugin.json`）。直接打开 `skills/pstack/skills/<name>/SKILL.md`，或在 Cursor 里把 `skills/pstack` 作为本地插件加载。
- **Claude Code**：把 `skills/pstack`、`skills/community/poteto-distilled`、`skills/community/potato-skills` 里的技能目录拷进 `~/.claude/skills/` 或项目的 `.claude/skills/`；适配说明见 [`pstack/docs/harness/claude-code.md`](pstack/docs/harness/claude-code.md)。
- **Capy crew 线程 / 其他 agent**：直接读文件即可。开一个非平凡任务前先读 `skills/pstack/skills/poteto-mode/SKILL.md`，它会把任务分到下面的 playbook，并按需调用其余技能。

## 触发

主入口是 `/poteto-mode`：给一句话任务，它匹配 playbook、列出待办、路由到其余技能。

```
/poteto-mode 这个 PR 有个细微 bug：闲置时滚动每 750ms 漂一次。先复现，再修，再验证。
/poteto-mode 我要睡了，把这条 stack 落到 main，CI 抖动也照落。
```

常用技能（也可直接点名）：

| 技能 | 什么时候用 |
|---|---|
| `/poteto-mode` | 任何非平凡任务的默认入口 |
| `/poteto-help` | 不知道用哪个技能 / playbook |
| `/how`、`/why` | 讲清一个子系统怎么工作、为什么这么设计 |
| `/architect` | 动跨函数边界的代码前，先定调用方用法与模块形状 |
| `/arena`、`/swarm` | N 路并行竞赛 / N 个切片并行干活后汇总 |
| `/interrogate` | 拿 diff 让不同模型来打破它，只留被证实的发现 |
| `/tdd`、`/benchmark-checklist` | 先写失败测试再修；测量结果先自检再上报 |
| `/unslop`、`/no-comments`、`/technical-writing` | 清理文字、注释与文档 |
| `/typescript-best-practices` | 读改 TypeScript 时的类型纪律 |

24 条 principle（`principle-*`）不是斜杠命令，它们在 `poteto-mode` 里以索引形式内联，按名字被其他技能引用。

中文场景用 `community/potato-skills/` 的 `potato-router` 起步；需要把提示词本身写得更有野心时看 `community/poteto-distilled/`。

## 冲突规则

同名技能以**官方 pstack** 为准。`ps-*`、`pstack` 前缀版本以及各 harness（claude-code / codex）转换版都指向同一批技能文本，因此社区仓库只收官方没有的内容与来源说明，避免一份技能出现四个版本。

## 许可

官方 pstack：MIT，© Lauren Tan，见 [`pstack/LICENSE`](pstack/LICENSE)。
社区各仓库：MIT，各自保留原 LICENSE 与版权声明，见各子目录的 `LICENSE` 与 [`SOURCES.md`](SOURCES.md)。
