# AGENTS.md

给在本仓库里干活的 agent（Capy crew 线程、Cursor、Claude Code、Codex）的入口说明。

## 仓库

Lanyue（揽乐）：Electron + Vue 3 + TypeScript 的桌面音乐下载与播放器。主进程在 `src/main/`，渲染层在 `src/renderer/`，测试在 `test/`（`node --test`），E2E 在 `e2e/`（Playwright）。

## 先读什么

| 你在干什么 | 读这个 |
|---|---|
| 第一次进仓库 | `CONTRIBUTING.md`（代码五条铁律）、`docs/process/README.md`（流程总入口） |
| 判断需求档位与门禁 | `docs/process/DEMAND.md`、`docs/process/DELIVERY.md` |
| 写代码 / 切 commit | `docs/process/ENGINEERING.md` |
| 验收 / 回归 | `docs/process/QA.md`、`docs/process/PROPERTY-INVARIANTS.md` |
| 架构与设计 | `docs/architecture/`、`docs/adr/`、`docs/design/` |

## 常用命令

```bash
npm run lint        # eslint
npm test            # node --test 全量
npm run typecheck   # 主进程 / 公共 TS
npm run typecheck:renderer
npm run build       # vite 构建 + postbuild
npm run verify      # lint + test + 死依赖 + 攻击面 + 图标 + build + asar 冒烟
npm run audit:deps  # 依赖审计闸门
```

提交前至少跑与你改动相关的那一道门；跨契约 / 主进程 / 数据结构的改动按 `docs/process/README.md` 的路由走全量闸。

## 技能（pstack 与社区移植）

土豆姐（Lauren Tan / @poteto）的 pstack 及社区移植版装在 [`skills/`](skills/README.md)，来源与许可见 [`skills/SOURCES.md`](skills/SOURCES.md)。它们只是文档，不参与构建，也不影响任何 npm 脚本。

- 开一个非平凡任务前，先读 [`skills/pstack/skills/poteto-mode/SKILL.md`](skills/pstack/skills/poteto-mode/SKILL.md)：它是主入口，会按任务匹配 playbook 并路由到其余技能。Cursor 里就是 `/poteto-mode`，Claude Code 里是 `/pstack:poteto-mode`。
- 其余技能按需直接读 `skills/pstack/skills/<name>/SKILL.md`（如 `how`、`why`、`architect`、`arena`、`swarm`、`interrogate`、`tdd`、`benchmark-checklist`、`unslop`、`no-comments`、`typescript-best-practices`）；24 条 `principle-*` 由 `poteto-mode` 内联引用。
- 中文提示词想写得更深看 [`skills/community/potato-skills/`](skills/community/potato-skills/README.md)（`potato-router` 起步）；想把提示词本身蒸馏一下看 [`skills/community/poteto-distilled/`](skills/community/poteto-distilled/README.md)。
- 同名技能以官方 `skills/pstack/` 为准；社区里与官方同源的 `ps-*` / harness 转换版没有重复收录，只留了来源说明。

技能与本仓库既有规范冲突时（例如 commit 粒度），以本仓库 `docs/process/` 为准。
