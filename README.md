# 揽乐 Lanyue

> 原名 MusicDL / 音乐下载器（v1.0.31 及更早的发布仍使用旧名）。

揽乐是一款面向桌面的多平台音乐下载与播放应用。它聚合 **网易云音乐、QQ 音乐、哔哩哔哩、酷狗音乐、酷我音乐、咪咕音乐、汽水音乐、5sing** 共 8 个音源，在一个界面里完成搜索、试听、下载、歌词、歌单管理与多设备同步。

| | |
|---|---|
| 运行平台 | Windows 桌面（正式发布）；Linux / macOS 仅有未发布的验证产物 |
| 技术栈 | Electron + Vue 3 + TypeScript |
| 许可 | MIT |

## 功能

### 搜索与发现

- 8 源聚合搜索，保留搜索历史
- 首页推荐、排行榜、歌手 / 专辑 / 歌单浏览
- 粘贴分享链接即可识别曲目

### 下载与队列

- 标准 / 高品质 / 无损三档音质（取决于平台授权），支持全局音质策略
- 自动写入 ID3 元数据（标题、艺术家、专辑、封面、歌词），歌词另存 LRC 旁文件
- 下载队列：全局与分平台并发控制、断点续传、重启后恢复、终态即时落盘
- 智能换源：取流失败时自动跨源换源，换源前做 Range 预检并按源健康度排序

### 播放

- 内置播放器：歌词滚动、逐字歌词（酷狗 KRC）、桌面歌词、迷你播放器
- 歌词自定义：设置 → 播放 可调歌词字号与字体（全屏歌词与桌面歌词共用）；桌面歌词支持单行 / 双行 / 滚动三种版式，窗口高度随版式自适应
- 心动模式：队列播完后，按当前歌曲与红心歌单续播相似歌曲
- 切歌默认硬切；可选单源交接（下一首静音预热，切过去时只留一首出声）与播放条一键换源

### 曲库与同步

- 本地曲库索引、用户歌单与红心收藏
- 数据备份与诊断：设置 → 高级 支持 JSON 导入 / 导出，以及一键导出自动脱敏的诊断包
- 下载历史：基于 `node:sqlite` 的零原生依赖 SQLite

### 扩展与集成

- 本机 MCP 服务（Streamable HTTP，默认关闭）：仅回环监听 + 令牌鉴权 + 限流 + 调用审计，AI Agent 可搜索音乐、查询歌词、加入下载队列、管理歌单
- 自动更新：GitHub Releases 检查与安装

## 音源支持

| 源 | 搜索 | 取流下载 | 歌词 | 跨源换源 | 登录 Cookie | 备注 |
|---|---|---|---|---|---|---|
| 网易云音乐 | ✅ | ✅ | ✅ | ✅ | ✅ | |
| QQ 音乐 | ✅ | ✅ | ✅ | ✅ | ✅ | 高音质需会员 Cookie |
| 哔哩哔哩 | ✅ | ✅ | ✅ | — | ✅ | 不参与跨源换源 |
| 酷狗音乐 | ✅ | ✅ | ✅ | ✅ | — | 逐字歌词（KRC 解密） |
| 酷我音乐 | ✅ | ✅ | ✅ | ✅ | — | |
| 咪咕音乐 | ✅ | ✅ | ✅ | ✅ | — | |
| 汽水音乐 | ✅ | ✅ | ✅ | ✅ | — | |
| 5sing | ✅ | ✅ | ✅ | ✅ | — | 国风 / 翻唱 |

> **界面边界说明**：设置 → 平台账号 提供 Cookie 登录 / 粘贴 / 清除 / 验证，以及「源可用性实测」探测按钮（结果仅作探测样本，不参与真实下载的换源排序，见 `src/utils/sourceHealth.js`）。设置 → 高级 提供 WebDAV 云同步面板（快照合并 + 墓碑删除传播 + 非回环明文 HTTP 的原生授权确认），密码走系统安全存储。用户音源脚本入口已下线。

## 快速开始

要求：Node.js >= 22.12（见 `package.json` 的 `engines`），Windows 用于开发与打包。

```bash
# 安装依赖
npm install

# 开发模式运行（含 DevTools）
npm run dev

# 正式运行
npm start

# 构建前端产物（vite + postbuild，不生成安装包）
npm run build

# 打包 Windows 安装包
npm run package
```

常用质量命令：`npm run lint`、`npm test`、`npm run verify`（含构建与 asar 冒烟）、`npm run test:e2e`（真实 Electron 离线 E2E 旅程，需先 `npm run build`）。

## 技术架构

应用分为 Electron 主进程、渲染层（Vue 3）与两个最小特权的二级窗口（迷你播放器 / 桌面歌词）。几条核心设计：

- **IPC 单一契约**：所有通道在 `src/shared/ipcContract.js` 声明一次，preload 白名单、参数校验与 MCP 工具面全部由它派生。
- **平台插件 v3**：每个音源一个自描述 manifest，搜索 / 取流 / 歌词 / 换源等能力由方法存在性推导，新增平台无需改动网关或界面。
- **安全模型**：`contextIsolation` + 沙箱窗口、SSRF 防护（DNS 固定与逐跳复检）、路径沙箱、DPAPI 凭据加密、脱敏日志。
- **可观测性**：分级日志、崩溃归口、诊断包导出。

完整说明见 [架构全景](docs/architecture/OVERVIEW.md)。

## 项目结构

```
Lanyue/
├── src/
│   ├── main/            # Electron 主进程（下载队列、各 IPC 模块、更新器）
│   │   └── ipc/         # 按域拆分的 IPC 处理器（下载 / 历史 / 云同步 / 歌单…）
│   ├── api/
│   │   ├── platforms/   # 8 个平台插件：自描述 manifest + 检索 / 取流 / 歌词实现
│   │   ├── gateway.js   # 平台无关调用网关（能力推导 / 限频 / SSRF 白名单）
│   │   └── pluginRegistry.js  # 插件注册中心（单一事实来源）
│   ├── renderer/        # 渲染层（Vue 3 + TypeScript）
│   │   ├── app/         # 主窗口渲染层（唯一入口）：views / components / stores / core
│   │   └── windows/     # 独立窗口页（迷你播放器 / 桌面歌词）共用样式
│   └── utils/           # 下载器 / SQLite 历史 / 歌词解码 / WebDAV 同步等
├── test/                # node:test 单元 / 集成测试（npm test）
├── build/               # electron-builder 配置与安装图
└── package.json
```

> 旧渲染层（原生 ES Module 版）已整层删除：主窗口只有 `src/renderer/app/` 一个入口，构建产物也只有 `dist/renderer` 一份。

## 依赖

| 包 | 用途 |
|---|---|
| electron | 桌面应用框架 |
| electron-updater | GitHub Releases 自动更新 |
| music-metadata | 音频元数据读取（MP3 / FLAC / M4A 等） |
| @neteasecloudmusicapienhanced/api | 网易云音乐 API（社区维护 fork；原包上游已停更删库） |
| qq-music-api | QQ 音乐 API |
| node-id3 | MP3 ID3 标签写入 |
| iconv-lite | GBK 编码歌词解码（Windows 兼容） |

> 数据库使用 Node 内置的 `node:sqlite`（Electron 内嵌 Node 24 起支持），没有原生模块依赖。

## 发布节奏

- **每月一个稳定版**：稳定版版本号为 `X.Y.Z`。
- **按需补丁**：可随时发布预发布版 `X.Y.Z-beta.N` / `X.Y.Z-rc.N`，流水线会自动标为 pre-release，不进入自动更新通道。
- **发布即草稿**：流水线只生成草稿 Release，由人确认后再 publish（安装包一旦挂上 Releases，自动更新会立即推送给已安装用户）。
- **版本号三方一致**：tag、`package.json` 与 `package-lock.json` 不一致时流水线直接失败（用 `node scripts/version-bump.js` 改版本）。
- **每个版本必须有 CHANGELOG 条目**。

详见 [发版手册](docs/RELEASING.md)。

## 文档

| 文档 | 什么时候读它 |
|---|---|
| [AGENTS.md](AGENTS.md) | coding agent 的入口：必跑命令 + 已被检查钉住的规则 |
| [贡献指南](CONTRIBUTING.md) | 第一次提交前 |
| [架构全景](docs/architecture/OVERVIEW.md) | 第一次读这个仓库；或要改某个链路但不确定边界在哪 |
| [用户手册](docs/user/README.md) | **只用不写代码**：安装、SmartScreen、账号音质、排障、数据备份 |
| [安全策略](SECURITY.md) | 报告漏洞前；想了解暴露面与已知未闭合项 |
| [更新日志](CHANGELOG.md) | 用户可感知的变化 |
| [发版手册](docs/RELEASING.md) | 要发一个版本时（节奏、tag、打包、跨平台边界） |
| [平台接入](docs/architecture/ADD-A-PLATFORM.md) · [插件契约](docs/architecture/platform-plugin-v3.md) | 接入新平台或修改插件接口 |
| [代码复审](docs/archive/CODE_REVIEW_2026-10-13.md) | 历史复审结论与修复对账（另见 2026-09-28 / 2026-09-17） |

## 声明

本项目仅供学习研究使用，请遵守各平台服务条款。代码以 [MIT](LICENSE) 许可发布。
