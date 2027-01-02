# 成熟度矩阵复评（2026-12-28）

> 复评对象：PRD §二「现状工业成熟度评估（实查证据）」的 10 个维度，基线等级为 2026-12-24 实查。
> 复评依据：本仓库截至 `4e4040a` 的代码、工作流、实测报告与 GitHub 后台实查，**只认有落点的证据**。
> 判档口径：M1 作坊原型 → M2 工程化起步 → M3 生产可用 → **M4 工业级（本项目目标）** → M5 大规模商业级（本期不追求）。
> 与 G-P3 判据 4 的关系：需 10 维中 ≥8 维 M4、其余不低于 M3，且五块短板
> 「分支门禁 / UI E2E / 发布信任 / 数据迁移 / 诊断闭环」全部 ≥M4。
> 登记位置：`docs/process/RELEASE-LEDGER.json` 的 `maturityReview`；由 `scripts/release-readiness.cjs`
> 的 `evaluateMaturity()` 自动判定，未登记判 PENDING，登记后按实际等级判 PASS/BLOCKED。

## 一、逐维复评

| # | PRD 维度（脚本短名） | 基线 | 复评 | 证据（可复核） | 残余差距 |
|---|---|---|---|---|---|
| 1 | 分支与合入门禁（分支门禁） | M1 | **M4** | `gh api repos/marlang516/Lanyue/rulesets/30416647`：active ruleset `protect-main`，含 `deletion`、`non_fast_forward`、`pull_request`（`required_approving_review_count=0` + `require_extra_approval_for_unattributed_changes=true`）、`required_status_checks` 三项（`Lint & Unit Tests` / `Build & Asar Smoke` / `E2E (Electron)`）；`conditions.ref_name.include=["~DEFAULT_BRANCH"]`。PR #76~#84 全部走分支+CI+合并 | `strict_required_status_checks_policy=false`（不强制分支与 main 同步）；单人账号 0 approvals 是有意选择（PRD §七） |
| 2 | 单测/契约/安全测试（单测契约安全） | M3 | **M4** | FR-A3 `check-coverage-gate.cjs` 独立 CI job（实测 `src/**` 行 75.61% ≥75%，5 个核心模块 ≥90%）；`ci-doctor.cjs` 归因 + `attempt-N.tap.txt` 逐轮落盘 + 3 次重跑上限；`scripts/test-stable.cjs`；G-P3 洗绿率判据实测 `1/30=3.33% <5%`；`release-readiness.yml` 隔离区巡检自动化；`npm test` 2711/2711 | 未做 mutation testing（不属 M4 判据）；洗绿率口径取「最近 30 次已完成运行」 |
| 3 | UI E2E 与真机验收（UI E2E） | M1 | **M4** | `e2e/app-journeys.spec.cjs` 10 条核心旅程（J1~J10）进 CI required check `E2E (Electron)`；实测 10/10（含冷启动非白屏、真实 WAV 出声、重启恢复、诊断包导出、歌单 CRUD/回收站、WebDAV 面板密文）；`Playwright` + 真 Electron | 依赖本地 Mock 音源，未覆盖在线真实音源旅程（PRD §六 Phase 2 标注的边界） |
| 4 | 类型与核心架构（类型架构） | M2.5 | **M3** | `tsconfig.strict-batch1.json` / `strict-batch2.json` 两批 strict TS 进 CI 与 Release；FR-F2 抽 `core/queueNav.ts` 纯函数并补 10 条单测；渲染层 Vue 3 strict TS | 根 `tsconfig.json` 仍 `strict:false`；`stores/player.ts` 仍 >2000 行；FR-F1 后续批次、FR-F2 其余域未做 ⇒ 未达 M4 |
| 5 | 发布可信与更新安全（发布信任） | M2.5 | **M4** | `SHA256SUMS.txt`；SLSA Artifact Attestations（`gh attestation verify` 本地 exit 0 + `latest.yml` 否定对照 exit 1/404，复核记录见 `docs/RELEASING.md`）；FR-C3 beta opt-in 通道与回滚 SOP；tag/pkg/lock 三方一致 + peeled commit 断言；草稿 Release 人工 publish；`latest.yml` sha512；无签名镜像 fail-closed；`v1.2.2-beta.1` 预发布实测 | 代码签名未启用（`docs/RELEASING.md` §四，属 M5 范畴）；`electron-updater` 不支持远程卸载/回滚，仅有回滚版 SOP |
| 6 | 软件供应链安全（供应链安全） | M2.5 | **M4** | `.github/workflows/codeql.yml`（含 CodeQL Analyze js-ts，PR 必跑）；FR-C2 二级窗内联脚本外置、CSP 收为 `script-src 'self'`；`audit-gate.cjs`（豁免区间复核）/ `check-dead-deps.cjs` / `audit-attack-surface.cjs`；全部 `uses:` 钉 40 位 SHA；`SECURITY.md` | GitHub 后台 `dependabot_security_updates` 仍 disabled（需后台开关，非代码可改）；PR 用本仓 `audit:deps` 而非 `dependency-review` |
| 7 | 数据迁移与容灾回滚（数据迁移） | M2.5 | **M4** | FR-D1/FR-D2 落地：`test/fixtures/upgrade/` 三代表际（v1.0.38 / v1.1.6 / v1.2.1）真实结构脱敏快照 + `test/upgrade-matrix.test.js`（10 条）+ 真机 E2E J11（预置 v1.1.6 userData 启动当前 Electron，歌单/红心/历史/队列零丢失、重启仍在）；升级前备份最多 2 代、EPERM/EBUSY 有界退避、ENOSPC/kill -9 原文件哈希不变、高版本快照安全忽略；`test/id3-fault-injection.test.js` 注入 mutagen `save()` ENOSPC，验证 `write_tags.py` 临时副本 + os.replace 下原音频哈希不变、无 `.tagtmp-*` 残留 | PRD `[复]` 原文「v1.1.6 安装版实跑一段时间后卸载重装」未手工执行；以 J11 真机 Electron 预置 v1.1.6 结构 userData 升级替代，覆盖数据层与启动路径，不含真实安装器行为 |
| 8 | 可观测性与支持闭环（诊断闭环） | M1.5 | **M4** | FR-E2 诊断包「崩溃与异常退出」段、Crashpad `reports/*.dmp`、`unexpectedExits` 计数、`symbolicate-crash.cjs` + `collect-sourcemaps.cjs`（LANYUE_SOURCEMAP）；Vue 侧诊断包入口由 J5 E2E 实测导出脱敏文件；分级日志 + `redact.js`；`SECURITY.md` 与支持版本政策收窄；用户手册 `troubleshooting.md` | 崩溃转储上传/聚合仍是本地手工链路（不属 M4 判据） |
| 9 | 性能与长稳预算（性能长稳） | M2 | **M3** | FR-F3 `scripts/soak-player.cjs`、`bench.js --warn` 性能预算、`nightly.yml` 定时 soak 报告；音频元素泄漏实测修复（60s 49 只 → 5min 稳定 2 只）；CDP `Runtime.queryObjects` 统计 `HTMLAudioElement` | 2h / 4h 长时 soak 实测未做（PRD 标注边界）；soak 未进 CI required checks，仅 nightly 报告 ⇒ 未达 M4 |
| 10 | 产品闭环与开源社区成熟度（社区闭环） | M2 | **M4** | `.github/PULL_REQUEST_TEMPLATE.md`、`CODE_OF_CONDUCT.md`、`docs/user/` 4 篇用户手册与 README 文档表；26 labels / 3 milestones；Issue 响应承诺（安全/普通 bug 7 天、功能建议 14 天）；`community-docs.test.js` 守卫；`DEMAND-LEDGER` 同步 | 社区体量仍小（Issues/PR 数由真实用户决定，不属判据） |

## 二、判档结论（FR-D1 / FR-D2 落地后更新）

- **M4 维度 8/10**（#1 #2 #3 #5 #6 #7 #8 #10），**M3 维度 2/10**（#4 类型架构、#9 性能长稳）；其余不低于 M3 且 **≥8 维 M4 已满足**。
- 五块短板：`分支门禁 M4` / `UI E2E M4` / `发布信任 M4` / **`数据迁移 M4`** / `诊断闭环 M4` ⇒ **全部 M4**。
- 因此 **G-P3 判据 4 的成熟度子项 PASS**（`npm run ops:readiness -- --scope all` 显示 `maturity=PASS`）。但判据 1「连续 2 个正式版」仍独立计算：`1.2.2` 已于 `2026-12-28T08:10:58Z` 完成 stable 晋升并回填台账 ⇒ 当前 `promotion-streak=1/2`，**G-P3 整体未达标**。
- 与判据 1 的关系：三条闸门各自独立，不能用成熟度达标抵消第 2 个正式版不足，也不能用 48h 届满抵消成熟度复评。

## 三、补齐路线（按依赖顺序）

1. **首版已完成**：`1.2.2-beta.1` 灰度 48.00h（0 P0/P1、0 回滚）→ PR #87 → tag `v1.2.2` → Release run `52252435759` → `2026-12-28T08:10:58Z` Publish，台账 `outcome=promoted`（1/2）。
2. **数据迁移短板已补齐**（FR-D1/FR-D2）：v1.0.38/v1.1.6/v1.2.1 N-2→N 矩阵 + 故障注入 + 真机 E2E J11；#7 达 M4、五短板全 M4、≥8 维 M4。若需把成熟度从 8/10 再抬高，可补 #4（根 tsconfig strict / player.ts 拆域）或 #9（2h/4h soak 实测）。
3. **第 2 个正式版**再走一遍「beta ≥48h → 无 P0 回滚 → stable」并登记台账 ⇒ 判据 1 的连续 2 版。
4. 复跑 `--scope all`，让 5 条判据同时 PASS 后再对外宣称 G-P3 达标。

> 本复评只更新判档登记与文档，不改 `src/`、不提前放行任何闸门。后续任何维度升级都必须附新的实查证据并更新本表与台账，由 `test/release-readiness.test.js` 的守卫与 `evaluateMaturity()` 双重约束。
