# 发版与仓库运维手册

面向维护者。覆盖：远端初始化、分支保护、发版、代码签名接入。

---

## 一、远端状态

当前事实（2026-12-08）：

| 项 | 值 |
|---|---|
| origin | `https://github.com/marlang516/Lanyue.git` |
| 默认分支 | `main` |
| 发版工作副本 | `D:/lanyue-local-test/Lanyue`（须 `git rev-parse HEAD` 等于 `origin/main` 再改） |
| 不要用的旧副本 | `D:/Repos/Lanyue`、`F:/个人工作台/Lanyue`、`F:/新建文件夹/Lanyue`（停在 2026-11） |

推送时显式指定 `main`，不要把本地 `master` 推成平行主线。下面 2026-10-23 的表格是历史，不要当当前步骤执行。

### 历史（2026-10-23 已核实，勿当当前步骤）

> 本节曾写作「只有本地 3 个提交，没有远端」，那是更早的事实。2026-10-23 接入时的实测如下：

| 项 | 实测值 |
|---|---|
| 远端 | `origin` = `https://github.com/marlang516/Lanyue.git`（2026-11-12 仓库由 maliang04110233-dot 转移至 marlang516，旧地址由 GitHub 自动重定向；与 `build/config.cjs` 的 publish 段一致） |
| 远端默认分支 | `main` |
| 本地分支 | `master`、`backup/local-1.0.36`（均指向 `a462edc`）、`release/1.0.36`（当前，跟踪 `origin/main`，**ahead 21**） |
| CI 反馈 | `.github/workflows/` 已就位，但是否真正产出过结果需在仓库 Actions 页核对——**本地流程不以 CI 为前提** |

**分支名不一致是既有事实**（本地 `master` vs 远端 `main`）。推送时显式指定跟踪分支，不要依赖默认：

```bash
git push -u origin release/1.0.36:main      # 明确「本地分支 → 远端分支」
```

> 为什么不再用 `git push -u origin master`：远端没有 `master`，那样推会新建一个平行分支，
> 于是同一份历史出现两个「主线」，后续所有 tag 与 PR 的基线都会分叉。

### 首次接入时的原始步骤（留档，已执行过，勿重复执行）

```bash
# 1. 加远端（仓库名与 build/config.cjs 的 publish 段一致，改名会让
#    已装客户端的 app-update.yml 指向旧地址，靠 GitHub 重定向续命）
git remote add origin git@github.com:maliang04110233-dot/Lanyue.git

# 2. 推历史（不要用 --depth：浅历史会让 tag 无法正确解析）
git push -u origin master

# 3. 确认 CI 真的跑起来了
#    GitHub 仓库页 → Actions → CI workflow
```

> **为什么强调「不要浅推」**：tag 指向的是具体提交，浅克隆拿不到完整对象图时，
> `git push --tags` 会失败，而发布流程的一切都建立在 tag 上。

远端默认分支已是 `main`；本地 `master` 是历史遗留名字，二者不是同一分支。统一口径：
**以 `origin/main` 为唯一主线**，本地提交用「本地分支 → 远端 main」的显式映射推送，
不要再 `git branch -M`（重命名已跟踪分支会让 21 个既有提交的 upstream 记录失效）。

```bash
git fetch origin
git log --oneline HEAD..origin/main    # 先看远端有没有你不知道的提交
```

---

## 二、分支保护（推远端后立刻配）

仓库设置 → Branches → Add rule，对 `main`（或 `master`）：

| 项 | 建议值 | 理由 |
|---|---|---|
| Require a pull request | ✅ | 至少 1 位 reviewer（单人项目可开 "Dismiss stale reviews"） |
| Require status checks | ✅ `CI / Lint & Unit Tests`、`CI / Build & Asar Smoke` | 状态检查不过不许合 |
| Require branches to be up to date | ✅ | 避免合入时又落后主分支 |
| Block force pushes | ✅ | 本项目的历史里有 2026-09 的重命名事故，重写会让 bisect 失效 |
| Allow deletions | ❌ | 删主分支等于删项目 |
| Restrict who can push | ✅ | 含 tag 推送权限（发版只有一个人做） |

**关于 tag 保护**：Rulesets 里可限制 tag 匹配 `v*` 的创建权限。这一条比分支保护更重要
—— 发布出去的版本无法撤回。

---

## 三、发版流程

### 发布节奏：每月 1 个稳定版 + 按需补丁（+ 可选 beta 灰度）

| 通道 | 版本号形态 | 什么时候发 | 谁会收到 |
|---|---|---|---|
| 稳定版 | `X.Y.Z` | **每月一个** | 所有已装用户（默认通道 `allowPrerelease=false`） |
| beta 预发布 | `X.Y.Z-beta.N` | 新功能/有风险的改动先灰度、修 bug、抢发 | **仅**在「设置 → 关于」打开「参与测试版（beta）更新」的用户（`allowPrerelease=true`） |
| rc 预发布 | `X.Y.Z-rc.N` | 同 beta，用于晋升前的候选版 | 同 beta（预发布形态一律不进稳定通道） |

为什么要有两条通道：此前 `draft-release` 里的 `prerelease` 是**写死的 false**，
于是打上 `v1.2.0-beta.1` 的 tag 也会被 publish 成稳定版 —— 自动更新随即把它推给
所有已装用户，「先发个 beta 试试」这件事当场失去意义。现在流水线按版本形态判通道：
草稿 Release 的 `prerelease` 由 `verify-version` 的 `channel` 输出决定；形态不合规
（既不是 `X.Y.Z` 也不是 `X.Y.Z-beta.N` / `X.Y.Z-rc.N`）直接失败，不会悄悄发出去。

通道如何生效（实现见 `src/main/updateChannel.js` 与 `src/main/updater.js`）：

- 稳定通道：`allowPrerelease=false`，electron-updater 走 GitHub `releases/latest`
  并读 `latest.yml`；GitHub 的 `latest` 会跳过标记为 pre-release 的版本 ⇒ 稳定用户
  永远收不到预发布。
- beta 通道：用户打开开关后 `allowPrerelease=true`，提供者从 releases atom feed
  第一条（含 pre-release）解析 tag；预发布 Release 资产里的 `latest.yml` 仍由
  electron-builder 正常产出（`publish.channel` 保持默认 `latest`），因此开启 beta 的
  客户端能解析到 `X.Y.Z-beta.N`。
- 降级保护：`allowDowngrade` **恒为 `false`**（每次检查前都会重新落定，镜像兜底改过
  `channel` 也会被按回来）。从 beta 切回稳定时若当前版本是更高的预发布版（如
  `1.3.0-beta.1`），不会被自动降级安装，由用户自行安装上一稳定版。

**标准灰度节奏（新功能 / 有风险的改动必须走）**：

1. **打 `-beta.1`**：把 `package.json` / `package-lock.json` 版本写成 `X.Y.Z-beta.1`
   并提交，写 CHANGELOG 的 `## [X.Y.Z-beta.1]` 条目，打 tag `vX.Y.Z-beta.1` 推送。
   流水线建出的草稿 Release 自动带 `prerelease: true`，人工确认后 Publish →
   **只有开启 beta 开关的用户收到**。
2. **灰度观察 ≥ 48h（建议值）**：盯 Issues、崩溃反馈（诊断包「崩溃与异常退出」段 /
   `unexpectedExits`）；期间不得出现 P0（崩溃、数据损坏、无法启动）或 P1 回归。
   发现问题就修后发 `X.Y.Z-beta.N+1`，观察期从最新 beta 重新计。
3. **晋升正式版 `X.Y.Z`**：观察通过后，在**同一份代码**上把版本号从 `X.Y.Z-beta.1`
   改成 `X.Y.Z`（仅版本号与 CHANGELOG 归档差异，代码内容与通过灰度的 beta 一致），
   打 tag `vX.Y.Z` 推送、Publish（非 pre-release）。稳定版用户这时才会收到。
4. **P0 崩溃 / 数据损坏 hotfix SLA ≤ 24h**：从确认问题到草稿 Release 就绪不超过 24
   小时（必要时先发 `-beta.N` 给 beta 用户，再晋升 stable；紧急情况下直接发 patch
   稳定版并在 CHANGELOG 写明）。

节奏上的两条硬规矩：

- **发版即草稿**：流水线只生成草稿 Release，Publish 必须人工点（理由见下节）。
- **版本号三方一致**：tag / `package.json` / `package-lock.json` 对不上，流水线直接失败。

### 自动（tag 驱动，推荐）

```bash
# 1. 改版本号（同时同步 package-lock.json 的 version）
node scripts/version-bump.js            # 稳定版 patch+1；beta/rc 预发布 → 晋升为同版本稳定版
node scripts/version-bump.js --beta     # 预发布续号 beta.N+1（稳定版则开 X.Y.(Z+1)-beta.1）
node scripts/version-bump.js --rc       # 同上，rc 通道
node scripts/version-bump.js --set 1.3.0-beta.1   # 显式指定版本（如为下一个 minor 开 beta）
                                       # 也可手改 package.json 后
                                       # npm install --package-lock-only 同步 lock

# 2. 写 CHANGELOG（本仓库强制：workflow 会检查 "## [版本]" 条目是否存在）
$EDITOR CHANGELOG.md

# 3. 提交 + 打 tag（tag 版本必须等于 package.json version，workflow 会硬校验）
git add -A && git commit -m "release: v1.0.37"
git tag -a v1.0.37 -m "v1.0.37"
git push origin HEAD:main --follow-tags      # 本地当前分支 → origin/main，带 tag
```

流水线随后会：校验 tag ↔ package.json ↔ package-lock 三方一致 → 检查 CHANGELOG 条目
→ 跑 lint/audit/单测 → 真实打 NSIS + 便携版 → asar 冒烟 → **自动核验 `latest.yml` 的
`sha512`/`size` 与实际安装包一致并生成 `SHA256SUMS.txt`**（不一致直接失败，不会出草稿）
→ 为安装包生成 **GitHub Artifact Attestations 构建来源证明**（把产物哈希绑定到 tag commit
与 workflow，公开仓库免费，不采购代码签名证书）→ **生成草稿 Release**。

### 最后一步是人工的，且必须人工

草稿 Release 建好后，去 Releases 页面确认三件事再点 Publish：

1. 安装包能正常安装并启动（别只看上传成功）
2. 包内版本号与 tag 一致
3. Release 资产包含 `SHA256SUMS.txt`（`latest.yml` 的 `sha512`/`size` 已由流水线脚本硬闸核对），
   在本地执行 `gh attestation verify <安装包.exe> -R marlang516/Lanyue` 与
   `sha256sum -c SHA256SUMS.txt` 均可通过（来源证明用于证明「文件确实由本仓库该 commit 构建且未被篡改」，
   **不会消除**未签名导致的 Windows SmartScreen 提示）

**Publish 之后自动更新会立刻把这个版本推给所有已装用户，没有反悔余地。**

### 复核记录：来源证明的本地验证（FR-C1）

上面第 3 条不是「建议做」，是**发版前必做**。留一份实测记录作为口径基准，后续每版照此复跑：

| 项 | 值 |
|---|---|
| 复核日期 | 2026-12-28 |
| 版本 / tag | `1.2.2-beta.1` / `v1.2.2-beta.1`（GitHub pre-release） |
| 被验产物 | `Lanyue-Setup-1.2.2-beta.1.exe`（139,856,287 字节） |
| 产物 SHA256 | `701287e43a7fc4ef1d77417129d0b9814645975127d55646462a7031c6ddc110`（与 `SHA256SUMS.txt` 逐字相同） |
| 命令 | `gh attestation verify <安装包.exe> --repo marlang516/Lanyue --signer-workflow marlang516/Lanyue/.github/workflows/release.yml --source-ref refs/tags/v1.2.2-beta.1` |
| 结果 | 退出码 0，命中 1 份 attestation |
| 断言内容 | 谓词 `https://slsa.dev/provenance/v1`；签名 workflow `release.yml`；ref `refs/tags/v1.2.2-beta.1`；来源 commit `856fa1424a9f561f46c3646bce2de119d11a710d`（与该 tag 剥离后的 commit 一致） |
| 否定对照 | 对未参与构建的发布资产执行同一命令 → 退出码 1（`404 Not Found`），确认验证器不是「一律放行」 |

两个操作坑，下版别再踩：

- **下载走 `gh release download` 会被限速**（实测约 60 KB/s，140 MB 的包十几分钟也下不完）。
  改用资产 API 拉，速度可到 8 MB/s：

  ```bash
  ASSET=$(gh api repos/marlang516/Lanyue/releases/tags/v1.2.2-beta.1 \
    --jq '.assets[] | select(.name=="Lanyue-Setup-1.2.2-beta.1.exe") | .id')
  curl -sSL -H "Authorization: token $(gh auth token)" \
    -H "Accept: application/octet-stream" \
    -o Lanyue-Setup-1.2.2-beta.1.exe \
    "https://api.github.com/repos/marlang516/Lanyue/releases/assets/$ASSET"
  ```

- **别把 `gh attestation verify` 的静默当成失败**：默认输出在部分终端（非 TTY、
  重定向）下会被吞掉，看起来「什么都没有」。判据以**退出码**为准，需要留证就加
  `--format json` 把断言落盘。

### 发布后：用户报崩溃时怎么处理（FR-E2）

崩溃转储**只在用户本机**，不会上传：

1. 请用户在 `设置 → 高级 → 导出诊断包` 里导出文本，先看
   `==== 崩溃与异常退出 ====` 段：`unexpectedExits` 是否大于 0、`dumps` 里有没有 `.dmp`；
2. 让用户把 `%APPDATA%\Lanyue\CrashDumps\reports\*.dmp` 手动发给你（体积可能几十 MB，
   说明用途与本地留存策略后再索取）；
3. 拿到堆栈文本（`main.log` 里的 `at fn (file:///.../assets/index-xxx.js:L:C)`）后，
   用发版流水线的私有 sourcemap artifact 符号化：

```bash
# sourcemap 只作为 CI artifact 保存 30 天（sourcemaps-<sha>），不随 Release 发布
gh run download <run-id> -n sourcemaps-<sha> -D .artifacts/sourcemaps
node scripts/symbolicate-crash.cjs --stack crash-stack.txt --maps .artifacts/sourcemaps
# 输出形如：vp → src/renderer/app/stores/player.ts:407:13
```

4. `.dmp` 的原生堆栈需要 `minidump_stackwalk` + 平台符号，本仓不内置；
   脚本对 `--dmp` 只打印元信息并明确说明，不做假符号化。

### 紧急撤回与回滚 SOP（FR-C3）

前提：**electron-updater 不支持远程卸载 / 远程回滚已安装客户端**。已经装到用户机器上的
版本无法被"拉回去"，能做的是**停止继续分发** + 让后续更新指向正常版本。任何 SOP 都不得
写成「已推送撤回指令」——没有这条指令。

#### 第 1 步：止血（分钟级，针对刚 publish 的坏版本）

1. GitHub Releases 页面把对应 Release 改为 **pre-release**（若仍是稳定发布）或直接
   **删除 Release 及资产**（安装包、`latest.yml`、`*.blockmap`）；必要时删除该 tag
   防止被误当稳定版基线。目标：
   - 稳定用户的 `releases/latest` 立即回落到上一个稳定版，不再命中坏版本；
   - 还没下载完的客户端拿到 404 会走失败提示与手动下载入口，不会装上坏包。
2. 若坏版本只在 beta 通道：不要把 `-beta.N` 晋升为 stable，删除/撤回该 pre-release，
   成形后的修复发 `-beta.N+1`；48h 观察期从最新 beta 重新计。
3. 若坏版本已被稳定用户大面积拿到：**不要**指望删资产能让已下载的安装包失效——
   那些用户已经把包下载到本地，下一步只能靠新版本覆盖。

#### 第 2 步：回滚（小时级，只有两条路）

- **推荐：发布回滚版 `X.Y.(Z+1)`**（如 `1.3.0` 出问题就发 `1.3.1`）：把坏改动回退，
  走正常发版流程。新版本号高于坏版本，自动更新会把已装用户覆盖回正常版本（稳定通道）。
- **备选：引导用户手动安装上一稳定版**：在 Issues / 发布说明里给出 Releases 页面地址
  （应用内更新失败提示指向的 `releases/latest` 页面也是它）。这条只适用于能联系到的用户，
  不能作为唯一手段。

#### 第 3 步：事后留痕

- Issues 里对受影响用户同步结论与升级路径；CHANGELOG 记录撤回说明（哪版撤回、原因、修复版号）；
- 复盘写入事故记录；若属安全/校验类问题，同步收紧 `useMirrorFeed` 的信任闸门（fail-closed 已默认开启）。

#### Release 草稿阶段（未 publish）

草稿尚未被任何客户端看到：直接删除草稿即可，无需走上面的止血/回滚（这也正是
「发版即草稿、Publish 必须人工点」的意义）。已发布版本的功能问题：优先按上面第 2 步发
patch/minor 修复。

### G-P3 发布就绪判据与发版前巡检（Phase 3 运营）

判据来源：PRD Phase 3 的 Exit Gate G-P3。把「可测」的部分变成脚本，人工复评项走
`docs/process/RELEASE-LEDGER.json` 登记 —— **未登记一律 PENDING/BLOCKED，不许据此虚报达标**。
脚本只给闸门结论，**Publish 与 stable 晋升仍由主理人拍板**（见「最后一步是人工的」），
`READY` 不等于自动发版。

| G-P3 判据 | 口径 | 落在哪里 |
|---|---|---|
| 连续 2 个正式版 beta 灰度 ≥48h → 无 P0 回滚 → stable | 单版窗口按最新 beta Release 的 `published_at` 核算；观察期内 P0/P1 Issue（PR 不计）与回滚/撤回登记必须为 0；整体要求台账最近 2 条都合格 | `scripts/release-readiness.cjs` + 台账 `entries` |
| 近 30 次 CI flaky 洗绿率 < 5% | 取**最近 30 次已完成运行**（进行中的不进样本），完成样本不足 30 次直接 fail-closed。PRD 原意是消除「CI 单测 3 次自动重试静默洗绿且无计数」，如今 `ci.yml` 的 3 次重试已有 `attempt-N.tap.txt` 逐轮落盘 + `ci-doctor.cjs` 归因计数（接线守卫钉住）。据此 2026-12-28 经主理人拍板修订口径：**run 级 `gh run rerun --failed` 属人工显式重跑、有留痕，须在台账 `manualReruns` 逐条登记 `run_id` 与理由才不计入洗绿率，且报告中必逐条披露；任何 `run_attempt > 1` 却未登记的 run 一律按洗绿计入（fail-closed，防静默豁免）** | 脚本 `ci-flaky` + 台账 `manualReruns` + 接线守卫 |
| E2E 10 条核心旅程 / 长稳 soak 报告 | 由 CI 的 E2E job 与 `nightly.yml` 的 soak 报告各自承担，不在本脚本重复判定（避免把 CI 内结论抄成第二份事实） | `e2e/app-journeys.spec.cjs`、`npm run soak:nightly` |
| 成熟度矩阵复评 ≥8 维 M4、五块短板全 M4 | 10 维登记在台账 `maturityReview`，短板「分支门禁 / UI E2E / 发布信任 / 数据迁移 / 诊断闭环」必须全 M4 | 脚本 `maturity` |
| quarantine 发版前巡检自动化提醒 | 隔离用例非空时要求最近一次巡检 ≤90 天且通过；为空也要打印提醒，不留门禁盲区 | `.github/workflows/release-readiness.yml` |

```bash
npm run ops:readiness -- --online --scope beta   # 本版 beta 灰度能否晋升 stable
npm run ops:readiness -- --online --scope all    # G-P3 整体是否达标（含 2 版连续与成熟度复评）
npm run ops:readiness -- --data snapshot.json --at 2026-12-28T08:00:00Z  # 离线复现 / 复盘
npm run ops:readiness -- --online --scope all --advisory --out report.json # 巡检只留档，不红灯
```

退出码：`0` = READY（闸门放行）、`1` = BLOCKED/PENDING（未放行）、`2` = 参数或取数错误；
`--advisory` 恒返回 0，用于每日巡检（`.github/workflows/release-readiness.yml`，
03:17 UTC + 手动触发）：上传 `readiness-report.json` artifact、写 Step Summary，并实跑
quarantine 巡检命令。接线与否定对照见 `test/release-readiness.test.js`。

复盘机制：每次撤回/回滚、每次晋升都回填台账（版本、beta tag、观察小时数、P0/P1 与回滚计数、
`outcome`）；CHANGELOG 记撤回说明，Issues 同步结论；巡检报告 artifact 作为当期判据留档。
下一版晋升前先复跑 `--scope all` 确认「连续 2 版」是否补齐。

#### 复核记录：v1.2.2-beta.1 首轮灰度判据（2026-12-28）

| 项 | 实测 |
|---|---|
| beta 发布时间 | `2026-12-26T07:52:40Z`（GitHub pre-release，仅 beta 开关用户收到） |
| 首轮评估 | `2026-12-28T03:55:31Z` → 观察 44.05h，**还差 3.95h** ⇒ `BLOCKED`，不得晋升 stable |
| P0/P1 / 回滚 | 0 条 / 0 起（观察期内 issues 全量筛，PR 不计入） |
| CI 洗绿率 | `1/30 = 3.33% < 5%`；唯一重跑 run `51775537264`（`feat/industrial-phase2-crash-diagnostics`，attempt=2 成功） |
| quarantine | 目录仅 `README.md`，无隔离用例；巡检命令按 `test/quarantine/README.md` 保留 |
| 正向对照 | `--at 2026-12-28T08:00:00Z` 注入 48.12h ⇒ `READY / 可晋升 stable`，证明判据不是恒红 |
| 1.2.2 稳定晋升 | `2026-12-28T07:52:41Z` 复跑 `--scope beta` = `READY`（48.00h、0 P0/P1、0 回滚、CI 洗绿 3.33%）→ PR #87 版本归档 → tag `v1.2.2`（peeled commit `41286fc`）→ Release run `52252435759` 全绿 → Publish `2026-12-28T08:10:58Z`，`releases/latest=v1.2.2`（非 pre-release）；Setup `Lanyue-Setup-1.2.2.exe` SHA256 `d17b7fbb7fe520657bec6bf9257c825058cb5e04771c6a0435dc6378ddd75dd1` 与 `SHA256SUMS.txt` 一致，`gh attestation verify` exit 0（`slsa.dev/provenance/v1`、`refs/tags/v1.2.2`、subjects 含 Setup 与便携版） |
| 连续 2 版 / 成熟度复评 | `1/2`（1.2.2 已合格，待第 2 个正式版走通同一节奏）；2026-12-28 复评（FR-D1/D2 落地后）**M4 8/10、五短板全 M4**（证据见 `docs/archive/process/MATURITY-REVIEW-2026-12-28.md`）⇒ 判据 4 的成熟度子项 **PASS**；G-P3 整体仍待连续 2 版补齐 |
| 1.2.3-beta.1 预发布与通道实测 | 第 2 个正式版灰度起点 `2026-12-28T09:02:19Z`（PR #89、Release run `52260410717`、`releases/latest` 仍 `v1.2.2`、48h 届满 `2026-12-30T09:02:19Z`）；真实 GitHub 数据驱动 `electron-updater` `GitHubProvider` 四组断言通过：默认通道解析 `1.2.2` 无更新、beta 开关解析 `1.2.3-beta.1` 有更新、已在最新不重复提示、切回稳定通道降级保护生效 |
| 首次巡检工作流 | `workflow_dispatch` run `52222524296`（24s 全绿），报告 artifact `readiness-report`；其报告在 CI 运行期间把「1 次 in_progress」算进样本导致 `ci-flaky` 误红 ⇒ 口径修正为「取最近 30 次已完成运行」，并补噪声抑制/样本不足的否定对照 |
| 灰度中期口径修订（2026-12-28） | 第 2 个正式版观察期巡检发现近 30 次 CI 有 **2 次人工重跑**（`52263226904` PR #90 的 `Build & Asar Smoke` 30s 渲染等待抖动、`51775537264` 12-25 历史重跑），原口径算 `2/30 = 6.67% ≥ 5%` 会一直卡住晋升。经主理人拍板改为「登记理由的人工重跑单独披露、不计入洗绿率；未登记一律按洗绿计入」，台账 `manualReruns` 补登 2 条（历史那条如实注明「当时未留具体归因」，不编造原因）；`ci-flaky` 复跑 `0/30 = 0.00% PASS` 且报告披露 2 次。守卫含「2 条重跑无登记必红」「只登记 1 条另一条仍计入」「3 条重跑只登记 1 条必红」等否定对照。**未放宽 smoke 的 30s 观测阈值**，抖动按纪律人工重跑且留痕 |

> 操作坑：`--online` 走 `gh api`，需本机/CI 已登录或有 `GH_TOKEN`；取数失败是退出码 2
> （环境错误），不要当成「判据红」。`--at` 只影响评估时刻，不改任何远端数据，供复盘与
> 正向对照用。

---

## 四、代码签名接入（当前未启用）

### 现状与后果

安装包**未做代码签名**，因此：

- `verifyUpdateCodeSignature: true` 这个开关**不产生实际约束**（产物无 `publisherName`，
  electron-updater 的校验逻辑读不到信任锚就按「放行」处理）
- 第三方镜像兜底已被 `src/main/updateMirror.js` 的 fail-closed 闸门拦下（检测到无
  `publisherName` 直接拒绝切换 feed），所以最危险的路径已经堵住
- 但走 GitHub 直连时，安装包仍是在「没有签名校验」的状态下被安装的
- Windows 会显示 SmartScreen 提示（影响首次安装体验）

### 采购到证书后要做的事

1. **配置签名**（`build/config.cjs` 的 `win` 段）：

   ```js
   win: {
     // ...已有配置
     certificateFile: process.env.WIN_CERT_PFX || undefined,      // 或直接写路径
     certificateSubjectName: process.env.WIN_CERT_SUBJECT || undefined,
     // 时戳服务器：没有它签名虽有效但会被「未做可信时间戳」质疑
     timeStampServer: 'http://timestamp.digicert.com',
   }
   ```

   建议走环境变量而不是把路径写进配置：证书路径是本机事实，不该进仓库。

2. **CI 里注入证书**（`release.yml` 的 build 步骤）：

   ```yaml
   - name: 还原证书
     run: echo "${{ secrets.WIN_CERT_PFX_BASE64 }}" | base64 -d > $RUNNER_TEMP\cert.pfx
   - name: Package
     run: npx electron-builder --config build/config.cjs --win --x64 --publish never
     env:
       CSC_LINK: ${{ runner.temp }}\cert.pfx
       CSC_KEY_PASSWORD: ${{ secrets.WIN_CERT_PASSWORD }}
   ```

   证书与口令放仓库 Secrets，**不要**提交进仓库。

3. **验证签名真的生效**（关键：不要只看配置写了什么）

   ```powershell
   # 产物必须带 publisherName —— 它是 electron-updater 唯一的校验对象
   Get-Content release\win-unpacked\resources\app-update.yml
   # 安装包签名状态必须是 Valid
   Get-AuthenticodeSignature 'release\Lanyue-Setup-1.0.36.exe' | Format-List Status,SignerCertificate
   ```

4. **同步更新**：

   - `test/update-signature-guard.test.js` 的 `RECORDED_STATE`
   - `SECURITY.md` 第四节的「已知未闭合项」
   - `CHANGELOG.md` 的「安全」小节
   - 确认后镜像兜底闸门会自动放行（`isMirrorFeedTrusted` 读的就是 `publisherName`），
     可按需决定是否恢复镜像兜底

5. **顺带摘掉一处**：现在更新页常驻显示「当前更新包未启用安装包签名校验」
   （`settings.about.updateSecurityHint`），签名生效后应改文案或隐藏。

---

## 五、日常维护

### 依赖更新

`.github/dependabot.yml` 已配置（周更 runtime / 月更 dev+CI，分组提交）。
合并前必跑：

```bash
npm run verify     # 含 lint / 单测 / dead-deps / icons / build / asar 冒烟
```

特别注意 **electron 大版本升级**：可能让 `build/config.cjs` 里那批「死依赖排除」的
假设失效（jade 链等），那只在打包后才暴露，所以 electron 组单独成 PR、人工验证。

### 本机钩子

```bash
npm run setup:hooks          # 安装 pre-commit 质量闸门
npm run setup:hooks -- --check   # 只看状态
SKIP_HOOKS=1 git commit ...      # 紧急绕过
```

### 性能基线

```bash
npm run bench -- --save      # 生成基线（不入库，见 .gitignore）
npm run bench -- --check     # 与基线对比，劣化超阈值则退出码 1
```

---

## 六、检查清单（发版前）

- [ ] `node scripts/version-bump.js` 后 `package.json` 与 `package-lock.json` 版本一致
- [ ] `CHANGELOG.md` 有本次 `## [版本]` 条目，且「安全」小节与实际改动一致
- [ ] `npm run verify` 全绿
- [ ] `npm run bench -- --check` 无显著劣化
- [ ] 真机冒烟**裸跑一次**（等同用户双击，不加任何旗标）：
      `SMOKE_LAUNCH_VIA_SHELL=1 node scripts/smoke-test-manual.js "<安装目录>\Lanyue.exe"`
      必须 **8/8** 且汇总行显示「渲染层: 已加载（loadFile done）」——该模式经 `explorer.exe` 代理启动，
      父子链落在真实桌面会话，渲染进程沙箱可正常初始化（直启在受限环境下必然白屏，见 `docs/process/QA.md` §四）
- [ ] 本地跑一次安装包（Windows）：安装、启动、搜索、入队、下载、播放、更新检查
- [ ] tag 与版本一致，且 tag 推送权限受保护

---

## 七、跨平台产物（Linux / macOS）：现状与验证边界

### 结论先说

**只发 Windows。** `build/config.cjs` 里的 linux / mac 两段配置已修正到「能打出
品牌正确、内容完整的产物」，但**运行期从未在非 Windows 上验证过**。
配置齐全 ≠ 验证过 —— 这两件事必须分开说。

要验证就手动跑 **Cross-Platform Build** 流水线
（`.github/workflows/cross-platform-build.yml`，只手动触发、`--publish never`、
不引用任何 secrets、产物只留 Action artifact 14 天）。它不会进 GitHub Releases，
也就不会被 electron-updater 推给已装用户。

### 已实测（2026-11-12，Windows 宿主，electron-builder 26.15.3）

| 项目 | 结果 | 证据 |
| --- | --- | --- |
| `npm run build` | ✅ 通过 | Vite 双配置 + postbuild 全部完成 |
| `--linux --x64` **打包阶段** | ✅ 通过 | `release/linux-unpacked/` 里是真正的 ELF x86-64 可执行文件（`od -c` 验过魔数），含 `app.asar`、`resources/scripts/`、`app-update.yml` |
| asar 冒烟（对 **Linux** 产物） | ✅ 18/18 | `node scripts/smoke-asar.js release/linux-unpacked/resources/app.asar` —— 8 个平台模块齐备、249 个生产依赖全在、渲染层 bundle 锚点齐、图标无水印 |
| AppImage **封装阶段** | ❌ 失败 | `spawn …/appimage-12.0.1/darwin/mksquashfs ENOENT` |
| deb **封装阶段** | ❌ 失败（宿主限制） | 修 author 前报 `Please specify author 'email'`；**修后复跑已越过该阻断**，日志为 `building target=deb arch=x64 file=release\Lanyue-1.1.2-amd64.deb`，只剩 `spawn fpm ENOENT` —— Windows 宿主没有 fpm，需在 Linux 上打 |
| macOS 产物 | ⛔ 无法在此宿主验证 | dmg 依赖 macOS 的 `hdiutil`，Windows 上打不出来 |

**AppImage 失败的真实根因**（不是本仓配置问题）：
`app-builder-lib/out/toolsets/linux.js:104` 写的是
`process.platform === "linux" ? \`linux-${hostArch}\` : "darwin"` ——
非 Linux 宿主一律取 `darwin` 工具目录，而 appimage 工具包只带 darwin / linux 版
`mksquashfs`，没有 Windows 版。deb 同理：`getFpmPath()` 在 win32 上返回裸 `fpm`，
要求宿主 PATH 里自备。

⇒ **Linux 产物必须在 Linux 宿主上打，macOS 产物必须在 macOS 上打。**
生产依赖树全是纯 JS（无 `.node` / `binding.gyp`，已由
`test/cross-platform-packaging.test.js` 钉住），所以不需要交叉编译 native 模块 ——
这也是「在 Windows 上能打出 linux-unpacked」的原因。

### 本轮修掉的真实缺陷

1. **`package.json` 的 author 没有 email** → deb 打包在**任何平台**都直接失败
   （`FpmTarget.js:85-93` 要 `author.email` 当 Maintainer）。已改为
   `{ name, email }` 对象形态。
2. **`extraResources` 用 `*.py` 通配** → 把开发期脚本一起发给了最终用户：
   `add-try-catch.py`（给 JS 源码加 try/catch 的 codemod）与 `convert_audio.py`
   （旧转码兜底，`src/` 里零引用 —— 转码链路早已直接走 ffmpeg；转码功能本身
   已在阶段 1 整体删除）。已改为逐个点名，只带 `write_tags.py`。
   ⚠️ 这两项在**已发布的 Windows 版本里就有**，属产物卫生缺陷，不是跨平台专属。
   （2026-12-04 补记：这两个脚本本身也已删除 —— `add-try-catch.py` 的改造目标
   是旧渲染层 `src/renderer/js/views/*.js`，整层删除后不再成立；`convert_audio.py`
   的转码链路在阶段 1 已整体删除。运行期需要的 `write_tags.py` 仍在。）
3. **mac `artifactName` 用 `${name}`** → 打出 `music-downloader-*.dmg`（旧品牌）。
   已改为 `Lanyue-${version}-${os}-${arch}.${ext}`，与 nsis 同口径。
4. **Linux 可执行名与产物名回落到包名** → 实测可执行文件叫 `music-downloader`、
   deb 叫 `music-downloader_1.1.2_amd64.deb`，而 AppImage 却叫 `Lanyue-1.1.2.AppImage`
   —— 同一平台产物品牌不一致；且缺 `desktopName` / `syncDesktopName`，`.desktop`
   的 `StartupWMClass` 与 Electron 的 `app_id` 对不上，桌面环境无法关联窗口
   （electron-builder 会直接 warn）。已设 `linux.executableName: 'lanyue'` +
   **根级** `deb.packageName: 'lanyue'`（Debian 包名必须全小写）+
   `linux.artifactName: 'Lanyue-${version}-${arch}.${ext}'` +
   `package.json desktopName: 'lanyue.desktop'` + `linux.syncDesktopName: true`。
   修后实测：可执行文件为 `lanyue`，deb 目标文件名为 `Lanyue-1.1.2-amd64.deb`。
   ⚠️ `packageName` 只能写在**根级 `deb` 块**：`FpmTarget` 读的是
   `config[this.name]`（`this.name === 'deb'`），而 `linux` 的 schema 里没有这个键 ——
   写进 `linux` 会让**所有平台**的打包直接 `Invalid configuration object`。
   `test/cross-platform-packaging.test.js` 第 9 节用上游校验器跑真配置兜住这类层级错误。

### 仍未验证（不得当成已验证）

- **运行期全链路**：Linux / macOS 上的启动、搜索、入队、下载、播放、托盘、
  全局快捷键、本地曲库扫描 —— 一次都没跑过。
- **Linux 凭证存储**：`src/utils/secretStore.js` 走 Electron `safeStorage`，
  Linux 上依赖系统密钥环（libsecret / gnome-keyring / kwallet）。**无密钥环时
  进入 insecure 态，拒绝保存 Cookie 与计费密钥**（fail-closed，不是明文降级）——
  用户会看到「本机安全存储不可用」而无法登录。这是发行 Linux 版前必须写进
  用户文档的前置条件。
- **标签写入**：非 MP3 格式依赖用户自备 python + mutagen
  （`src/utils/downloader.js` 按 `py` / `python3` / `python` 顺序探测）。
  安装包不带 Python，缺失时只 warn 并跳过标签写入，下载本身不受影响。
- **自动更新**：electron-updater 26 在 Linux 支持 AppImage / deb / rpm / pacman
  （按 `resources/package-type` 选更新器），macOS **只认 zip**（`MacUpdater.js:81`，
  所以 mac 的 zip 目标不可删）。但镜像兜底闸门 `src/main/updateMirror.js` 读的
  `publisherName` 是 Windows 签名派生字段，非 Windows 产物里恒为 null ⇒
  **镜像兜底在这些平台上永久停用**（fail-closed，直连仍可用）。
- **关机 / 睡眠**：仅 Windows（`src/main/ipc/window.js` 已有平台判断，
  非 Windows 返回明确错误，不是静默失败）。
- **macOS 签名与公证**：未配置，产物未签名，用户首次打开需手动放行。

### 怎么打（在对应宿主上）

```bash
# Linux 宿主
npm ci && npm run build
npx electron-builder --config build/config.cjs --linux --x64 --publish never
node scripts/smoke-asar.js release/linux-unpacked/resources/app.asar

# macOS 宿主（无证书时关掉自动发现，否则打包会因找不到签名身份而失败）
npm ci && npm run build
CSC_IDENTITY_AUTO_DISCOVERY=false \
  npx electron-builder --config build/config.cjs --mac --x64 --arm64 --publish never
```

契约守卫：`test/cross-platform-packaging.test.js`（含上游事实钉与变异对照，
防止守卫写成恒真式）。改动 linux / mac 配置或 `extraResources` 后必跑。
