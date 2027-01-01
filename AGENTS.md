# AGENTS.md

lanyue（揽乐）是 Electron + Vue 3 的桌面音乐播放器（主进程为 JS + JSDoc 类型，渲染层为 TS）。
本文件是给 coding agent 的**仓库政策**：哪些命令算「验证过」、代码必须长什么样、边界在哪。
它不重复 `docs/` 的内容，只做指路 —— 冲突时以这里指向的源文档为准。

开工前读三份：

1. [CONTRIBUTING.md](CONTRIBUTING.md) —— 五条铁律（违反会被 CI 或守卫测试拦下）
2. [docs/process/README.md](docs/process/README.md) —— L1/L2/L3 档位判定与选路
3. [docs/RELEASING.md](docs/RELEASING.md) —— 发版清单与 tag 流程

## 常用命令

| 目的 | 命令 |
|---|---|
| 日常提交前（L1 最低门禁） | `npm run lint && npm test` |
| 全量闸（L2+，唯一权威，离线可复现） | `npm run verify` = lint → test → check:dead-deps → check:attack-surface → check:icons → build → smoke:asar |
| 发布闸 | `npm run verify:release`（在 verify 之后再真启动打出来的 `Lanyue.exe`） |
| 主进程类型（JSDoc） | `npm run typecheck`；分批 strict：`typecheck:strict-batch1` / `typecheck:strict-batch2` |
| 渲染层类型 | `npm run typecheck:renderer`（vue-tsc，CI 阻断门禁） |
| 覆盖率基线防倒退 | `npm run test:coverage:gate` |
| 依赖漏洞 | `npm run audit:deps`（读 `scripts/audit-allowlist.json`；退出码 2 = registry 不支持 audit 端点，不等于有漏洞） |
| 死依赖 / 攻击面 / 图标 | `check:dead-deps` / `check:attack-surface` / `check:icons`；上游 SDK 活跃度 `check:sdk-activity`（触网，只 warn） |
| 打包 + asar 校验 | `npm run package:smoke && npm run smoke:asar` |
| Electron E2E（Playwright） | `npm run verify:e2e`（先 build） |
| 性能基准 | `npm run bench`（有基线对比） |
| 装 pre-commit 快闸 | `npm run setup:hooks` |
| 开发 | `npm run dev`；首次 `npm install`（`postinstall` 会跑 electron-builder install-app-deps） |

`npm test` 是 `node --test`，**全部离线**、约 55s，**不收 `test/quarantine/`**。
CI（`.github/workflows/ci.yml`）跑在 windows-latest：推送前把 Windows 行为当默认假设，不要写只在 POSIX 成立的路径或权限判断。

## 目录地图

- `src/main/` 主进程（Electron）：窗口、下载队列、播放缓存、更新、托盘；`ipc/` 通道注册，`mcp/` 对 Agent 暴露的工具
- `src/main/preload.js` / `preload-secondary.js` + `src/shared/`（IPC 契约与共享常量）
- `src/renderer/app/` 渲染层（`<script setup lang="ts">` + Pinia）：`core/` 纯逻辑与 `core/lang/{zh,en}.json`、`components/`、`composables/`、`stores/`、`views/`
- `src/api/` 各音源 API；`src/utils/` 公共工具（`fsAsync.js`、`atomicFile.js`、`logger.js`）
- `test/` 341 个 node:test 用例（`test/quarantine/` 为隔离区）；`e2e/` Playwright；`scripts/` 门禁与构建脚本；`docs/` 设计、流程、ADR
- 加平台/改平台能力：先读 [docs/architecture/ADD-A-PLATFORM.md](docs/architecture/ADD-A-PLATFORM.md)

## 硬性约束（**写代码前先看**）

1. **主进程无独立线程池**：它是 UI 线程，禁止在业务路径用同步文件 IO。用 `src/utils/fsAsync.js`；同步写仅限启动早期与退出路径，且必须写清理由。
2. **单一事实来源**：路径判定只走 `src/main/approvedDirs.js`（`isApprovedDir` 双闸 + `isInsideReal*` fail-closed）；原子写 JSON 只走 `src/utils/atomicFile.js`；日志只走 `src/utils/logger.js`（不要 `console.log` 业务信息）；默认下载目录字面量只允许出现在 `src/shared/downloadDefaults.js`。渲染层是 Vue 模板插值（默认转义），**不要手拼 HTML 字符串**。
3. **IPC 通道先登记**：`src/shared/ipcContract.js` 的 `CHANNELS` 声明方向与参数 → `src/main/ipc/register.js` 的 `handle`/`on` 注册（裸 `ipcMain.handle` 启动即抛）→ 渲染层用契约派生的 `musicAPI.xxx`。声明了没人注册会在启动时被 `assertContractCoverage()` 点名。需要暴露给 MCP 时再加一行 `src/main/mcp/tools.js`。
4. **换行一律 LF**：`.gitattributes` + `.editorconfig` + `test/encoding-guard.test.js` 三方钉死。**不要用 PowerShell 的 `Get-Content`/`Set-Content`/`Out-File` 改文件**（会按 ANSI 码页写坏中文），用编辑器或显式 `-Encoding utf8`。
5. **新增行为必须有用例**；新增「不得再犯」的坑必须加守卫测试，并在注释里写清它在防什么（先读 `test/encoding-guard.test.js`、`test/toast-i18n.test.js` 的写法）。

测试写法：`node:test`、零依赖、**不触网**（要网络的逻辑用 `deps` 注入替换）。**渲染层模块不能在单测里 import**（依赖 `window`/`document`）—— 抽纯函数、或对源码做静态断言。Electron 主进程模块（顶层 `require('electron')`）同理。

国际化：新文案一次写齐 `src/renderer/app/core/lang/zh.json` 与 `en.json`（键同名）；`test/toast-i18n.test.js` 会查键集合、占位符与译文的对称性。

## 改动边界

- 大小判据在 `docs/process/DEMAND.md`（L1/L2/L3 + Q1–Q8）。台账类文档（`DEMAND-LEDGER.md`、`docs/process/M*-BASELINE.md`）是记录，**不是**提需求或排期的入口。
- 不手改 `package-lock.json`；依赖升级走 `npm`，并把 override 写进 `package.json` 的 `overrides`。
- 不为了「顺手多查点东西」把 `audit:deps` 串回 `npm run verify` —— `test/verify-chain.test.js` 钉着这条分工（verify 必须离线可复现）。
- `tsconfig.strict-batch{1,2}.json` 的清单**只增不减**（有守卫测试）；`scripts/coverage-baseline.json` 的基线不允许倒退。
- 豁免要有理由：`scripts/audit-allowlist.json` 每条都必须带理由与核查日期，空理由直接失败。
- 凭据、Cookie、私有路径、真实用户数据不进代码、夹具、截图、日志。

## 提交与 PR

- 提交信息：祈使句 + 范围，例如 `fix(queue): 取消后不再写历史`；正文写「为什么」，不写「改了什么」。
- 主题/分支按仓库既有习惯；改动只在工作区留着等用户提交，除非任务明确要求开 PR。
- PR 体按 [.github/PULL_REQUEST_TEMPLATE.md](.github/PULL_REQUEST_TEMPLATE.md) 填：**做了什么**（改前/改后各一句话）、关联 Issue/档位、验收判据勾选、**四道关 + verify 证据**（贴命令与退出码）、影响面与回滚、UI 改动附截图（1280×720 与 900×600）。
- 证据必须来自**最终提交**上跑过的命令，不是改到一半的结果。本地 `npm run verify` 是闸门事实来源；CI 是远端对齐层，不得以「CI 没跑」阻塞本地验收。
- 报告问题走 Issue；安全问题不要开公开 issue，见 [SECURITY.md](SECURITY.md)。

## 常见坑（都是已经踩过的）

- **审计基线漂移**：`npm run audit:deps` 退出码 1 有两种含义（真有 high/critical，或 registry/网络失败），退出码 2 明确是「查不到」。先看 stderr 特征，不要直接「重跑一次」。
- **CI 单测连红三次才归因**：`scripts/ci-doctor.cjs` 会把三轮 TAP 分成真回归 / 异步泄漏误归属 / 真出网 / 指纹漂移 / 非代码问题；读它的结论，不要凭 annotation 猜。
- **`postbuild.js` 的拷贝**：`src/api`、`src/utils`、`src/shared`、`main-ipc` 与独立窗口的 `base.css` 由构建期复制，漏拷只在打包后复现 —— 改了这些目录要跑 `npm run build` 或 `verify`。
- **测试里读源码文本时别硬编码 `\n` 之外的假设**：Windows 上的 CRLF 与码页问题会在这里炸。
- 注释写「为什么」不写「做了什么」，尤其是「为什么不用 A 而用 B」的取舍 —— 那些是本仓库的资产，不要删。
