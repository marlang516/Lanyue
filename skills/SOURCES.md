# 来源、许可与取舍

抓取日期：2027-01-01。全部取自上表各仓库的 `main` 分支。
本机直连 `raw.githubusercontent.com` 不通，文件经镜像 `https://ghproxy.net/https://raw.githubusercontent.com/<owner>/<repo>/main/<path>` 与 `https://fastly.jsdelivr.net/gh/<owner>/<repo>@main/<path>` 下载，内容为原文，未改写。

## 来源一览

| 上游仓库 | 许可 | 收进仓库的内容 | 取舍 |
|---|---|---|---|
| [cursor/plugins](https://github.com/cursor/plugins) `pstack/` | MIT，© Lauren Tan | `pstack/` 整包：60 个技能、22 个 playbook、24 条 principle、`agents/`、`automations/benny/`、`docs/`、`plugin.json` | 官方版本，唯一权威。只跳过 7 个图片文件（`docs/guide/images/*.jpg`、`assets/logo.png`，共约 2.6 MB），其余原样 |
| [DeaglePC/poteto-distilled](https://github.com/DeaglePC/poteto-distilled) | MIT，© DeaglePC | `community/poteto-distilled/`：`skills/poteto-distilled/`、`bot/`、README、CHANGELOG | 内容与官方无重叠，整包收录 |
| [Chee-0806/potato-skills](https://github.com/Chee-0806/potato-skills) | MIT，© Chee-0806 | `community/potato-skills/`：`skills/potato-*`（13 个中文技能）、README、CONTRIBUTING、CHANGELOG | 中文技能，与官方无重叠；`bench/`（评测脚本与算例）与 `.github/` 未收 |
| [pedroknigge/pstack-skills](https://github.com/pedroknigge/pstack-skills) | MIT，© pedroknigge（含上游 `LICENSE-UPSTREAM`） | `community/pstack-skills/skills/pstack/`（父路由技能）+ README / LICENSE / VERSION / CHANGELOG | 其 `ps-*` 60 个技能是官方技能改名前缀的副本，按「同名以官方为准」不重复收录 |
| [backnotprop/pstack](https://github.com/backnotprop/pstack) | MIT | `community/backnotprop-pstack/`：README、MIRROR.md、SYNC-LOG.md、LICENSE | 60 个技能与官方同名同源，仅做 claude / codex 适配，不重复收录 |
| [PickleBoxer/pstack](https://github.com/PickleBoxer/pstack) | MIT | `community/pickleboxer-pstack/`：README、LICENSE、插件清单元数据 | 49 个技能是官方子集；`hooks/` 是一个需要单独编译的 Claude Code 插件外壳，与本仓库无关，未收 |
| [takurot/poteto-skills](https://github.com/takurot/poteto-skills) | MIT | `community/takurot-poteto-skills/`：README、README_JP、install.sh、`skills/manifest.json`、LICENSE | 其 `skills/claude-code`、`skills/codex` 是同一批技能的转换产物，另有个人技能若干，不属于 pstack，不重复收录 |

## 官方 pstack 的许可

`skills/pstack/LICENSE` 为原始 MIT 文本，版权人 Lauren Tan，与上游逐字一致。
社区各目录各自保留原仓库 `LICENSE` 与版权声明；本仓库只做收集与来源标注，不对这些技能声明任何额外权利。

## 同步

上游更新后按目录重拉即可，例如重新抓官方整包：

```bash
git clone --depth 1 --filter=blob:none --sparse https://github.com/cursor/plugins /tmp/cursor-plugins
cd /tmp/cursor-plugins && git sparse-checkout set pstack
# 用 pstack/ 覆盖 skills/pstack/，保留本目录的 README.md 与 SOURCES.md
```

## 相对上游的改动

- 未改动任何技能正文；`pstack/` 内文件与上游逐字一致。
- `skills/README.md`、`skills/SOURCES.md`、各 `community/*` 目录与本仓库根 `AGENTS.md` 为本仓库新增。
