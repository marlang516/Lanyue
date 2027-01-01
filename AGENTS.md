# AGENTS.md — 给 coding agent 的速查

这个仓库里**能用检查表达的规则已经变成检查**（测试 / lint）。下面只写检查抓不到的部分。

## 必跑

- `npm run verify`：lint → test → check:dead-deps → check:attack-surface → check:icons → build → smoke:asar（唯一权威闸门）
- 只改一处时至少 `npm run lint && npm run typecheck && npm test`；改渲染层 TS 加 `npm run typecheck:renderer`

## 已经被检查钉住（不用背，改坏了会红）

| 规则 | 强制方式 |
|---|---|
| 主进程 / 工具层文件 IO 必须异步（`src/utils/fsAsync.js`） | `test/async-io-guard.test.js` |
| 业务日志走 logger，禁止裸 `console.log` | `npm run lint` |
| IPC 通道先在契约登记，禁止裸 `ipcMain.handle` | `test/ipc-contract.test.js` |
| 新平台只写 `src/api/platforms/<id>.js` manifest | `test/platform-contract.test.js` |
| 下载目录名字面量只在共享常量里 | `test/downloadDefaults.test.js` |
| 换行 LF、编码 | `test/encoding-guard.test.js` |
| 中英文案键与占位符对称 | `test/toast-i18n.test.js` |
| 根目录与架构文档必须可达、体积受限 | `test/agent-docs-guard.test.js` |
| 文档里的命令 / 路径 / 链接 / § 引用可达 | `test/process-docs.test.js`、`test/community-docs.test.js` |

## 只能靠判断的（照做）

- 修根因，不做权宜补丁；同一个坑再犯就写成测试，而不是再写一段文档。
- 想加规则文字前先问「能不能变成检查」：能就写检查；不能就写一句短话，挂在 `AGENTS.md` 或 `CONTRIBUTING.md`。
- 判「X 是不是 Y」「怎么把 X 编码进 Z」时，先搜全仓有没有现成唯一入口（`src/utils/atomicFile.js`、`src/utils/logger.js`、`src/main/approvedDirs.js`、`src/shared/downloadDefaults.js`），有就复用。
- 需要背景时按序读：`docs/architecture/OVERVIEW.md` → 该链路模块顶部注释 → 接平台时再看 `docs/architecture/ADD-A-PLATFORM.md`。
- `docs/adr/`、`docs/design/`、`docs/process/M*`、`docs/process/QA-ACCEPT-*`、`docs/CODE_REVIEW_*`、`CHANGELOG.md` 是历史归档，默认不要读。
- 改行为的 PR 必须带用例；新踩的坑优先加守卫测试（参考 `test/encoding-guard.test.js`），不是加文档。
