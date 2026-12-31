# 安全策略

本文件说明揽乐（Lanyue）的安全边界、**已知未闭合项**以及漏洞报告方式。

---

## 一、报告漏洞

**请不要用公开 issue 报告安全问题。**

- 私密渠道：GitHub 仓库的 Security Advisory（`Security` 标签 → `Report a vulnerability`）
- 或直接联系作者：`https://github.com/marlang516/Lanyue`

请在报告里给出：

| 项 | 说明 |
|---|---|
| 复现步骤 | 尽量最小化 |
| 影响面 | 例如「渲染层任意 JS」「任意文件写」「凭据泄漏」 |
| 版本 | `设置 → 关于` 里的版本号 |
| 日志 | `设置 → 导出诊断包` 的产物（**已自动脱敏**，仍建议人工过一眼） |
| 发现的途径 | 源码阅读 / 模糊测试 / 实际触发 |

我们会在 7 天内给出初步回应（含是否受理、预计修复节奏）。

---

## 二、支持版本

| 版本 | 修复安全性问题 |
|---|---|
| 最新正式稳定版及同一补丁线（当前 `1.2.x`） | ✅ |
| 更早的次要版本（`1.1.x` 及更早） | ❌ 仅建议升级到最新稳定版 |

支持窗口收窄为「**最新一个正式稳定版 + 最近一个补丁线**」：只有该范围内的版本会收到安全修复，
更早版本不再回补（旧口径「1.0.36 及以后全部支持」已与实际维护能力不符，2026-12-25 收敛）。
预发布版（`X.Y.Z-beta.N`）不承诺安全修复，仅用于灰度验证。

---

## 三、当前安全边界（已落实）

以下都是有代码证据的既成事实，位置写出来是为了让报告者能自行核对：

| 面 | 现状 | 位置 |
|---|---|---|
| 渲染层隔离 | `nodeIntegration: false` + `contextIsolation: true`，四处窗口全部一致；二级窗口（迷你播放器 / 桌面歌词）额外禁止一切导航与新开窗 | `src/main/index.js`、`src/main/ipc/window.js`、`src/main/loginWindow.js` |
| 桥接暴露面 | preload 只暴露契约派生出的通道；未授权通道调用只记日志不放行 | `src/main/preload.js`、`src/main/preload-secondary.js` |
| IPC 契约 | 通道必须在 `ipcContract` 登记，主进程入口统一做参数钳制，未声明即启动抛错 | `src/shared/ipcContract.js`、`src/main/ipc/register.js` |
| SSRF | 统一 URL 守卫：IP 编码归一化（十进制/十六进制/八进制）、IPv4-mapped IPv6、NAT64、DNS rebinding pinning、重定向逐跳复检、拒绝 https→http 降级、跨 host 剥离 Cookie/Authorization | `src/utils/urlGuard.js`、`src/api/request.js` |
| 路径沙箱 | 双闸：词法快筛 + `realpath` 复核；无法验证时 **fail-closed**（判否而非放行）；junction 经 `readlinkSync` 逐段解析 | `src/main/approvedDirs.js` |
| 凭据存储 | 三态模型：可用则 DPAPI（Windows `safeStorage`）加密；**系统加密不可用时拒绝写入**，绝不静默明文落盘 | `src/utils/secretStore.js` |
| AI 调用面（外部 Agent） | MCP 仅监听 `127.0.0.1`，Bearer 令牌 `timingSafeEqual` 比较，Origin 白名单只放行回环，请求体 1 MiB 上限，令牌桶限流（429 + `Retry-After`），工具白名单排除凭据/文件写入/设置/更新安装与破坏性动作，调用留审计，MCP 服务默认关闭 | `src/main/mcp/`、`src/main/ipc/mcp.js` |
| XSS | 渲染层改为 Vue 3 后，远端数据只经组件绑定进 DOM，模板插值与属性绑定默认转义；全仓无 `v-html` / `innerHTML` 手拼 HTML | `src/renderer/app/`（Vue 模板默认转义） |
| 日志脱敏 | 落盘前统一过一遍：URL 敏感查询参数、Cookie/Authorization/token 形态 | `src/utils/redact.js`、`src/utils/logger.js` |
| 供应链 | `npm audit --omit=dev --audit-level=high` 进 CI；`overrides` 锁上游脆弱子依赖；打包时剔除已验证的死依赖链 | `.github/workflows/ci.yml`、`package.json`、`build/config.cjs` |

---

## 四、已知未闭合项（我们知情，且有缓解措施）

诚实列出来，因为「不知道」比「知道但没修」更危险。

### 1. Windows 代码签名未启用 —— 自动更新的信任根尚未收敛

- 现状：安装包**未做代码签名**，产物 `app-update.yml` 不含 `publisherName`，
  因此 `verifyUpdateCodeSignature` 这个开关不产生实际约束。
- 缓解：第三方镜像兜底已做成 **fail-closed** —— 检测到无 `publisherName` 就直接拒绝切换
  feed 并向用户说明原因，宁可更新失败也不静默安装来路不明的安装包。
- 状态（2026-12-04 决策）：**本项目不采购代码签名证书**。证书审批周期长、
  成本与收益不匹配，故不作为待办。⇒ `publisherName` 不会出现，
  上面那个开关将长期不产生实际约束 —— 这是**已知且已接受**的状态，不是待修缺陷。
- 设置页常驻提示「当前更新包未启用安装包签名校验，请仅从官方渠道获取」。
- 补充来源证明（2026-12-24，不替代 Authenticode 证书）：Release workflow 在打包后自动核对
  `latest.yml` 的 `sha512`/`size` 与实际安装包字节（不一致即失败），生成 `SHA256SUMS.txt`
  随 Release 发布，并用 GitHub Artifact Attestations（`actions/attest-build-provenance`，
  钉 commit SHA）为 `.exe` 生成 SLSA 来源证明。用户可用 `gh attestation verify <安装包.exe>
  -R marlang516/Lanyue` 验证产物确由官方仓库某 commit 构建；这**不会**消除 Windows SmartScreen。
- CI 供应链检查：`codeql.yml`（CodeQL 静态扫描，每周定期 + PR/push）与 `audit:deps`
  （每次 PR/push 扫全量运行时依赖树，按 `audit-allowlist.json` 精确 advisory 区间复核豁免）
  配合运行；不启用 GitHub 原生 dependency-review-action，因其依赖后台 Dependency graph 开关且
  不支持本仓的区间化豁免判据（一刀切误报反而训练绕过）。

### 2. 本地 API 依赖上游第三方 SDK

- `@neteasecloudmusicapienhanced/api` / `qq-music-api` 为第三方维护，其安全性不在本项目控制范围内。
  网易云侧已于 2026-11-12 从停更删库的原包换装到该活跃维护 fork（ADR-20261017-01 方案 C），
  10 个消费方法的方法模块与老包逐字节相同，换装不改变调用契约。
- 缓解：`overrides` 锁定其脆弱子依赖；打包剔除已验证从不被加载的死依赖链；
  审计门禁（见下）对未豁免的 high/critical 仍然红灯。

### 3. 依赖漏洞的显式豁免清单

`npm audit` 会把「lock 里有漏洞」与「这份代码会被执行」混为一谈，而这两类情况的正确
处理方式相反：不可达的包升级它没有收益（只把发版永久堵死），可达但上游锁死的包则
根本修不了。因此审计门禁改为 `scripts/audit-gate.cjs`：读 `scripts/audit-allowlist.json`
的显式豁免，**剩余的 high/critical 仍然阻断**。

豁免分四组，每条都带理由与核查日期（缺任一字段门禁直接失败 —— 豁免必须是可复核的
判断，不是黑名单）。分组即攻击面层级，从严到宽：**不在产物 → 在产物但模块不被加载
→ 模块被 require 但 HTML 解析入口不可达 → 被 require 但 HTTP 监听分支不可达**：

| 分组 | 包 | 依据 |
| --- | --- | --- |
| `unreachable_excluded` | `jade` `constantinople` `uglify-js` `transformers` `clean-css` | 运行时插桩与源码静态引用（`scripts/check-dead-deps.cjs` 的判据）均未命中，且 `build/config.cjs` 已把它们排除出 asar —— 不在发布产物里 |
| `unreachable_but_packaged` | `useragent` | 同上判据未命中；差别是会打进产物，故单列以示区分 |
| `upstream_locked_parser_unused` | `@neteasecloudmusicapienhanced/api` `cheerio` `cheerio-select` `css-select` `domutils` `htmlparser2` `jsdom` `parse5` `parse5-htmlparser2-tree-adapter` | 增强包根包的 high 为纯继承条目（`audit.via` 只有 `jsdom`，自身无独立 advisory；lock 里它声明 `jsdom@^24.1.3`，唯一触达 jsdom 的入口仍是未被调用的 `register_checktoken_v2`），由同组判据一并复核。其余为 2026-12-24 新披露（2026-12-30 复评）的 HTML 解析器 DoS advisory（深嵌套二次复杂度/栈溢出、低代理对错误配对）。模块随上游 SDK 启动被 require，但解析入口不可达：QQ 侧只有 `album '/'`、`recommend '/daily'/'/banner'`、`singer '/desc'` 调 `cheerio.load`，本项目 `safeQQApi` 只调 JSON 路由且无动态参数；网易云侧仅 `register_checktoken_v2` 用 JSDOM 且 HTML 为硬编码常量，本项目不调该方法。不强行跨大版本 overrides（`parse5@8`/`domutils@4`/`css-what@8` 均为纯 ESM）。**机器判据：`test/html-parser-reachability.test.js` 每次 CI 离线复核调用路由 handler 函数体与 `ncm.*` 消费方法集，漂移即红** |
| `upstream_locked_server_never_launched` | `express` `body-parser` `path-to-regexp` | **漏洞版本与实际加载版本是两棵不同的树**（2026-11-12 运行时插桩实测）：报 high 的 express 4.16.4 / body-parser 1.18.3 / path-to-regexp 0.1.7 来自 `qq-music-api` 内置树，其入口加载时**零命中**；express 4.22.3 / body-parser 1.20.9 / path-to-regexp 0.1.13 来自 `unblockmusic-utils`，只在 SDK `server.js:348` 的路由回调里被 require，而该 server 从未启动。真正被加载的是 express 5.3.0 / body-parser 2.4.0 / path-to-regexp 8.4.2（SDK main.js 末尾无条件 `require('./server')` 拉入），三者均无 advisory。全仓唯一的 `createServer+listen` 在 `mcpServer.js`，本项目消费面只有 SDK 的 10 个纯数据方法 —— HTTP 监听分支从未执行，攻击面收敛到「供应链投毒」而非「HTTP 请求解析」。**该组理由由 `npm run check:attack-surface` 每次机器复核**（ADR-20261017-01 方案 A，2026-10-17 落地），四条判据不再满足时 CI 必红 |

配套约束：

- 能安全升级的已经升了（`overrides`：`proxy-addr@^2.0.8`、`moment@^2.31.0`、`qs@^6.16.0`、
  `node-forge@^1.5.0`、`get-uri@^6.0.6`、`js-yaml@^4.3.3`、`ws@^8.23.2` —— 同大版本或 patch 级），升级后全量单测与
  `check:dead-deps` 均通过。2026-12-30：`node-forge` 从 1.4.4 再升 1.5.0（新披露
  advisory 覆盖 `<=1.4.6`），`get-uri` 6.0.6 拉入修复版 `basic-ftp@6.2.8` —— 原
  `upstream_locked` 组的 PAC 代理链因此出清、该组移除（「能修的就修，不靠豁免」）。
  2026-12-31：`js-yaml` 4.3.2 → 4.3.3（GHSA-2xrw-5p2q-h55j，`<4.3.3` 资源耗尽）、
  `ws` 8.23.1 → 8.23.4（GHSA-rx28-c24h-x234 / GHSA-w7p6-25gg-jppr，`<8.23.2` DoS）均经
  `overrides` 同大版本升级出清。
- 豁免清单里若有条目**当前已无对应漏洞**，门禁会报错要求移除 —— 豁免不得只增不减，
  否则它会变成掩盖新问题的集合。
- `unreachable_*` 的依据是可达性判据，与 `check:dead-deps` 配套：任何人把这些包加回
  运行路径，那条检查会红。
- `upstream_locked_server_never_launched` 的依据是攻击面判据，与 `check:attack-surface`
  配套（已串进 verify 链与 CI）：根包被直接消费、消费面扩散、listen 门被打破或打包
  前提被破坏 —— 任一判据失败，CI 必红，豁免理由当轮重评。
- 复核触发点：`@neteasecloudmusicapienhanced/api` 发布新版本时重新评估
  `upstream_locked_parser_unused` 与 `upstream_locked_server_never_launched` 两组；
  express 5.x 出现新 advisory、`qq-music-api` 入口开始加载 server、或本项目启用 PAC 代理 /
  启动 SDK server 时同样必须重评（换装后新增的触发条件，2026-11-12）。
- 停更预警：`npm run check:sdk-activity` 查增强包在 registry 的最近发布时间，超过
  180 天发 `::warning::`。**只 warn 不阻断**（停更不等于有漏洞），且必须触网，
  所以挂在 CI 与发版流水线的独立步骤，不进离线的 `verify` 链
  （`test/verify-chain.test.js` 守着这条分工）。老包之死正是无声停更：
  版本号永远停在最后一版，`npm outdated` 永远不会报它。

残余风险：豁免的解析链（`jsdom/parse5`、cheerio 系）是**打进产物**的真实代码，其漏洞
并未消除，只是解析入口当前不可达（由 `test/html-parser-reachability.test.js` 每次 CI
复核）。已确认的实际缓解面：出网请求统一过 `utils/urlGuard.js` 的
SSRF 校验（scheme/userinfo/DNS 全记录/内网 IP 判定），且不可达的模板引擎链已
从产物中移除。

### 4. 本地服务的频率限制（已闭合，但风险没有消除）

- 现状：MCP 传输层有令牌桶（默认突发 `capacity 120`、稳态 `refillPerSec 30`/秒），
  超限返回 **429 + `Retry-After`**；批量 JSON-RPC 按条数扣令牌（整批令牌不足则整批
  429、不执行其中任何一条），单批最多 20 条，超出直接返回 -32600。
- 计量口径：只有**通过鉴权与 Origin 校验**的请求才吃桶。否则任何本机进程都能拿垃圾
  请求把合法 Agent 饿死——那等于把「无速率限制」换成「拒绝服务」。
- 这不是风险消除：令牌仍存在本机可读的加密存储里，绑定回环只挡得住局域网，
  拿到令牌的进程依然能调用白名单内的工具。限流只是把「一个写坏的客户端刷满磁盘 /
  刷爆下载队列」降级为「短时不可用」。
- 位置：`src/main/mcp/mcpServer.js`，行为钉在 `test/mcp-rate-limit.test.js`（注入时钟，不靠 sleep）。

### 5. 本地服务调用审计

Agent 通过 MCP 做的每一次 `tools/call` 都写一条审计：`userData/mcp-audit.json`，
滚动保留最近 **200** 条，设置页可查看与清空。

- 记什么：工具名、来源、耗时、成败、错误摘要，以及检索词类参数的**截断摘要**（60 字）。
- 不记什么：密钥 / 令牌 / Cookie / 密码 / session 一类参数**只留键名，值不落盘**
  （判定规则见 `auditStore.js` 的 `isSensitiveArg`，按驼峰与下划线拆词后整词匹配，
  因此 `keyword` 不会被误伤、`accessToken` 一定会被拦下）。
- 边界：审计文件不进 WebDAV 快照、不进导出备份；写入是 fire-and-forget，写盘失败只记
  警告，绝不拖慢或阻塞 Agent 的响应。
- 位置：`src/main/mcp/auditStore.js`、`src/main/ipc/mcp.js`，端到端链路在 `test/mcp-e2e.test.js`。

## 五、应用自身的数据边界

- 平台 Cookie 用系统加密存储在 `userData` 下，**不进 WebDAV 快照、不进导出备份**
- WebDAV 密码与 MCP 令牌同样加密；日志落盘前脱敏
- WebDAV 快照只含歌单 / 下载模板 / 下载历史，不含目录等本机设置，也不含 MCP 调用审计
- 导出诊断包前会对偏好值再做一次脱敏（凭据类键一律剔除）
- 崩溃转储**只落本机**：`crashReporter` 以空 `submitURL` + `uploadToServer: false` 启动，
  转储写 `userData/CrashDumps`，**不上传任何服务器**；诊断包只列文件名/大小/时间与
  「上次是否非正常退出」的计数，不含转储内容与绝对路径（`src/main/crash.js`、
  `src/main/sessionMarker.js`，守卫 `test/crash-privacy-guard.test.js`）
- 符号化用的 sourcemap 只在发版构建时产出（`LANYUE_SOURCEMAP=1`），由
  `scripts/collect-sourcemaps.cjs` 移出 `dist` 并作为 CI 私有 artifact 保留 30 天；
  `build/config.cjs` 另有 `!**/*.map` 兜底，安装包与 Release 资产都不含映射文件
- 本机曲目的 id 曾等于它的绝对路径。2026-11-12 起这一类已堵上：本地曲目 id 改为路径哈希
  （`src/shared/localTrackId.mjs`，id = 'l' + SHA-1(filePath) 前 16 位 hex），收藏折叠、
  m3u 导入、跨源聚合三处统一产哈希 id；存量旧形状在读出边界迁移（歌单
  `_loadPlaylists`、队列恢复 `sanitizeSavedQueue`、WebDAV 合并 `syncMerge` 两侧），
  键值里不再出现绝对路径。`filePath` 本身仍留在条目里（播放必需）。
  边界钉在 `test/local-track-id.test.js` 与 `test/local-track-id-ipc.test.js`。

---

## 六、用户自查清单

1. 只从官方渠道获取安装包（项目主页 Releases），不要用第三方镜像的安装包
2. 若启用了 MCP，记住它是一个**本机 HTTP 服务**；不用时在设置里关掉
3. 分享日志或诊断包前扫一眼：虽然已脱敏，但你的歌名/路径仍属于个人信息
4. 升级前看 `CHANGELOG.md` 的「安全」小节

**一句话给改这块代码的人**：外部 Agent 拿到的是本机工具的原始返回值，唯一的闸是
工具白名单与契约参数钳制。新增工具时先想清楚它属不属于破坏性（`risk` 字段是唯一的判据来源）——
破坏性工具不进 Agent 的面；只读工具的返回值里可以带本机路径（如 `filePath`），但别把凭据类键名放进去。