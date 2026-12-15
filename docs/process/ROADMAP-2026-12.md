# 揽乐 Lanyue 下阶段迭代规划（2026-12）

> 基线：`main` @ `d8b6204`（v1.2.0 开发线，本地从 `54944d8` 快进 74 个提交 / 720 文件）。
> 本文记录 2026-12-09 基于最新代码的独立安全复审、两轮修复，以及剩余规划。复审结论来自逐文件阅读与项目自带测试/CI，而非仅采信 `SECURITY.md`。

## 一、本轮已落地（2026-12-09）

### 安全修复

1. **WebDAV 出网 SSRF / 元数据缺口（旧报告高危的可利用部分）**
   - `src/utils/urlGuard.js` 新增用户自配端点策略 `resolveUserEndpointSafe` / `isForbiddenEndpointIP` / `isLoopbackHost`：放行回环、RFC1918、ULA、CGNAT 与公网（保住 NAS / Tailscale / 自建用法），硬拦云元数据与保留段（`169.254/16`、`0/8`、`224/4`、`240/4`、阿里云 `100.100.100.200`、AWS IPv6 `fd00:ec2::254`、链路本地 v6）；域名 DNS 解析全部 A/AAAA 并经 `makePinnedLookup` 固定连接 IP，闭合 rebinding。
   - `src/utils/webdav.js`：真实传输 `defaultTransport` 先过闸再固定 IP；拒绝 URL 内嵌 `user:pass@`；回环判定改为真实 `127/8`、`::1`、`localhost`（去掉词法 `*.localhost` 后缀放行）；元数据 / 保留地址即使 `allowInsecure` 也拒绝。

2. **WebDAV 明文凭据改为主进程原生授权（P0-1，渲染层布尔不再能自批）**
   - 新增纯决策模块 `src/main/webdavGrants.js`（`evaluateHttpAuthz` / `createGrantRegistry` / `GRANT_PREF_KEY`），不依赖 electron / prefs，可离线单测。
   - `src/main/ipc/cloudSync.js` 的 `cloud-sync-now`：非回环 http 带凭据且 origin 未授权时，调主进程原生确认框（`src/main/ipc/index.js` 注入 `confirmInsecureHttp`，默认焦点在「取消」，Esc/回车不误放行）；批准才写入主进程独占登记 `webdavInsecureGrants` 并放行本次同步；拒绝或无确认端口一律 fail-closed。
   - 授权登记键**不**进 `set-pref` 白名单（渲染层无法读写），也**不**进备份 / WebDAV 导出（`NONPORTABLE_PREF_KEYS`）。渲染层自批的 `allowInsecure` 不再是授权依据。

3. **登录窗 30x 重定向与窗口沙箱**
   - `src/main/loginWindow.js` 补 `will-redirect`，主框架跳转复用 `hostAllowed` 逐跳复核，越域 `preventDefault`（子框架不拦，避免误伤登录页 iframe）。
   - 登录窗、迷你播放器、桌面歌词窗显式 `sandbox: true`（与主窗一致；二级 preload 本就是 argv 注入的沙箱形态）。

4. **文档 / 注释漂移**：`src/main/mcp/tools.js` 更正「路径一律不进 Agent」的过时表述（下载模板 path 限批准根、非文件内容 I/O，属受控可逆写）；`SECURITY.md` MCP 批量限流改为「按条数扣令牌 + 单批 20 上限」的现状。

### 发版工程（P0-2）

- `.github/workflows/release.yml`：4 处 `actions/checkout` 的 `ref` 全部钉到 tag —— `workflow_dispatch` 用输入 tag、tag 推送用 `github.ref`，手动发版不再误构建默认分支 `main`；`verify-version` 增加远端 tag 存在性显式断言。

### 测试与验证

- 新增 `test/webdav-grants.test.js`；扩充 `test/webdav.test.js`（URL userinfo 拒绝、元数据 / 保留地址带凭据 + 授权仍拒、局域网 / CGNAT / 回环不误伤）。
- 纯模块 `node --test test/webdav.test.js test/urlGuard.test.js test/webdav-grants.test.js` → **50/50 通过**（Node v24.15.0）；改动文件 `node --check` 全过。
- **未在本机跑**：依赖 electron 的集成测试（如 `test/cloud-sync-prefs.test.js`），因本机未 `npm ci`，`require('electron')` 在加载阶段即失败，属环境缺依赖而非代码问题；以 CI（windows-latest + 全量依赖）与 `npm run verify` 为准。

---

## 二、剩余规划

### P0 — 安全收尾与发版卫生

- [x] **契约开放对象补字段级校验**：`mcp-set-config.cfg`（enabled/port/rotateToken）、`cloud-sync-config-set.cfg`（url/user/pass/allowInsecure）、`update-id3-tags.tags`（title/artist/album/year/genre）已在 `src/shared/ipcContract.js` 补字段级 shape，白名单外字段 / 类型不符在进 handler 前拒绝，回归见 `test/ipc-contract.test.js`（2026-12-09，全量 2459/2459 通过）。`convert-audio.params` 在当前契约与 handler 中已不存在（随旧层移除或改名），无需处理；`proxy-play` 的取流 options 与 `aggregate-cross-source` 的只读 opts 维持开放 shape。
- [x] **完整 verify（本地）**：依赖已装（npm ci），`npm run verify` 全链 exit 0 —— lint + 全量 2459 test + dead-deps + attack-surface + icons + build + smoke:asar；另跑完整 electron-builder 打包（nsis + portable，`--publish never`）后 `smoke:asar` 14/14 通过（2026-12-09）。**远端 / 人工待办**：push 后以 CI 绿为准；正式发版走 release.yml 出草稿 Release，人工确认后再 publish。
- [x] （可选纵深）登录分区 `session.webRequest.onBeforeRequest` 对 mainFrame 白名单兜底，与 `will-redirect` 形成双保险（2026-12-09）：复用同一 `hostAllowed`，仅 mainFrame 生效、`about:blank` 放行，按 partition 会话 WeakSet 去重，防同一登录窗重复打开叠加监听器；回归 `test/login-window-protocol.test.js`。
- [x] （可选）`release.yml` 校验 tag 的 peeled commit SHA 等于检出 `HEAD`（2026-12-09）：verify-version 在 tag 存在性断言后用 `git rev-parse "$TAG^{commit}"` 与 `git rev-parse HEAD` 比对，annotated / 轻量 tag 统一剥皮；在 checkout `ref` 钉 tag + 三方版本一致 + tag 存在性断言之外再加一道。

### P1 — 架构与质量债

- **主进程 / shared 类型化**：渲染层已 strict TS（`vue-tsc` 0 error），主进程与 shared 仍是 JSDoc `checkJs`。按 `ipc/` → `main/` → `utils/` 渐进迁 `.ts` 或收紧 JSDoc，优先 IPC 契约、下载队列、云同步、MCP 四个高风险域。已做（2026-12-15，类型尾巴，不是整域迁 `.ts`）：`bridge.gen.d.ts` 的 `updateId3Tags` 按 `scripts/gen-bridge-types.js` 重生，不再是开放 `Record`，与契约字段 title / artist / album / year / genre 一致，回归在 `test/ipc-contract.test.js`。`src/shared/ipcContract.js` 的 `CHANNELS` 用 satisfies 保住通道名字面量；`register.js` 的 `handle` / `on` / `getInvokeHandler` 只接受对应方向的通道名，不再是任意字符串。`tsc` 与 `vue-tsc` 0 error，全量 2661/2661 通过。下载队列、云同步、MCP 的渐进迁 `.ts` 仍未做。
- **路径沙箱 TOCTOU 收口**：`approvedDirs` / `realpathContain` 的词法 + realpath 双闸已挡静态符号链接；校验与使用之间换链接的竞态是已知残余，彻底闭合需打开文件时用句柄复核（`fs.fstat` + 父目录句柄），属较大改造，单独立项。
- **依赖供应链**：继续烧减 `scripts/audit-allowlist.json` 豁免（能升的已用 `overrides` 升）；保持 `check:sdk-activity` 盯 `@neteasecloudmusicapienhanced/api` 停更；评估 `qq-music-api` 内置 express 树的隔离 / 替换；上游修复后及时回收 overrides。
- **测试体系**：`test/quarantine/contract.test.js` 的离线契约断言已由 `test/platform-contract.test.js`（主套件，加载插件 + 冻结 CORS/派生）覆盖；其独有的 `search`/`getUrl` 真实调用会走 netease SDK / bilibili cid 等非 `src/api/request` 通道（`mockRequest` 桩不住、实测仍真出网约 15s），不适合进门禁，保留为隔离区手动巡检（2026-12-12 复核）。新安全闸口保持「纯函数 + 注入式 transport/时钟」单测，不触网、不靠 `sleep`。

### P2 — 播放与核心体验稳定化

近期 74 个提交大量集中在播放链路（无缝交叉、冷切 / wire 单源交接、换源记忆与手动换源、心动模式续播、桌面歌词与舞台投影、发现页榜单、频谱 / 微尘氛围层）。下一阶段以**稳定与一致性**为主：换源 / 续播 / 队列落盘的边界用例、设置项与 zh/en i18n 对齐、迷你窗 / 歌词窗 / 主窗三态同步回归，而非再叠大功能。

已做（2026-12-15，仍不叠功能）：

- **换源 / 续播 / 队列落盘**：换源记忆写到队列里每一份同一首歌（以前只改第一份）；续播优先级钉成「记忆源 → 本源（本源有 Cookie 或记忆源被禁用 / 被避开时跳过记忆）→ 本地文件」，断点键仍是队列里的原曲，本地命中不写成下次的换源记忆；播放队列落盘只留防抖窗口里的最新一份，`data:` 封面丢掉，坏行不再让整次保存失败，非法下标 / 进度按 -1 / 0 写入，损坏或空文件不恢复。回归：`test/alt-source-persist.test.js`、`test/playback-resume-priority.test.js`、`test/play-queue-persist.test.js`。
- **设置 zh/en**：英文「新建模板」不再显示成 `NewTemplate`。`test/toast-i18n.test.js` 挡住设置项英文再粘成标识符。
- **三窗**：暂停、换曲、清空后，迷你窗和桌面歌词（含舞台）跟主窗的播放态、当前曲、进度一致；没有当前曲时迷你窗清掉标题和歌手，不再留着上一首。回归：`test/player-output-sync.test.js`。

### P3 — 产品方向（需维护者决策）

- **Agent 定位**：应用内 AI 助手已整体移除，仅剩默认关闭、仅回环 + 令牌的外部 MCP（只读 + 可逆写，无删除 / 凭据 / 设置 / 更新通道）。需明确它是高级用户 power-toy 还是继续投入；若继续投入，原生授权与调用审计是前置（本轮 WebDAV 授权登记已打底）。
- **音源与同步**：8 音源 + WebDAV 多端合并 + SQLite 下载历史已成熟；后续重点是源健康 / 换源策略与同步冲突的可解释性，而非加新源（Audiomack 已移除）。
- **代码签名**：2026-12-04 已决定不采购证书，作为已知接受风险（见 `SECURITY.md` 第四节）；若未来取得证书，`release.yml` / `build/config.cjs` 的 `publisherName` 与第三方镜像 fail-closed 闸门将自动生效，届时再开放镜像。

---

## 三、验证命令

```bash
# 纯模块（无需 electron / 网络）
node --test test/webdav.test.js test/urlGuard.test.js test/webdav-grants.test.js

# 全量（需先 npm ci；含 electron 依赖的集成测试与构建 / asar 冒烟）
npm run verify
```

---

## 四、前端复审追加（2026-12-09）

复审范围：`src/renderer` 73 文件（Vue3+TS 新渲染层 + 迷你播放器 / 桌面歌词两个原生窗）+ `preload.js` / `preload-secondary.js` 桥。结论：无高危 XSS / RCE / 凭据泄漏 / 越权 IPC；问题集中在纵深防御一致性、播放大 store 可维护性与类型覆盖盲区。

### 已修复

- **`bridge.invoke` 与 `call` 对齐深拆**（`src/renderer/app/core/bridge.ts`）：直连通道（`mcp-*` 等）原先不经过 `cloneForIpc`，把 Vue reactive 代理传给 `ipcRenderer.invoke` 有 DataCloneError 脚枪；现 mock 与真实 `ipcRenderer` 两分支都走同一条 reactive→纯对象深拆。回归测试 `test/bridge-invoke-clone.test.js`（mock / ipcRenderer 两分支 + 嵌套代理）。

### P2 — 二级窗 CSP 外置（需手动 QA，勿盲改）

现状：`mini-player.html` / `desktop-lyric.html` 的 CSP 已去掉 `script-src` 的 `unsafe-inline`，改为 sha256 哈希放行内联脚本（852b899 P4），`onclick=` 已改为 `data-action`。内联脚本仍留在 HTML 里，只是靠哈希放行；`style-src` 仍含 `unsafe-inline`，待收。当前**无可达注入点**：远端标题 / 艺术家 / 歌词 / 逐字歌词 / 时间 / 音质全部 `textContent` + `createElement('span')`，`innerHTML` 仅两处静态 SVG 常量，控制通道名固定、封面受 `img-src http(s)/data:` 限制。故仅纵深防御，非现存漏洞。

约束：两窗刻意内联成单文件、不走 Vite、`file://` 不加载模块；`scripts/postbuild.js` 在构建时把 `coverParticles.js` / `spectrumAtmosphere.js` 剥 `export` 包 IIFE 注入 desktop-lyric 的 `/*__*_RUNTIME__*/` 标记，且 postbuild 不拷贝 renderer 侧 `.js`。

稳妥步骤（单独 PR + 真机点测透明 / 鼠标穿透 / 舞台投影 / 锁定 / 微尘 / 频谱）：

1. mini-player：内联脚本与 4 个 `onclick=` 外移到 `mini-player.js`（改 `data-act` + 事件委托 / `addEventListener`），postbuild 增加“同名伴生 `.js` 拷贝”，CSP 改 `script-src 'self'`。
2. desktop-lyric：主逻辑外移为 `.js`，并让 postbuild 把两段 runtime 注入该 `.js`（或拷贝产物）而非 HTML 标记，再收 CSP。
3. 验证：`npm run build` + `csp-stream-scheme` / `navigation-guard` / `desktop-stage` / `cover-particles` / `stage-spectrum` / `main-hardening` 测试，打包后手动冒烟两窗。

### P1/P2 — `player.ts` 播放状态机收敛（架构，非现存 bug）

`src/renderer/app/stores/player.ts` 约 1909 行，仍持有音频元素池归属、取流竞态（`_reqSeq`）和按元素身份过滤的事件监听。冷切、交接、交叉不再各写各的模块级封印：`core/playbackPhase` 是同一台显式状态机，相位为 idle / loading / cold / handoff / crossfade（优先级 handoff > crossfade > cold > loading > idle）。会话字段仍由 `coldSwitch` / `handoffSeal` / `crossfadeHold` 保管，状态机只负责事件与相位。loading 不另写一份，只读界面上的 `player.loading`；冷切盖住它。交接可以压在未收口的冷切上，开始交叉也不清冷切（调用方先 `cancelPendingPlay`）。自动连播改问 `blocksAutoAdvance()`：这三态挡住，单独 loading 不挡。正确性由 node 测试（playback-phase / player-cold-cut / crossfade / handoff / queue-pause / playback-resume / heartbeat-refill / alt-source 等）全绿兜底。已做（增量）：“元素归属与回收”已抽为独立模块（4b936e7），“正在打开的元素”已抽成 `core/openingSlot`（3c40ca6），冷切 / 换源封印已收敛为显式状态对象（5b97de3），单源交接封印已抽成 `core/handoffSeal`（6b21403），交叉会话已抽成 `core/crossfadeHold`（6b21403），三套封印加上 loading 已收成 `core/playbackPhase`（94d3a9d、dfaeff7、441b324、65ac3ad）。`openingSlot` 已收进同一台状态机，不另占相位；出声事件（timeupdate / play / pause / ended / error）改走相位上的一张转移表，监听不再按元素身份分支（c50d618）。听感与原先的判断顺序一致：交接盖住一切，交叉的进来一路在中点后接管进度，冷切期间当前曲 ended 只记不跳，单独 loading 不挡自动切歌、ended 照样前进。正确性由 `playback-phase` / `playback-route` 加上原有的冷切、交接、交叉播放测试兜底。旧引擎 `crossfadeTo` 继续返回 null，生产交叉不迁回去。

### P3 — 类型覆盖盲区

`src/renderer/app/core/lyricMotion.js`、`spectrumAtmosphere.js`、`coverParticles.js` 仍为 `.js`；两个原生窗内联 JS 在 vue-tsc / checkJs 之外。方向：给三个 `.js` 开 JSDoc / checkJs 或转 `.ts`；桌面歌词的纯逻辑（`desktopTrackSignature`、二分 `locate`、舞台时钟、频谱 / 微尘 packet 判定）随 CSP 外置一并抽成可单测模块。

已做（2026-12-15）：三个 `.js` 无需改扩展名。它们已在 `tsconfig.renderer.json` 的 `include` 里，`checkJs` 与 `strict` 开着，JSDoc 已写全；`vue-tsc` 的文件列表包含这三个文件，本轮 `tsc` 与 `vue-tsc` 均为 0 error。改成 `.ts` 会牵动带 `.js` 后缀的 import，以及 postbuild 对微尘 / 频谱剥 `export` 再注入桌面窗，并不能多盖住一段现在没检查的代码。

桌面歌词的纯判定已抽到 `src/renderer/app/core/desktopLyricInline.js`（回归 `test/desktop-lyric-inline.test.js`）。轨签名和二分行号继续用 `lyricMotion` 里已有的 `desktopTrackSignature` / `activeLineIndex`，不另写一份；新模块补的是内联 `locate` 在定位之后重画还是只点亮逐字、舞台时钟从锚点外推、频谱抽样绕开歌词时钟、微尘包不跟着抽样走。`desktop-lyric.html` 与 CSP 哈希未改，内联拷贝还在，外置脚本留到上面的 P2。
