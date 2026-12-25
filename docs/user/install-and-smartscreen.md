# 安装与 SmartScreen

## 一、该下载哪个文件

到 [Releases](https://github.com/marlang516/Lanyue/releases) 页，最新正式版（标记 **Latest**）里有：

| 文件 | 用途 | 说明 |
|---|---|---|
| `Lanyue-Setup-<版本>.exe` | **安装版（推荐）** | 有开始菜单快捷方式，支持自动更新 |
| `Lanyue.<版本>.exe` | 免安装版 | 双击即用，不写注册表；**不支持自动更新**，换版本要手动下载 |
| `latest.yml` / `.blockmap` | 自动更新用 | 不需要手动下载 |
| `SHA256SUMS.txt` | 校验清单 | 想核对文件是否完整/被替换时用 |

**只从本仓库的 Releases 下载。** 第三方网盘、镜像站、群里转发的安装包无法保证未被改动。

## 二、为什么 Windows 会提示「未知发布者」

本项目**没有购买商业代码签名证书**，安装包未签名，所以 Windows SmartScreen 会显示蓝色的
「Windows 已保护你的电脑」。这是预期现象，不代表安装包有毒。

两种继续方式：

1. 点「更多信息」→「仍要运行」；
2. 或右键安装包 → 属性 → 勾选「解除锁定」→ 确定，再双击。

如果你不希望看到这个提示，可以自行校验文件（下一节），确认来源无误后再运行。

## 三、核对安装包没被改过（可选，但推荐）

Releases 里同时提供两种可核对的证据：

**1）SHA256 清单**

```powershell
# 在下载目录里执行（PowerShell）
Get-FileHash .\Lanyue-Setup-<版本>.exe -Algorithm SHA256
# 与 SHA256SUMS.txt 里对应那一行比对，应完全一致
```

**2）构建来源证明（GitHub Artifact Attestations）**

需要安装 [GitHub CLI](https://cli.github.com/)：

```bash
gh attestation verify Lanyue-Setup-<版本>.exe -R marlang516/Lanyue
```

通过说明这个文件确实由本仓库对应 tag 的提交、经由官方发版流水线构建，且内容未被替换。
**来源证明不等于代码签名**：它能证明「文件来自本仓库且未篡改」，但不会消除上面的 SmartScreen 提示。

> 便携版在 GitHub 上的文件名可能把空格显示成点号（`Lanyue.1.2.1.exe`），而清单里写的是
> `Lanyue 1.2.1.exe`。手工核对时把文件名对齐即可，哈希值本身是一样的。

## 四、安装、升级与卸载

- **安装**：双击 `Lanyue-Setup-*.exe`，可自选安装目录（默认在 `%LOCALAPPDATA%\Programs`）。
- **升级**：安装版会在 `设置 → 关于 → 检查更新` 里提示新版本；也可以在 Releases 下载新安装包覆盖安装，
  **用户数据不会丢**（在 `%APPDATA%\music-downloader`，卸载时默认保留）。
- **卸载**：Windows 设置 → 应用 → 揽乐 → 卸载。卸载**不会**删除你的歌单与设置；
  想彻底清空请按 [数据与备份](data-and-backup.md) 的手动步骤删除 `%APPDATA%\music-downloader`。

## 五、系统要求

- Windows 10 / 11（x64）。这是目前唯一正式发布的平台；macOS / Linux 没有官方安装包。
- 需要能访问各音乐平台与 CDN 的网络。公司网络/校园网若做了深度拦截，可能出现「搜索有结果但播放失败」。

---

下一步：[账号与音质](accounts-and-quality.md) · [搜不到、播不了怎么办](troubleshooting.md) · 回 [手册目录](README.md)
