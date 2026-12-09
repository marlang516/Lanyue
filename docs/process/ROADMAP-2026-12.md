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

- [ ] **契约开放对象补字段级校验**：`src/shared/ipcContract.js` 中 `mcp-set-config.cfg`、`cloud-sync-config-set.cfg`、`update-id3-tags.tags`、`convert-audio.params` 等仍是 `t.shape({ fields: {} })` 自由形状；按域补 `fields` 运行时钳制，避免「统一参数钳制」对这些写通道偏浅。
- [ ] **完整 verify**：在装好依赖的环境跑 `npm ci && npm run verify`（lint + 双 typecheck + 全量 test + build + asar smoke），CI 绿后再发版。
- [ ] （可选纵深）登录分区 `session.webRequest.onBeforeRequest` 对 mainFrame 白名单兜底，与 `will-redirect` 形成双保险。
- [ ] （可选）`release.yml` 手动发版进一步校验 tag 的 peeled commit SHA 等于检出 `HEAD`；当前已由 checkout `ref` 钉 tag + 三方版本一致 + tag 存在性断言保证。

### P1 — 架构与质量债

- **主进程 / shared 类型化**：渲染层已 strict TS（`vue-tsc` 0 error），主进程与 shared 仍是 JSDoc `checkJs`。按 `ipc/` → `main/` → `utils/` 渐进迁 `.ts` 或收紧 JSDoc，优先 IPC 契约、下载队列、云同步、MCP 四个高风险域。
- **路径沙箱 TOCTOU 收口**：`approvedDirs` / `realpathContain` 的词法 + realpath 双闸已挡静态符号链接；校验与使用之间换链接的竞态是已知残余，彻底闭合需打开文件时用句柄复核（`fs.fstat` + 父目录句柄），属较大改造，单独立项。
- **依赖供应链**：继续烧减 `scripts/audit-allowlist.json` 豁免（能升的已用 `overrides` 升）；保持 `check:sdk-activity` 盯 `@neteasecloudmusicapienhanced/api` 停更；评估 `qq-music-api` 内置 express 树的隔离 / 替换；上游修复后及时回收 overrides。
- **测试体系**：`test/quarantine/` 契约测试归位；新安全闸口保持「纯函数 + 注入式 transport/时钟」单测，不触网、不靠 `sleep`。

### P2 — 播放与核心体验稳定化

近期 74 个提交大量集中在播放链路（无缝交叉、冷切 / wire 单源交接、换源记忆与手动换源、心动模式续播、桌面歌词与舞台投影、发现页榜单、频谱 / 微尘氛围层）。下一阶段以**稳定与一致性**为主：换源 / 续播 / 队列落盘的边界用例、设置项与 zh/en i18n 对齐、迷你窗 / 歌词窗 / 主窗三态同步回归，而非再叠大功能。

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
