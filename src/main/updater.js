/**
 * 自动更新模块
 * GitHub Releases 更新（electron-builder publish: always）
 *
 * 工作流：
 * 1. 主进程检查更新（可选指定版本号）
 * 2. 更新可用时通过 ipc 通知渲染层
 * 3. 渲染层弹窗让用户确认下载
 * 4. 下载完成后通过 ipc 触发重启安装
 */
const { autoUpdater } = require('electron-updater');
const { handle } = require('./ipc/register');
const logger = require('../utils/logger');
const prefs = require('../utils/prefs');
const { withRetry } = require('../utils/retry');
const { getMirrorFeeds, useMirrorFeed, getReleasesPageUrl } = require('./updateMirror');
const { describeUpdateError, shouldReportEventError, isNetworkFailure } = require('./updateError');
const { BETA_PREF_KEY, resolveUpdateChannel, applyUpdateChannel } = require('./updateChannel');

// ── 配置 ──────────────────────────────────────────────
// 更新源固定为本仓库 GitHub Releases，但**不在这里写 URL**。
//
// electron-builder 打包时会按 build/config.cjs 的 publish 段生成
// resources/app-update.yml（repo: 'Lanyue'），electron-updater 运行时
// 自动读取它。曾经这里有一句按旧仓库名硬编码的 feedURL 覆盖调用（字面量形态
// 被 test/retry.test.js 守卫禁止，此处刻意不复述）：
//
//   · setFeedURL 会**覆盖** app-update.yml，让 build/config.cjs 成为假真源；
//   · 仓库 2026-09-10 从 MusicDL 改名为 MM-Music-Destop 后这句没跟着改，
//     于是每次检查更新都要先在 github.com 上吃一个改名 301 再重试——
//     在 github.com 连接本就不稳的网络下（实测同一时刻约 80% 连接超时），
//     这个多出来的 hop 是白白增加失败概率；
//   · GitHub 的改名重定向可以随时撤销，到那时自动更新会直接 404 消失。
//
// 2026-09-29 又改了一次名（MM-Music-Destop → Lanyue）：只动了 build/config.cjs
// 一处，本文件一行未改 —— 这正是上面那条结论的意义。已装客户端的 app-update.yml
// 里仍是旧名，靠 GitHub 的重定向继续可达（实测 API 与资产下载均回 301），但它们
// 每次检查更新都会多吃一个 hop，直到升级到本次改名之后构建的版本为止。
//
// 结论：删掉这一句，单一真源回到 build/config.cjs。
// test/retry.test.js 里有守卫，不许这套字面量回来。

// ── 重试 ──────────────────────────────────────────────
// electron-updater 的 HttpExecutor.retryOnServerError 只在 5xx / EPIPE 上重试，
// 网络超时（net::ERR_TIMED_OUT、socket 超时、ECONNRESET）**不在其列**——一次
// 失败就直接抛给调用方，并且先 emit 一次 'error'（AppUpdater.js:269-272）。
// GitHub 控制面在部分网络下会间歇性丢 TCP，所以调用方必须自己包一层退避；
// 也正因为事件是**逐次尝试**级别的，它不许直接当最终结论用（见下方 error 监听）。
//
// 次数别贪多：HttpExecutor 的 socket 超时是 60s，挂满最坏情况 3 次就是 3 分钟。
// 实测 github.com 单次成功率约 20%，3 次尝试 ≈ 49%，20% 的网络从 20% 提到
// 49% 已经是这个缺陷的实质修复。
const CHECK_DELAYS = [2000, 5000];
const DOWNLOAD_DELAYS = [3000];

function checkForUpdatesWithRetry() {
  return withRetry(() => autoUpdater.checkForUpdates(), {
    delays: CHECK_DELAYS,
    onAttempt: (err, attempt, total) => {
      logger.warn(`[Updater] 检查更新失败（${attempt}/${total}）: ${err instanceof Error ? err.message : String(err)}`);
    },
  });
}

// 错误文案与「事件何时该打扰用户」的判据住在 updateError.js（那里有单测：
// 本文件顶层 require electron，测试环境加载不动）。

// ── 事件绑定 ──────────────────────────────────────────
autoUpdater.autoDownload = false; // 用户确认后下载
autoUpdater.autoInstallOnAppQuit = false; // 用户确认后安装

// electron-updater 6.8.11 的 doCheckForUpdates 在返回检查结果之前同步
// emit('update-available', updateInfo)（AppUpdater.onUpdateAvailable）。
// 监听器若把不可克隆的值交给 webContents.send，DataCloneError 会冒出
// emit，checkForUpdates() / downloadUpdate() 被拒绝；检查入口的 catch
// 再把 err.message 原样交给设置页，用户看到的就是
// "An object could not be cloned."。
// releaseNotes 不总是字符串：fullChangelog 打开时 GitHubProvider
// computeReleaseNotes 返回 { version, note }[]。先收成普通值再发，
// 发送失败只记日志，不许把进行中的检查或下载拖失败。

/** @param {unknown} info @returns {Record<string, unknown>} */
function cloneSafeVersion(info) {
  /** @type {Record<string, unknown>} */
  const payload = {};
  try {
    if (!info || typeof info !== 'object') return payload;
    const it = /** @type {Record<string, unknown>} */ (info);
    const version = it.version;
    if (typeof version === 'string' || typeof version === 'number') payload.version = String(version);
  } catch (_e) { /* version 读不出来就省略，不能让通知把检查拖失败 */ }
  return payload;
}

/**
 * 字符串原样保留；{version, note}[] 收成纯字符串字段；其余丢掉。
 * @param {unknown} notes
 * @returns {string | Array<{version: string, note: string}> | undefined}
 */
function cloneSafeReleaseNotes(notes) {
  if (typeof notes === 'string') return notes;
  if (!Array.isArray(notes)) return undefined;
  /** @type {Array<{version: string, note: string}>} */
  const out = [];
  for (const item of notes) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
    const it = /** @type {Record<string, unknown>} */ (item);
    const version = it.version;
    const note = it.note;
    if (typeof version !== 'string' && typeof version !== 'number') continue;
    if (note != null && typeof note !== 'string' && typeof note !== 'number') continue;
    out.push({ version: String(version), note: note == null ? '' : String(note) });
  }
  return out;
}

/** @param {unknown} info @returns {Record<string, unknown>} */
function cloneSafeUpdateNotice(info) {
  try {
    const payload = cloneSafeVersion(info);
    const notes = cloneSafeReleaseNotes(info && typeof info === 'object' ? /** @type {Record<string, unknown>} */ (info).releaseNotes : undefined);
    if (notes !== undefined) payload.releaseNotes = notes;
    return payload;
  } catch (_e) {
    return {};
  }
}

/** @param {unknown} progressObj @returns {{ percent: number, bytesPerSecond: number }} */
function cloneSafeProgress(progressObj) {
  const src = progressObj && typeof progressObj === 'object' ? /** @type {Record<string, unknown>} */ (progressObj) : {};
  let percent = 0;
  let bytesPerSecond = 0;
  try {
    const p = Number(src.percent);
    const b = Number(src.bytesPerSecond);
    if (Number.isFinite(p)) percent = Math.round(p);
    if (Number.isFinite(b)) bytesPerSecond = b;
  } catch (_e) { /* 进度读不出来就发 0 */ }
  return { percent, bytesPerSecond };
}

/** @param {unknown} info @returns {{ message: string, manualUrl: string|null }} */
function cloneSafeFailure(info) {
  /** @type {{ message: string, manualUrl: string|null }} */
  const payload = { message: '', manualUrl: null };
  if (!info || typeof info !== 'object') return payload;
  try {
    const it = /** @type {Record<string, unknown>} */ (info);
    if (typeof it.message === 'string') payload.message = it.message;
    if (typeof it.manualUrl === 'string') payload.manualUrl = it.manualUrl;
  } catch (_e) { /* 失败通知本身不许再抛 */ }
  return payload;
}

/** 更新事件的唯一出口。通道名保持字面量，契约扫描认的是 safeSend('…')。 */
/** @param {string} channel @param {unknown} [payload] */
function safeSend(channel, payload) {
  let wins;
  try {
    const { BrowserWindow } = require('electron');
    wins = typeof BrowserWindow.getAllWindows === 'function' ? BrowserWindow.getAllWindows() : [];
  } catch (err) {
    logger.warn(`[Updater] 通知渲染层失败 (${channel}): ${errMsg(err)}`);
    return;
  }
  if (!Array.isArray(wins)) return;
  for (const win of wins) {
    try {
      if (!win || (typeof win.isDestroyed === 'function' && win.isDestroyed())) continue;
      const wc = win.webContents;
      if (!wc || typeof wc.send !== 'function') continue;
      if (typeof wc.isDestroyed === 'function' && wc.isDestroyed()) continue;
      if (payload === undefined) wc.send(channel);
      else wc.send(channel, payload);
    } catch (err) {
      logger.warn(`[Updater] 通知渲染层失败 (${channel}): ${errMsg(err)}`);
    }
  }
}

autoUpdater.on('checking-for-update', () => {
  logger.log('[Updater] Checking for updates...');
});

autoUpdater.on('update-available', (/** @type {unknown} */ info) => {
  const payload = cloneSafeUpdateNotice(info);
  logger.log('[Updater] Update available:', payload.version);
  safeSend('update-available', payload);
});

autoUpdater.on('update-not-available', () => {
  logger.log('[Updater] No updates available');
  safeSend('update-not-available');
});

autoUpdater.on('download-progress', (/** @type {unknown} */ progressObj) => {
  safeSend('update-download-progress', cloneSafeProgress(progressObj));
});

autoUpdater.on('update-downloaded', (/** @type {unknown} */ info) => {
  const payload = cloneSafeVersion(info);
  logger.log('[Updater] Downloaded:', payload.version);
  safeSend('update-downloaded', payload);
});

// 用户主动触发标志：初始静默自检的失败只写日志，不打扰用户；
// 仅用户手动"检查更新"失败时才弹窗提示
let _userInitiated = false;
// 受控流程（重试 + 镜像兜底）是否在飞。electron-updater 每次尝试失败都会
// emit('error') 后才 reject，而一次检查最多有 5 次尝试 —— 事件若在流程在飞时
// 直接弹窗，用户看到的就是「第 1 次尝试失败」被冒充成「更新失败」，
// 而镜像兜底还在后台跑（实测：截图那次正是这条路径）。
let _flowInFlight = false;
// 本轮是否真的试过镜像源：措辞要跟着事实走，否则「已自动重试多次」变成假话
let _mirrorTried = false;
// 本轮镜像是否被信任闸门拦下（产物未签名 ⇒ 签名校验空转 ⇒ 镜像不可信）。
// 与 _mirrorTried 分开记，因为两者的用户文案不同：前者是「试过但都不通」，
// 后者是「压根没试，因为装了它也不可信」。
let _mirrorBlocked = false;

/**
 * 失败出口的唯一派生点：文案 + 手动下载入口。
 *
 * 三条出口（事件弹窗、检查返回值、下载返回值）各自判一次"该不该给按钮"必然漂移，
 * 所以判据只写在这一个函数里。URL 派生自 app-update.yml（见 updateMirror.js），
 * 拿不到就不给 —— 那时文案自动退回"或到 GitHub Releases 页面手动下载"，
 * 而不是指向一个不存在的按钮。
 */
/** @param {unknown} err */
function errMsg(err) { return err instanceof Error ? err.message : String(err); }

/** @param {unknown} err */
function manualFailureInfo(err) {
  const manualUrl = isNetworkFailure(err) ? getReleasesPageUrl() : null;
  return {
    manualUrl,
    message: describeUpdateError(/** @type {Error} */ (err), {
      mirrorTried: _mirrorTried,
      mirrorBlocked: _mirrorBlocked,
      manualAvailable: !!manualUrl,
    }),
  };
}

autoUpdater.on('error', (err) => {
  logger.warn('[Updater] Error:', errMsg(err));
  if (!shouldReportEventError({ userInitiated: _userInitiated, flowInFlight: _flowInFlight })) return;
  safeSend('update-error', cloneSafeFailure(manualFailureInfo(err)));
});

// ── 镜像兜底 ──────────────────────────────────────────
// GitHub 直连在部分网络下间歇性全灭（实测检查更新 3 连败）。
// 直连耗尽重试后，逐个尝试镜像 feed（派生自 app-update.yml，见 updateMirror.js）。
// 镜像路径每次只做一次尝试：镜像本身是兜底，多试只会让用户等更久。
//
// 但镜像不是无条件可用的：产物无 publisherName ⇒ 更新签名校验空转 ⇒
// 镜像提供的安装包无从验证。此时 useMirrorFeed 抛 UntrustedMirrorError，
// 镜像**不参与**本轮兜底，措辞也必须跟着改成「镜像因未签名而停用」，
// 不能说「镜像源均已试过」——那句话在这种情况下是假话。
/** @param {string} label @returns {Promise<boolean>} */
async function tryMirrorFeeds(label) {
  const feeds = getMirrorFeeds();
  if (!feeds.length) return false;
  for (let i = 0; i < feeds.length; i++) {
    try {
      logger.warn(`[Updater] ${label}：直连失败，尝试镜像源 ${i + 1}/${feeds.length}`);
      useMirrorFeed(autoUpdater, feeds[i]);
      // useMirrorFeed 内部给 autoUpdater.channel 赋值，其 setter 会把 allowDowngrade
      // 改成 true —— 但「切回稳定通道不自动降级安装」是硬约束（FR-C3），
      // 所以在镜像切换之后立刻把它按回来，不让兜底路径把降级保护洗掉。
      autoUpdater.allowDowngrade = false;
      _mirrorTried = true;
      await autoUpdater.checkForUpdates();
      return true;
    } catch (err) {
      const code = err && typeof err === 'object' ? /** @type {{code?: string}} */ (err).code : undefined;
      if (code === 'ERR_UPDATE_MIRROR_UNTRUSTED') {
        // 信任闸门拦下 —— 这是配置事实，不是「某个镜像挂了」。整轮都不再试：
        // 换另一个镜像源同样无 publisherName 可用，试下去只是让用户多等。
        _mirrorBlocked = true;
        logger.warn(`[Updater] 镜像兜底已停用: ${errMsg(err)}`);
        return false;
      }
      _mirrorTried = true;
      logger.warn(`[Updater] 镜像源 ${i + 1} 失败: ${errMsg(err)}`);
    }
  }
  return false;
}

// ── Beta 更新通道（FR-C3）───────────────────────────────
// 稳定用户永远走稳定通道；只有用户在「设置 → 关于」明确打开「参与测试版（beta）
// 更新」后，主进程才把 allowPrerelease 置 true。开关状态持久化在 prefs.json 的
// betaUpdatesEnabled 键，属于可携偏好（不含凭证/本机路径，备份导出导入两侧可过）。
//
// 当前版本号优先取 autoUpdater 已解析的 currentVersion（semver 对象），
// 其次取 electron app.getVersion()；测试环境下两者都可能缺，缺了不影响开关落定。
function readCurrentVersion() {
  try {
    const v = autoUpdater.currentVersion;
    if (typeof v === 'string' && v) return v;
    if (v && typeof v.version === 'string' && v.version) return v.version;
  } catch (_e) { /* 读不到就退回 app 版本 */ }
  try {
    const { app } = require('electron');
    if (app && typeof app.getVersion === 'function') return String(app.getVersion() || '');
  } catch (_e) { /* 无 electron app（测试）不影响通道开关 */ }
  return '';
}

function readBetaPref() {
  try {
    return prefs.get(BETA_PREF_KEY, false) === true;
  } catch (_e) {
    return false;
  }
}

/**
 * 按偏好把通道开关重新落定到 autoUpdater。
 * 每次检查前都调用（见 check-for-update 与 initUpdater）：镜像兜底等路径会经
 * channel setter 把 allowDowngrade 改成 true，只在切换开关时设置一次会被洗掉。
 */
function applyChannelFromPrefs() {
  return applyUpdateChannel(autoUpdater, {
    betaOptIn: readBetaPref(),
    currentVersion: readCurrentVersion(),
  });
}

// ── IPC 端点（直连失败自动落镜像）──────────────────────
handle('get-update-channel', () => {
  const state = resolveUpdateChannel({
    betaOptIn: readBetaPref(),
    currentVersion: readCurrentVersion(),
  });
  return {
    beta: state.beta,
    allowPrerelease: state.allowPrerelease,
    allowDowngrade: state.allowDowngrade,
    currentIsPrerelease: state.currentIsPrerelease,
  };
});

handle('set-update-channel', (_, beta) => {
  const want = beta === true;
  prefs.set(BETA_PREF_KEY, want);
  const state = applyUpdateChannel(autoUpdater, {
    betaOptIn: want,
    currentVersion: readCurrentVersion(),
  });
  logger.log(`[Updater] 更新通道：beta=${state.beta} allowPrerelease=${state.allowPrerelease} allowDowngrade=${state.allowDowngrade}`);
  return {
    success: true,
    beta: state.beta,
    allowPrerelease: state.allowPrerelease,
    allowDowngrade: state.allowDowngrade,
    currentIsPrerelease: state.currentIsPrerelease,
  };
});

handle('check-for-update', async () => {
  _userInitiated = true;
  _flowInFlight = true;
  _mirrorTried = false;
  _mirrorBlocked = false;
  // 本轮检查的通道开关必须按当前偏好重新落定：一次镜像兜底或外部改写后，
  // allowDowngrade 可能已被置 true，不能等到下次切换开关才纠正。
  applyChannelFromPrefs();
  try {
    try {
      await checkForUpdatesWithRetry();
    } catch (err) {
      if (!(await tryMirrorFeeds('检查更新'))) throw err;
    }
    return { success: true };
  } catch (err) {
    // 最终结论只从这里出（渲染层措辞「检查失败：」）——事件路径在流程在飞时
    // 被 shouldReportEventError 压掉，就是为了不让第 1 次尝试的失败抢跑这里。
    const info = manualFailureInfo(err);
    return { success: false, error: info.message, manualUrl: info.manualUrl };
  } finally {
    _userInitiated = false;
    _flowInFlight = false;
  }
});

// 下载完成标记：quitAndInstall 只能在更新包确实下载完之后调用。
// 旧实现无条件返回 success，用户点「重启安装」时可能什么都没装（m-10）。
let _downloaded = false;

handle('download-update', async () => {
  _flowInFlight = true;
  _downloaded = false;
  try {
    try {
      await withRetry(() => autoUpdater.downloadUpdate(), {
        delays: DOWNLOAD_DELAYS,
        onAttempt: (err, attempt, total) => {
          logger.warn(`[Updater] 下载更新失败（${attempt}/${total}）: ${err instanceof Error ? err.message : String(err)}`);
        },
      });
    } catch (err) {
      // 切镜像 feed 后必须重新 check 一次：downloadUpdate 用的是最近一次
      // check 解析出的 provider，只换 feed 不重查会继续走旧的 GitHub 通道
      if (!(await tryMirrorFeeds('下载更新'))) throw err;
      await autoUpdater.downloadUpdate();
    }
    _downloaded = true;
    return { success: true };
  } catch (err) {
    const info = manualFailureInfo(err);
    return { success: false, error: info.message, manualUrl: info.manualUrl };
  } finally {
    _flowInFlight = false;
  }
});

handle('restart-and-install', async () => {
  if (!_downloaded) {
    // 没下载完就 quitAndInstall 等于应用退出后什么都没发生，用户会以为装上了。
    return { success: false, error: '更新包尚未下载完成，请先下载更新' };
  }
  autoUpdater.quitAndInstall();
  return { success: true };
});

/**
 * 初始化自动更新
 * 启动时检查一次（不自动下载），后续用户手动触发
 */
function initUpdater() {
  // 冒烟包（build/smoke.config.cjs 的 publish: null）与开发态产物里没有
  // resources/app-update.yml —— electron-updater 读不到就抛 ENOENT，套上
  // withRetry 后一次启动连刷 4 条 WARN（3 次重试 + Initial check failed）。
  // 这不是网络故障：配置文件根本不存在，重试没有意义。启动前先探测，
  // 缺失即一行 info 静默跳过。正式发布包（build/config.cjs 有 publish 段）
  // 始终携带该文件，不受影响。
  const fs = require('fs');
  const path = require('path');
  const feedConfig = path.join(process.resourcesPath, 'app-update.yml');
  if (!fs.existsSync(feedConfig)) {
    logger.log('[Updater] app-update.yml 缺失（开发/冒烟包），跳过自动更新检查');
    return;
  }
  // 启动静默自检前先把用户选的通道落定（默认稳定通道 allowPrerelease=false）
  applyChannelFromPrefs();
  checkForUpdatesWithRetry().catch((err) => {
    logger.warn('[Updater] Initial check failed:', err.message);
  });
}

module.exports = { initUpdater };
