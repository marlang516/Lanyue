# 跨版本升级夹具（FR-D1 / N-2 → N）

> 这些夹具**不是凭想象构造的随机 JSON**：字段形状、键名、schema 版本与表结构均按对应历史 tag 的源码定义脱敏构造，
> 每条来源都可回溯到 git tag 与文件。严禁在 fixture 中放真实 Cookie、密钥、用户路径或个人数据。

| 代际 | 来源 tag / commit | 结构依据 | 脱敏说明 |
|---|---|---|---|
| `v1.0.38` | `c779429adae318d38405c68da541e669483c499a` | `prefs.json` v0（无 `prefsVersion`、`eqSettings` 嵌套、`aiMusicApiKey` 凭证键）；`src/utils/history.js` v1 双表；`play-queue.json` / `queue.json` | 密钥替换为 `<redacted-*>`，路径换为 `D:\Music\...` 示例，曲目/歌手全虚构 |
| `v1.1.6` | `5ef47495444415ac9eabedfa4295fbf8706b3858` | `prefs.json` v1（`prefsVersion:1`、`eqPreset`/`eqGains`、仍含 `aiMusicApiKey`）；歌单域 `FAVORITES_ID='favorites'`、`playlistTrash` 嵌套 `{playlist,deletedAt,daysLeft}`；history v1 双表 | 同上 |
| `v1.2.1` | `1325ef79603246fa094f7c59801e222a553d01bd` | `prefs.json` v1（无 `aiMusicApiKey`，新增 `webdavAllowInsecure` / `webdavLastSyncAt` / `recentlyPlayed`）；history v1 双表 | 同上 |
| `future` | 构造（高版本保护对照） | `prefsVersion: 99` + `futureOnlyFlag`，模拟「从未来版本降级打开」 | 无真实数据 |

`history.db.sql` 是 `src/utils/history.js` v1 `MIGRATIONS` 的 SQL 快照（含 `PRAGMA user_version = 1`、
`history` / `assets` 双表与索引），由测试用 `node:sqlite` 建库，避免二进制 db 进版本库不可审。

`backups/` 存放导出的 JSON 备份四代际：`backup-v1.json`（无 version / eqSettings 顶层）、
`backup-v2.json`（`data.prefs`）、`backup-v3.json`（当前 schema）、`backup-future.json`（version 99，须拒绝）。

## 升级断言（由 `test/upgrade-matrix.test.js` 钉住）

1. 歌单数 / 每首曲目顺序 / 红心（`id='favorites'`）曲目数不丢、不错序；
2. `history.db` 行数与 `save_path` 保持，`assets` 表保持，重复加载 schema 幂等；
3. `play-queue.json` / `queue.json` 条目、播放指针与进度保持；
4. 已废弃偏好键（`aiMusicApiKey` 等 1.2.0 移除键）被清理或忽略且不阻塞启动；
5. 高版本快照（`prefsVersion > PREF_SCHEMA_VERSION`、备份 `version > BACKUP_SCHEMA_VERSION`）被安全忽略，**原文件字节哈希不变**。
