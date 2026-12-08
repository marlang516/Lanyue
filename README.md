# 揽乐 Lanyue

> 原名 MusicDL / 音乐下载器（v1.0.31 及更早的发布仍用旧名）

多平台音乐下载桌面应用，支持**网易云音乐**、**QQ音乐**、**哔哩哔哩**、**酷狗音乐**、**酷我音乐**、**咪咕音乐**、**汽水音乐**、**5sing**、**Audiomack** 共 9 个音源。

## What's New

- **心动模式** — 播放队列自然播完时，按「当前歌曲 + 红心歌单」生成相似歌并追加到队尾继续播（只追加不替换，默认关闭，设置 → 播放 开启）
- **MCP 本地服务** — 外部 AI Agent 可直接驱动本应用：搜索 / 歌词 / 歌单 / 入队等工具（破坏性动作与纯播放控制不开放），仅监听 127.0.0.1 + 令牌鉴权（见设置页，默认关闭），含调用审计与一键接入配置
- **WebDAV 云同步** — 多设备双向合并歌单/下载模板/下载历史（ETag 乐观锁，见设置页）
- **下载历史 SQLite 化** — `node:sqlite` 零依赖后端，即时落盘，旧 history.json 自动迁移
- **酷狗逐字歌词（KRC）** — 解密为逐字时间戳结构，同时兼容合成 LRC
- **换源 Range 预检** — 换源前对候选音源做可播性探测，不再逐个试错整条取流链
- **队列强化** — 分平台并发钳制（防源风控）+ 终态立即落盘（防丢任务）

## 源状态

| 源 | 搜索 | 取流下载 | 歌词 | 跨源换源 | 登录 Cookie | 备注 |
|---|---|---|---|---|---|---|
| 网易云音乐 | ✅ | ✅ | ✅ | ✅ | ✅ | |
| QQ音乐 | ✅ | ✅ | ✅ | ✅ | ✅ | 高音质需会员 Cookie |
| 哔哩哔哩 | ✅ | ✅ | ✅ | — | ✅ | 不参与跨源换源 |
| 酷狗音乐 | ✅ | ✅ | ✅ | ✅ | — | 逐字歌词（KRC 解密） |
| 酷我音乐 | ✅ | ✅ | ✅ | ✅ | — | |
| 咪咕音乐 | ✅ | ✅ | ✅ | ✅ | — | |
| 汽水音乐 | ✅ | ✅ | ✅ | ✅ | — | |
| 5sing | ✅ | ✅ | ✅ | ✅ | — | 国风/翻唱 |
| Audiomack | ✅ | ✅ | — | ✅ | — | 匿名公开接口；无公开歌词字段；仅单曲，无榜单/歌单 |

> 源可用性可在 设置 → 平台账号 → 源可用性 实测探测。探测结果只在设置页展示，不参与换源排序；真正取流失败才会降低该源的排序（见 `src/utils/sourceHealth.js`）。一次实测把所有源打成失败，不应把换源候选整表沉底。

## 功能

- 🔍 **多平台搜索** — 9 源聚合搜索 + 搜索历史
- ⬇ **高品质下载** — 支持标准 / 高品质 / 无损（视平台授权），全局音质档位设置
- 🏷 **ID3 元数据** — 自动嵌入标题、艺术家、专辑、封面图、歌词
- 📝 **歌词下载** — 自动获取 LRC 歌词并生成独立文件；酷狗支持逐字歌词
- 🎵 **内置播放器** — 试听、歌词滚动、桌面歌词、Media Session
- 💗 **心动模式** — 队列播完自动续播相似歌曲（当前歌 + 红心歌手 + 热歌榜兜底）
- 📋 **下载队列** — 并发可控 + 分平台限流，进度实时显示，重启续传
- 🔀 **智能换源** — 取流失败自动跨源换源（Range 预检 + 源健康度排序）
- ❤ **歌单与收藏** — 用户歌单、红心收藏
- 💾 **云同步** — WebDAV 快照多设备合并；手动导出/导入 JSON 备份
- 🤖 **MCP 服务** — 本机暴露 MCP Server（Streamable HTTP），AI Agent 可搜索音乐、查歌词、加下载队列、管理歌单；令牌桶限流 + 本机调用审计
- ⬆ **自动更新** — GitHub Releases 检查与安装

## 快速开始

```bash
# 安装依赖
npm install

# 开发模式运行（含 DevTools）
npm run dev

# 正式运行
npm start

# 构建前端产物（vite + postbuild，不生成安装包）
npm run build

# 打包（Windows 安装包）
npm run package
```

## 目录结构

```
Lanyue/
├── src/
│   ├── main/            # Electron 主进程（下载队列、各 IPC 模块、更新器）
│   │   └── ipc/         # 按域拆分的 IPC 处理器（下载/历史/云同步/歌单…）
│   ├── api/
│   │   ├── platforms/   # 8 个平台插件：自描述 manifest + 检索/取流/歌词实现
│   │   ├── gateway.js   # 平台无关调用网关（能力推导 / 限频 / SSRF 白名单）
│   │   └── pluginRegistry.js  # 插件注册中心（单一事实来源）
│   ├── renderer/        # 渲染层（Vue 3 + TypeScript）
│   │   ├── app/         # 主窗口渲染层（唯一入口）：views / components / stores / core
│   │   └── windows/     # 独立窗口页（迷你播放器 / 桌面歌词）共用样式
│   └── utils/           # 下载器 / SQLite 历史 / 歌词解码 / WebDAV 同步等
├── test/                # node:test 单元/集成测试（npm test）
├── build/               # electron-builder 配置与安装图
└── package.json
```

> 旧渲染层（原生 ES Module 版，`src/renderer/js/`）已整层删除。主窗口现在只有
> `src/renderer/app/` 这一个入口，构建产物也只有 `dist/renderer` 一份 ——
> 没有第二个候选，也就没有「按环境变量切渲染层」这个开关。

## 依赖

| 包 | 用途 |
|---|---|
| electron | 桌面应用框架 |
| electron-updater | GitHub Releases 自动更新 |
| music-metadata | 音频元数据读取（MP3/FLAC/M4A 全格式） |
| @neteasecloudmusicapienhanced/api | 网易云音乐 API（社区活跃维护 fork；原包上游已停更删库） |
| qq-music-api | QQ 音乐 API |
| node-id3 | MP3 ID3 标签写入 |
| iconv-lite | GBK 编码歌词解码（Windows 兼容） |

> 数据库使用 Node 内置 `node:sqlite`（Electron 内嵌 Node 24 起支持），零原生依赖。

## 发布节奏

- **每月 1 个稳定版**：稳定版版本号是 `X.Y.Z`，每月一个。
- **按需补丁**：修 bug 或需要抢发时可以随时发预发布版 `X.Y.Z-beta.N` / `X.Y.Z-rc.N`。
  流水线按版本形态自动分流：预发布会被标成 **pre-release**，不进自动更新通道，不会推给已装用户。
- **发布即草稿**：流水线只生成**草稿 Release**，由人确认后再 publish —— 安装包一旦挂上
  GitHub Releases，electron-updater 会立刻把它推给所有已装用户，没有反悔余地。
- **版本号三方一致**：tag、`package.json`、`package-lock.json` 对不上，流水线直接失败
  （改版本用 `node scripts/version-bump.js`，它会同步 lock）。
- **每个版本都要有 CHANGELOG 条目**，否则流水线不放行。

详见 [发版手册](docs/RELEASING.md)。

---

## 声明

本项目仅供学习研究使用，请遵守各平台服务条款。

---

## 文档

| 文档 | 什么时候读它 |
|---|---|
| [架构全景](docs/architecture/OVERVIEW.md) | **第一次读这个仓库**；或要改某个链路但不确定边界在哪 |
| [贡献指南](CONTRIBUTING.md) | 第一次提交前（「铁律」一节是重点，不是风格偏好） |
| [安全策略](SECURITY.md) | 报告漏洞前；想知道自己暴露面在哪 |
| [更新日志](CHANGELOG.md) | 用户可感知的变化 |
| [发版手册](docs/RELEASING.md) | 要发一个版本时（节奏、tag、打包、跨平台边界） |
| 平台接入 / 插件契约 | [ADD-A-PLATFORM](docs/architecture/ADD-A-PLATFORM.md) · [platform-plugin-v3](docs/architecture/platform-plugin-v3.md) |
| 代码复审报告 | [2026-10-13](docs/CODE_REVIEW_2026-10-13.md)（含历史对账与修复记录）· [2026-09-28](docs/CODE_REVIEW_2026-09-28.md) · [2026-09-17](docs/CODE_REVIEW_2026-09-17.md) |
