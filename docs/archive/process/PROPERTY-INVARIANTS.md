# 性质测试与隐含不变量审计（2026-12-30）

对应「把修过的每个 bug 变成性质测试」和「找出隐含不变量，证明它或给出反例」两条工程要求。
本次不新增依赖：`test/helpers/property.js` 提供确定性种子属性测试工具（mulberry32 +
反例收缩），所有性质在 `node --test` 下跑，默认固定 seed，失败时报告 seed/run/最小反例。

```bash
npm run test:property
# 或：node --test test/property-redact-invariants.test.js
```

性质测试发现的反例记录在 `test/property-known-defects.test.js`；LANY-3 先以 `test.todo`
留证据，LANY-6 已在产品侧按根因修复并把 6 条 todo 转为通过断言。

## 1. 历史 bug → 性质测试映射

| 历史修复（版本 / 提交线索） | 不变量（性质） | 测试文件 |
| --- | --- | --- |
| 脱敏规则补漏（1.2.1）／诊断包脱敏 | 敏感键值 / JSON / Cookie / Bearer 零泄漏；URL 查询白名单键零泄漏；`redactUrl` 保留无害参数 | `test/property-redact-invariants.test.js` |
| 模板逃逸目录、路径穿越（downloadPath 三道锁） | 最终文件名与目录段合法；`planDownloadDir` 永不逃出根目录；`isInside` 拒绝前缀碰撞 | `test/property-naming-invariants.test.js` |
| 同名歌曲互相覆盖（1.1.1，稳定 source-id 后缀） | 冲突后缀不改扩展名、不注入路径；不同歌曲得到不同名字 | `test/property-naming-invariants.test.js` |
| 删掉正在播的歌指针与声音一致（1.2.0）／拖拽换序（FR-F2） | `removeIndexTransition` / `shiftQueueIndex` 与数组实际变更模型一致 | `test/property-queue-invariants.test.js` |
| 已完成/失败任务不被晚到进度改回下载中（1.2.0） | 状态机转换表闭合、终态不可直接回 `downloading`、`cancelled` 吸收 | `test/property-queue-invariants.test.js` |
| 队列排序只动 pending | `queueMove` 不增删条目、不改非 pending 相对顺序、false 时零改动 | `test/property-queue-invariants.test.js` |
| SSRF：十进制/十六进制/八进制与前缀碰撞；IPv4-mapped / NAT64 / 6to4 | 私有 IPv4 任意编码都判内网；`normalizeHost` 幂等；`resolveHostSafe` fail-closed | `test/property-url-guard-invariants.test.js` |
| 文件名带 `#`/`?` 无法打开（1.1.1） | `fileUrlFromPath` 编码后 URL 不切出 hash/search，解码与原路径逐字一致 | `test/property-file-url-local-id.test.js` |
| 本地 id 去路径化（1.1.3） | `localTrackId` 恒为 `l+16hex`、无路径字符、与 `node:crypto` SHA-1 一致；迁移幂等且不改入参 | `test/property-file-url-local-id.test.js` |
| 首次并发云同步互相覆盖（1.1.3）／删除传播墓碑（1.2.0） | 墓碑归一化幂等、合并交换/结合/幂等；GC 只淘汰过期项 | `test/property-sync-merge-invariants.test.js` |
| 坏 id 修复确定性（P2-6 412 重试裂成两条） | `mergeSnapshotData` 与任一侧再合并保持稳定；输出 id 全部安全 | `test/property-sync-merge-invariants.test.js` |
| 出站泄漏（SECURITY.md §5） | `scrubOutbound` 剥净任意深度泄漏键、保留安全键、幂等；坏 JSON 洗成空串 | `test/property-outbound-contracts.test.js` |
| 异常字段污染下载队列（1.1.2） | `normalizeSong` / `normalizeTrackResult` 幂等、类型稳定、不改入参 | `test/property-outbound-contracts.test.js` |
| 历史排序注入面（白名单） | 任意输入落回白名单字面量且幂等 | `test/property-outbound-contracts.test.js` |
| 废弃偏好键清理 / 高版本快照原文件不变（1.2.0 / FR-D1） | `migratePrefs` / `migrateBackup` 任意脏输入不抛错、幂等、高版本跳过 | `test/property-data-migration.test.js` |
| 用户可勾选不参与换源的平台 | 归一化只产生非空去空白字符串；过滤保序、不动入参、空集合原引用返回 | `test/property-fallback-policy.test.js` |

## 2. 发现并已修复的反例（最小复现已转正为 `test/property-known-defects.test.js` 回归断言）

1. **`redactText` 键值形态不幂等**（文档明写「幂等」）—— 已修复：`RE_PAIR` 显式识别已脱敏值 `[redacted]`，二次脱敏保持不变。
   - 最小复现：`redactText('token=abc')` → `token=[redacted]`，再过一次 → `token=[redacted]]`，之后再每次多一个 `]`（`redactValue` 对字符串同样受影响）。
   - 根因判断：`RE_PAIR` 的值字符类排除了 `}`/`]`，第二次匹配只吃到 `[redacted` 的一半，替换后补回一个 `]`。
2. **URL 查询串里的 `pass` / `webdavPass` / `mcpToken` 泄漏** —— 已修复：查询键判定改为 `SENSITIVE_QUERY_KEYS ∪ isSensitiveKey`，与键值规则共用唯一判定。
   - 最小复现：`redactText('https://x/y?a=1&pass=SECRET&br=128')` 原样输出（`mcpToken` / `webdavPass` 同）。
   - 根因判断：查询白名单焊死在正则里，与 `isSensitiveKey` 漂移；随后 `RE_PAIR` 先把 `https:` 当作键值对吞掉整条 URL。
3. **URL 查询串的 `cookie` 参数触发 Cookie 头规则，吞掉后续参数（过度脱敏）** —— 已修复：头规则排除紧跟 `?`/`&` 的查询语境。
   - 最小复现：`redactText('https://x/y?a=1&cookie=SECRET&br=128')` → `https://x/y?a=1&cookie: [redacted]`，`br=128` 丢失。
4. **扩展名清洗后为空产出以点结尾的文件名** —— 已修复：清洗后的空扩展名回落 `mp3`。
   - 最小复现：`renderFileName('{title}', { title: 'x' }, '<')` → `x.`（Windows 非法）。
5. **目录段在 100 字符边界截断后可能以空格/点结尾** —— 已修复：截断后再执行一次尾随点/空格清理。
   - 最小复现：`renderPathSegments('{title}', { title: 'a'.repeat(99) + ' bbb' })[0]` 以空格结尾；`.repeat(99) + '.bbb'` 以点结尾（Windows 非法）。
6. **命名模板里的控制字符进入最终文件名** —— 已修复：`sanitizeFilename` 将 C0 控制符与 DEL 替换为 `_`。
   - 最小复现：`sanitizeFilename(renderFileName('{title}\nb', { title: 'x' }, 'mp3'))` → `x\nb.mp3`。

## 3. 未发现反例、已由性质钉住的不变量

- 队列指针模型：删项 / 换序后下标不越界且仍指同一对象（`queueNav`）。
- 状态机：`TRANSITIONS` 闭环、`cancelled` 吸收、`done/error` 不能一步回 `downloading`、历史 ≤10 条。
- 路径包含：`isInside` 拒绝前缀碰撞与父目录，`planDownloadDir` 对任意脏模板回落根目录。
- SSRF：`normalizeHost` 幂等且大小写/空白无关；各种私有 IPv4 编码均判内网并 fail-closed。
- 墓碑合并满足交换律/结合律/幂等；GC 幂等且只删过期项（未来时间戳保留）。
- 云同步合并再次与任一侧合并不漂移（覆盖 412 重试路径）。
- `scrubOutbound` 深度剥离与幂等；`__proto__` 以自有属性搬运且不污染原型。
- 迁移器对所有脏输入幂等且不改入参；高版本备份/偏好原样跳过。
- 历史排序白名单闭合；换源排除过滤保序且不改入参。

## 4. 仍待补齐的隐含不变量（后续线索）

- `src/utils/crossSourceAggregate.js`：分组守恒（每条输入恰好出现一次）、代表条目优先级。
- `src/main/ipc/register.js` 参数归一化：截断/类型钳制后的 id 幂等与白名单闭合。
- `src/utils/downloader.js` 并发闸与重试退避：并发上限不越界、取消后不再发起下一跳。
- `write_tags.py` 原子替换：失败时原文件哈希不变（已有故障注入测试，尚缺随机性质测试）。
