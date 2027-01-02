/**
 * IPC 组装根（M2-T5：从 main/index.js 抽出 registerAllIpcHandlers）
 *
 * 只做「装配」：把各 IPC 域模块、队列引擎能力接起来。
 * 所有跨域能力（队列 / 播放队列 / 曲库监听 / Electron 端口）都由调用方显式注入，
 * 本模块不读取共享上下文（context.getCtx() 已清零，仅剩 app）。
 *
 * 硬性约定：
 *   - 通道名、参数、注册顺序与拆分前完全一致（MCP 自启必须在所有 register 之后）。
 *   - 日志文案不变。
 */

/**
 * @typedef {Object} IpcDeps
 * @property {import('electron').App} app
 * @property {import('electron').Dialog} dialog
 * @property {import('electron').Shell} shell
 * @property {typeof import('electron').BrowserWindow} BrowserWindow
 * @property {{register: Function}} ipcWindow
 * @property {{register: Function}} ipcSearch
 * @property {{register: Function}} ipcDownload
 * @property {{register: Function}} ipcCookie
 * @property {{register: Function}} ipcLibrary
 * @property {{register: Function}} ipcPrefs
 * @property {{register: Function}} ipcCheckLocal
 * @property {{register: Function}} ipcHistory
 * @property {{register: Function}} ipcPlaylist
 * @property {{register: Function}} ipcDownloadTemplates
 * @property {{register: Function, runCloudSyncNow: (opts: {signal?: AbortSignal, report?: (update: {done?: number, total?: number}) => void}) => Promise<{success?: boolean, error?: string}|null|undefined>}} ipcCloudSync
 * @property {{register: Function, startIfEnabled: () => Promise<unknown>}} ipcMcp
 * @property {{register: Function}} ipcHeartbeat
 * @property {{drain: () => string[]}|null} openFiles
 * @property {{
 *   getQueue: () => unknown[],
 *   persistQueue: () => unknown,
 *   processQueue: () => unknown,
 *   requestCancel: (taskId: string) => unknown,
 *   setPaused: (paused: boolean) => unknown,
 *   isPaused: () => boolean
 * }} downloadQueueEngine
 * @property {{setDir: (dir: string|null) => void}} libraryWatcher
 * @property {unknown} downloadProgressPort
 * @property {(data: import('../playQueue').PlayQueueData) => void} persistPlayQueue
 * @property {() => unknown} loadPersistedPlayQueue
 * @property {{log: (msg: string) => void, warn: (msg: string, err?: unknown) => void, error: (msg: string, err?: unknown) => void}} logger
 * @property {{get: (key: string) => unknown}} prefs
 * @property {typeof import('../tray')} trayMod
 * @property {{updateGlobalShortcutsEnabled: (enabled: boolean) => void}} globalShortcuts
 * @property {{update: (playState: {isPlaying?: boolean}) => boolean}} taskbarControls
 * @property {(channel: string, handler: (event: unknown, ...args: never[]) => unknown) => void} ipcHandle
 * @property {(channel: string, handler: (event: unknown, ...args: never[]) => unknown) => void} ipcOn
 * @property {Function} initContext
 * @property {() => unknown} mainWindowGetter
 */

function registerAllIpcHandlers(deps = /** @type {IpcDeps} */ ({})) {
  const {
    app, dialog, shell, BrowserWindow,
    ipcWindow, ipcSearch, ipcDownload, ipcCookie, ipcLibrary, ipcPrefs, ipcCheckLocal,
    ipcHistory, ipcPlaylist,
    ipcDownloadTemplates, ipcCloudSync, ipcMcp,
    ipcHeartbeat,
    openFiles,
    downloadQueueEngine, libraryWatcher, downloadProgressPort,
    persistPlayQueue, loadPersistedPlayQueue,
    logger, prefs, trayMod, globalShortcuts, taskbarControls,
    ipcHandle, ipcOn, initContext, mainWindowGetter,
  } = deps;
  const thumbar = taskbarControls || require('../thumbar');

  // 必须先 init context，再 register（其他域 handler 仍通过共享上下文拿状态；
  // 下载队列域自 M1.1-C 起改为显式注入，见下方 ipcDownload 的注册调用。
  // 关键：传 getter 而不是值，否则 mainWindow / downloadQueue 在 createWindow 之后
  // 才赋值时，子模块里永远是 undefined。
  initContext({
    getMainWindow:    mainWindowGetter,
    app,
    getDownloadQueue: () => (downloadQueueEngine ? downloadQueueEngine.getQueue() : []),
  });

  // 本地曲库目录监听（watcher 由 main/index.js 创建并注入）：
  // 变动防抖后推送 local-library-changed，渲染层重走增量扫描。
  try { const d = prefs.get('localDirPath'); libraryWatcher.setDir(typeof d === 'string' ? d : null); } catch (_e) { /* 无历史目录则不监听 */ }
  /** @param {unknown} dir */
  const setLibraryWatchDir = (dir) => { if (libraryWatcher) libraryWatcher.setDir(typeof dir === 'string' ? dir : null); };

  ipcWindow.register({ port: { BrowserWindow, dialog, shell, app } });
  const searchDomain = require('./search/domain');
  const { createInfra: createSearchInfra } = require('./search/infra');
  const searchInfra = createSearchInfra();
  ipcSearch.register({ domain: searchDomain, infra: searchInfra });
  // 统一后台任务：job-start / job-cancel + job-progress / job-finished 推送
  /** @type {Record<string, (ctx: {signal: AbortSignal, report: (update: {done?: number, total?: number}) => void}) => Promise<unknown>>} */
  const jobRunners = {
    'probe-sources': ({ signal, report }) => searchDomain.probeSources({
      api: searchInfra.api,
      logger,
      signal,
      report,
    }),
    'cloud-sync': async ({ signal, report }) => {
      const result = await ipcCloudSync.runCloudSyncNow({ signal, report });
      if (signal && signal.aborted) {
        const err = new Error('任务已取消');
        err.name = 'AbortError';
        throw err;
      }
      if (result && result.success) return result;
      throw new Error((result && result.error) || '同步失败');
    },
  };
  const jobManager = require('./jobs').register({
    logger,
    runners: jobRunners,
  });
  // M1.1-C：队列域能力在装配层一次性读取，handler 内不再 require context。
  // 引用全部是「延迟求值闭包」：此时引擎已创建，但队列内容仍按调用时取。
  ipcDownload.register({
    queue: {
      getQueue: () => downloadQueueEngine.getQueue(),
      persistQueue: () => downloadQueueEngine.persistQueue(),
      processQueue: () => downloadQueueEngine.processQueue(),
      requestCancel: (/** @type {string} */ taskId) => downloadQueueEngine.requestCancel(taskId),
      setPaused: (/** @type {boolean} */ v) => downloadQueueEngine.setPaused(v),
      isPaused: () => downloadQueueEngine.isPaused(),
      progress: downloadProgressPort,
    },
  });
  const playlistDomain = require('./playlist/domain');
  const { createInfra: createPlaylistInfra } = require('./playlist/infra');
  // 同一份 infra 同时给歌单域与心动模式（红心歌单读同一份 prefs）
  const playlistInfra = createPlaylistInfra();
  ipcPlaylist.register({ domain: playlistDomain, infra: playlistInfra });
  ipcCookie.register();
  // 曲库域：目录监听与投递通道显式注入（M2-T5 起不再经 context 中转）
  const libraryJobs = /** @type {{runners?: Record<string, (ctx: unknown) => Promise<unknown>>}|null|undefined} */ (ipcLibrary.register({ port: { shell }, setLibraryWatchDir }));
  for (const [kind, run] of Object.entries((libraryJobs && libraryJobs.runners) || {})) {
    jobManager.register(kind, run);
  }
  require('./openFiles')({ openFiles });
  ipcPrefs.register();
  // 音源插件（内置源清单 + 用户音源导入/启停/删除）
  require('./sourcePlugins').register();
  // 听歌记录（Last.fm / ListenBrainz）：凭证与出网都留在主进程
  require('./scrobble').register();
  // 渲染层未捕获错误：主进程落日志（崩溃归口与 crash.js / rejectionGuard.js 一致）
  require('./rendererLog').register({ logger });
  ipcCheckLocal.register();
  ipcHistory.register();
  // 默认下载目录的解析留在组装根：downloadTemplates 不再 require('electron')
  ipcDownloadTemplates.register({ getMusicDir: () => app.getPath('music') });
  ipcCloudSync.register({
    showSaveDialog: dialog.showSaveDialog.bind(dialog),
    showOpenDialog: dialog.showOpenDialog.bind(dialog),
    getUserDataDir: () => app.getPath('userData'),
    // P0-1：非回环明文 http 同步的原生授权。渲染层无法伪造/自动接受 OS 对话框；
    // 默认焦点在「取消」，Esc/回车都不会误放行。批准结果由 cloudSync 写入主进程独占登记表。
    /** @param {{origin: string}} opts */
    confirmInsecureHttp: async ({ origin }) => {
      const res = await dialog.showMessageBox({
        type: 'warning',
        buttons: ['取消', '允许并继续'],
        defaultId: 0,
        cancelId: 0,
        noLink: true,
        title: '揽乐 · 不安全的同步连接',
        message: `将通过明文 HTTP 向 ${origin} 发送 WebDAV 账号密码`,
        detail: 'HTTP 不加密，同一网络下可被嗅探。仅当你确认这是自己的 NAS / 局域网存储并了解风险时才允许。该主机授权后，后续同步不再询问。',
      });
      return !!(res && res.response === 1);
    },
  });
  ipcMcp.register({ port: { app } });
  // 诊断包导出（设置 → 高级）：模块内部 require，不改动 deps 组装契约
  const ipcDiagnostics = require('./diagnostics');
  ipcDiagnostics.register({
    showSaveDialog: dialog.showSaveDialog.bind(dialog),
    getAppVersion: () => app.getVersion(),
    // FR-E2：崩溃/异常退出摘要。只读 session-state.json 与 CrashDumps 目录名，
    // 不把任何绝对路径交给渲染层与诊断包。
    getCrashInfo: () => {
      const fsSync = require('fs');
      const pathMod = require('path');
      const sessionMarker = require('../sessionMarker');
      const userData = app.getPath('userData');
      const summary = sessionMarker.readSummary(fsSync, pathMod.join(userData, 'session-state.json'));
      /** @type {{total: number, dumps: Array<{name: string, size: number, mtime: string|null}>}} */
      let dumps = { total: 0, dumps: [] };
      try {
        dumps = sessionMarker.listCrashDumps(fsSync, pathMod.join(userData, 'CrashDumps'));
      } catch (_e) { /* 目录不存在或不可读：按 0 报 */ }
      return { ...summary, dumpCount: dumps.total, dumps: dumps.dumps };
    },
  });
  // MCP 依赖各 ipc 模块已把 handler 挂进注册表，必须在全部 register 之后自启
  ipcMcp.startIfEnabled().catch(e => logger.warn('[mcp] 自启失败:', e));

  // 心动模式：红心歌单作种子，网关复用 api/recommendations 单例（与首页推荐同源）
  ipcHeartbeat.register({
    getFavorites: () => {
      const playlists = playlistDomain.ensureFavorites(playlistInfra.prefs.loadUserPlaylists());
      const fav = playlists.find((p) => p && p.id === playlistDomain.FAVORITES_ID);
      return fav && Array.isArray(fav.songs) ? fav.songs : [];
    },
    gateway: require('../../api/recommendations'),
  });

  // ── 播放队列持久化 IPC ─────────────────────────────
  ipcHandle('save-play-queue', (_, data) => {
    persistPlayQueue(data);
    return { ok: true };
  });
  ipcHandle('load-play-queue', () => {
    return loadPersistedPlayQueue() || { queue: [] };
  });

  // ── 系统托盘 IPC ───────────────────────────────────
  ipcOn('tray-update-play-state', (_, playState) => {
    trayMod.updateTrayMenu(playState);
    try { thumbar.update(playState); } catch (_e) { /* 缩略图按钮失败不影响托盘 */ }
  });

  // ── 全局快捷键开关（设置页实时切换）─────────────────
  ipcOn('set-global-shortcuts', (_, enabled) => {
    globalShortcuts.updateGlobalShortcutsEnabled(!!enabled);
    logger.log(`[shortcuts] 全局媒体键: ${enabled ? '已启用' : '已停用'}`);
  });

  // ── 版本查询 IPC ───────────────────────────────────
  ipcHandle('get-version', () => {
    const pkg = require('../../../package.json');
    const version = pkg.version || '1.0.0';
    const commit = process.env.npm_config_git_commit || '';
    return commit ? `${version} (${commit.slice(0, 7)})` : version;
  });
}

// ⚠️ 新增 IPC 请写进 src/main/ipc 下的模块，并通过 register.js 的 handle/on 注册：
// 通道与参数规格统一声明在 src/shared/ipcContract.js（契约未声明会启动即抛，
// test/ipc-contract.test.js 常驻对账，勿再裸用 ipcMain）

module.exports = { registerAllIpcHandlers };
