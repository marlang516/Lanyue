# 用户手册

面向**只用不写代码**的用户。开发者请看仓库根的 [README](../../README.md) 与 [CONTRIBUTING](../../CONTRIBUTING.md)。

## 三分钟上手

1. **下载安装**：从 [Releases](https://github.com/marlang516/Lanyue/releases) 下载 `Lanyue-Setup-<版本>.exe`（安装版）或 `Lanyue.<版本>.exe`（免安装版）。首次运行 Windows 可能提示「未知发布者」，处理方式见 [安装与 SmartScreen](install-and-smartscreen.md)。
2. **搜索试听**：顶部搜索框输入歌名或歌手，回车；左侧切「搜索」可换平台、翻页。
3. **登录获取更好的音质/更多曲目**（可选）：`设置 → 账号` 里选平台 → `登录获取`，详见 [账号与音质](accounts-and-quality.md)。
4. **下载**：歌曲行右侧的下载按钮；队列在左侧「下载」页。
5. **本地曲库**：`曲库` 页点「选择目录」，扫描本机已有的音乐文件（支持 flac / mp3 / wav / m4a 等）。

## 手册目录

| 文档 | 什么时候读 |
|---|---|
| [安装与 SmartScreen](install-and-smartscreen.md) | 第一次安装、被 SmartScreen 拦住、想核对安装包是否被篡改 |
| [账号与音质](accounts-and-quality.md) | 想听无损 / 提示需要 VIP / 想退出登录或清理 Cookie |
| [搜不到、播不了怎么办](troubleshooting.md) | 搜索没结果、点了没声音、下载失败、白屏、闪退 |
| [数据在哪、怎么备份与迁移](data-and-backup.md) | 换电脑、重装系统、想彻底清空数据、想手动备份歌单 |

## 我的数据在哪

安装版的用户数据在：

```text
%APPDATA%\music-downloader
```

（在文件资源管理器地址栏粘贴这一行即可打开。）里面主要有：

| 文件 / 目录 | 内容 |
|---|---|
| `prefs.json` | 设置与歌单、收藏（凭据类字段加密存储） |
| `cookies.json` | 各平台登录凭据（系统安全存储加密） |
| `history.db` | 下载历史（SQLite） |
| `logs\` | 运行日志（落盘前已脱敏） |
| `CrashDumps\` | 崩溃转储（**只在本机，不会上传**） |
| `session-state.json` | 上次是否正常退出的标记与计数 |

音频文件本身在你自己设置的下载目录里，不在上面这个目录。

## 遇到问题时最有用的一件事

`设置 → 高级 → 问题诊断 → 导出诊断包`，会生成一个**已自动脱敏**的文本文件（版本、系统信息、非敏感设置摘要、最近日志、崩溃计数）。把它发给开发者，比截图有效得多。发送前仍建议你自己扫一眼。

---

> 本手册随版本更新。发现说明与界面不一致时，以界面为准，并欢迎提 Issue 指出。
