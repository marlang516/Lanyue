# docs 索引

文档总量约 1.2 MB。**默认只读下面「常读」这些**；历史记录全部放在 [`docs/archive/`](archive/)，除非要追溯某个决定，否则不要加载。

## 常读（agent / 新人入口）

| 文档 | 何时读 |
|---|---|
| [AGENTS.md](../AGENTS.md) | 第一站：必跑命令 + 已被检查钉住的规则 |
| [CONTRIBUTING.md](../CONTRIBUTING.md) | 提交前（编码纪律） |
| [README.md](../README.md) | 第一次了解项目 |
| [docs/architecture/OVERVIEW.md](architecture/OVERVIEW.md) | 改某条链路前确认边界 |
| [docs/architecture/ADD-A-PLATFORM.md](architecture/ADD-A-PLATFORM.md) | 接新平台时 |
| [docs/architecture/platform-plugin-v3.md](architecture/platform-plugin-v3.md) | 改平台 manifest / 插件契约时 |
| [docs/architecture/PLAYBACK-ENGINE.md](architecture/PLAYBACK-ENGINE.md) | 改播放引擎（队列、切歌、淡入淡出）时 |
| [docs/architecture/PHASE3-MIGRATION-PLAN.md](architecture/PHASE3-MIGRATION-PLAN.md) | 查阶段 3 迁移边界时（现状以代码为准） |
| [docs/architecture/PRODUCTION-UPGRADE.md](architecture/PRODUCTION-UPGRADE.md) | 查 18 周升级基线时（现状以代码为准） |
| [docs/process/README.md](process/README.md) | 需求级交付的流转规范总入口 |
| [docs/process/DEMAND.md](process/DEMAND.md) | 需求准入与签收条件 |
| [docs/process/COLLABORATION.md](process/COLLABORATION.md) | 角色权责与交接物 |
| [docs/process/DELIVERY.md](process/DELIVERY.md) | 阶段门禁与 DoD |
| [docs/process/ENGINEERING.md](process/ENGINEERING.md) | 实现与证据纪律 |
| [docs/process/QA.md](process/QA.md) | 验收做法与打回规则 |
| [docs/process/DEMAND-LEDGER.md](process/DEMAND-LEDGER.md) · [docs/process/RELEASE-LEDGER.json](process/RELEASE-LEDGER.json) | 需求台账与发布台账 |
| [docs/process/TEST-STABILITY.md](process/TEST-STABILITY.md) | 测试稳定性治理（隔离用例、超时、分片） |
| [docs/RELEASING.md](RELEASING.md) | 发版时 |
| [docs/design/README.md](design/README.md) | 新需求级技术结论的落盘约定 |
| [docs/adr/](adr/) | 架构决策记录（[0001 生产升级](adr/0001-production-upgrade.md)、[0002 下载端口](adr/0002-download-ports.md)、[0003 下载引擎拆分](adr/0003-download-engine-split.md)、[0004 无缝播放](adr/0004-gapless-playback.md)、[ADR-20261017-01](adr/ADR-20261017-01-NeteaseCloudMusicApi-处置评估.md)） |
| [docs/user/README.md](user/README.md) | 面向用户的手册总入口 |

### 用户手册

- [安装与 SmartScreen](user/install-and-smartscreen.md)
- [账号与音质](user/accounts-and-quality.md)
- [排障](user/troubleshooting.md)
- [数据与备份](user/data-and-backup.md)

## 归档（历史记录，默认不读）

历史文档集中在 [`docs/archive/`](archive/) 下，保留原相对路径。这些文件里的现状描述**可能已经过期**（例如旧渲染层、已删除的脚本）；以代码与测试为准。

### 复审、重构与发布清单

- `docs/archive/CODE_REVIEW_2026-09-17.md`
- `docs/archive/CODE_REVIEW_2026-09-28.md`
- `docs/archive/CODE_REVIEW_2026-10-13.md`
- `docs/archive/REFACTOR_PLAN_2026-09-17.md`
- `docs/archive/RELEASE-CHECKLIST.md`

### 设计稿与重建计划

- `docs/archive/design/P0-crossfade.md`
- `docs/archive/design/P0-fallback-params.md`
- `docs/archive/design/P1-user-source-sandbox.md`
- `docs/archive/design/PLAYER-BAR-RESEARCH.md`
- `docs/archive/design/YESPLAY-RESEARCH.md`
- `docs/archive/design/user-source-plugins.md`
- `docs/archive/superpowers/plans/2026-11-07-frontend-rebuild.md`

### 阶段基线、验收单与路线图

- `docs/archive/process/M0-ACCEPTANCE.md`
- `docs/archive/process/M0-BASELINE.md`
- `docs/archive/process/M1-BASELINE.md`
- `docs/archive/process/M1-FINAL-GATE.md`
- `docs/archive/process/M1-TS-STRICT-BASELINE.md`
- `docs/archive/process/M1.2-FINAL-VERIFY.md`
- `docs/archive/process/M2-BASELINE.md`
- `docs/archive/process/PROPERTY-INVARIANTS.md`
- `docs/archive/process/ROADMAP-2026-12.md`
- `docs/archive/process/MATURITY-REVIEW-2026-12-28.md`
- `docs/archive/process/QA-ACCEPT-DEVELOP-BATCH-2026-10-25.md`
- `docs/archive/process/QA-ACCEPT-PENDING-004-r1-2026-10-23.md`
- `docs/archive/process/QA-ACCEPT-PENDING-004-r2-2026-10-23.md`
- `docs/archive/process/QA-ACCEPT-PENDING-004-r3-2026-10-23.md`
- `docs/archive/process/QA-ACCEPT-PENDING-004-r4-2026-10-23.md`
- `docs/archive/process/QA-ACCEPT-PENDING-004-r5-2026-10-24.md`

根目录的 `CHANGELOG.md` 同样是历史记录。
