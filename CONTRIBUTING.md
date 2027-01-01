# 贡献指南

能用自动检查表达的约定已经变成检查（见 [AGENTS.md](AGENTS.md) 的对照表）；本文只留检查抓不到的部分。

## 一、纪律

| 纪律 | 自动检查 |
|---|---|
| 主进程即 UI 线程：文件 IO 一律异步（用 `src/utils/fsAsync.js`） | `test/async-io-guard.test.js` |
| 业务日志走 `src/utils/logger.js`（分级 + 脱敏 + 落盘），不要裸 `console.log` | `npm run lint` |
| IPC 通道先在 `src/shared/ipcContract.js` 登记，禁止裸 `ipcMain.handle` | `test/ipc-contract.test.js` |
| 新平台只写 `src/api/platforms/<id>.js`，其余由 manifest 派生 | `test/platform-contract.test.js` |
| 默认下载目录名字面量只允许出现在 `src/shared/downloadDefaults.js` | `test/downloadDefaults.test.js` |
| 换行一律 LF；别用 PowerShell 的 `Get-Content` / `Out-File` 改文件（默认码页会写坏中文） | `test/encoding-guard.test.js` |
| 中英文案键 / 占位符 / 译文对称 | `test/toast-i18n.test.js` |

检查抓不到、只能靠判断的三条：

1. **单一事实来源**：判「X 是不是 Y」「怎么把 X 编码进 Z」时先在仓库里搜现成实现（`src/utils/atomicFile.js`、`src/utils/logger.js`、`src/main/approvedDirs.js`、`src/shared/downloadDefaults.js`），有就复用，不要再写一份让两边各自漂移。
2. **注释写「为什么」**：尤其是「为什么不用 A 而用 B」。这类注释是资产，不要删。
3. **改行为就带用例**：新踩的坑优先写成守卫测试，而不是补一段文档。

新增 IPC 通道的四步：契约声明方向与窗口 → `src/main/ipc/register.js` 注册 → 渲染层用契约派生的 `musicAPI`（经 `src/renderer/app/core/bridge.ts`）→ 需要暴露给 MCP 时在 `src/main/mcp/tools.js` 加一行。漏注册 / 漏声明启动即抛错，不用靠人记。

## 二、开发流程

```bash
npm install          # 首次
npm run dev          # 开发模式（含 DevTools）
npm run lint         # ESLint：src/ + test/ + scripts/ + e2e/
npm run typecheck    # 主进程 / 工具层 TS
npm test             # node:test，全部离线
npm run verify       # 全链路闸门（唯一权威）：
                     # lint → test → check:dead-deps → check:attack-surface
                     # → check:icons → build → smoke:asar
```

**提交前**：至少 `npm run lint && npm run typecheck && npm test`。改动落在 `src/main`、`src/utils`、`src/api` 时跑完整 `npm run verify`。

**提交信息**：祈使句 + 范围，如 `fix(queue): 取消后不再写历史`、`docs: 补架构全景`。正文写「为什么」，不写「改了什么」。

**需求级交付**（不只是改一段代码）：走 [`docs/process/`](docs/process/README.md) 的流程规范。编码纪律（代码长什么样）看本文，流转纪律（事情怎么走完）看 `docs/process/`。

## 三、测试怎么写

- 框架是 `node:test`，零测试依赖。文件放 `test/*.test.js`（`npm test` 收顶层与子目录，隔离区 `test/quarantine/` 不收）
- **不触网**：单测必须可离线跑。需要网络的逻辑靠依赖注入（`deps` 对象）替换
- 渲染层模块**不在单测里 import**（依赖 `window`/`document` 会炸链），改用：抽纯函数再测、静态断言源码文本、或注入假环境
- Electron 主进程模块（顶层 `require('electron')`）同样无法 require，用静态守卫 + 注入
- 新踩的坑 → 加**守卫测试**并写清它在防什么。范本：`test/encoding-guard.test.js`、`test/community-docs.test.js`、`test/async-io-guard.test.js`

## 四、国际化

- 中文文案收编进 `src/renderer/app/core/lang/zh.json` + `en.json`（键同名）
- `test/toast-i18n.test.js` 的对称检查要求新词条一次写齐，不留下欠账

## 五、代码风格

以 `.prettierrc.json` 为准（2 空格、单引号、`printWidth: 100`、es5 尾逗号）。注释解释「为什么不用 A 而用 B」，不写「做了什么」。

## 六、报告问题

请读 `SECURITY.md`：**安全问题不要开公开 issue**，走私下披露渠道。

普通 bug：GitHub Issues，附上版本号、复现步骤、`设置 → 高级 → 导出诊断包` 的日志（已自动脱敏）。

**响应承诺**（尽力而为，非商业 SLA）：

| 类型 | 初次回应 | 说明 |
|---|---|---|
| 安全漏洞 | **7 天内** | 走私下渠道（见 `SECURITY.md`），不公开讨论细节 |
| 普通 bug | **7 天内** | 先确认能否复现；能复现的进 Milestone |
| 功能建议 | **14 天内** | 回复「会做 / 暂不做 / 需要更多场景」 |

**对外诉求进 Issue，内部台账只记已排期项。** `docs/process/DEMAND*.md` 是执行台账，不作为提需求的入口。
