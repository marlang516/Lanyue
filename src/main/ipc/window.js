/**
 * 窗口控制 / 文件系统 / 迷你播放器 / 桌面歌词 IPC
 *
 * 注册：window-minimize / window-maximize / window-close / select-dir /
 *      get-default-dir / open-folder / open-external /
 *      open-mini-player / mini-toggle-play / mini-next / mini-prev / mini-close /
 *      open-desktop-lyric / desktop-lyric-close / desktop-lyric-lock /
 *      desktop-lyric-update / desktop-lyric-sync
 *
 * 舞台投桌面沿用桌面歌词这一扇窗：透明、点击穿透、不抢焦点。
 * 不改系统壁纸，也不把窗口挂进桌面宿主。
 * 舞台上只有关闭钮能打开一个点击孔，其余区域仍然穿透。
 */

const { handle, on } = require('./register');
const { buildContractArg } = require('../../shared/ipcContract');
const { defaultDownloadDir } = require('../../shared/downloadDefaults');
const {
  isDesktopLyricLayout, desktopLyricSize,
} = require('../../shared/desktopLyricWindow');
const path = require('path');
const { getMainWindow } = require('../context');
const playCache = require('../playCache');
const approvedDirs = require('../approvedDirs');
const senderTrust = require('./senderTrust');
const logger = require('../../utils/logger');
const prefs = require('../../utils/prefs');
// 主进程即 UI 线程：文件 IO 必须异步
const fsa = require('../../utils/fsAsync');

/**
 * @typedef {Object} WindowPort
 * @property {typeof import('electron').BrowserWindow} [BrowserWindow]
 * @property {typeof import('electron').dialog} [dialog]
 * @property {typeof import('electron').shell} [shell]
 * @property {typeof import('electron').app} [app]
 * @property {typeof import('electron').screen} [screen]
 */

// 端口注入：由外部（main/index.js）提供 electron 能力，未注入时回退到直取 electron
/** @type {WindowPort} */
let _port = {};
/** @param {WindowPort|null|undefined} port */
function setWindowPort(port) { _port = port || {}; }

function _BrowserWindow() {
  const bw = _port.BrowserWindow;
  if (bw) return bw;
  return require('electron').BrowserWindow;
}
function _dialog() {
  const d = _port.dialog;
  if (d && (typeof d.showOpenDialog === 'function' || typeof d.showMessageBox === 'function')) return d;
  return require('electron').dialog;
}
function _shell() {
  const s = _port.shell;
  if (s && typeof s.showItemInFolder === 'function') return s;
  return require('electron').shell;
}
function _app() {
  const a = _port.app;
  if (a && typeof a.getPath === 'function') return a;
  return require('electron').app;
}

/**
 * 应用根目录：打包后是 <app>/app.asar，开发态是仓库根。
 * 二级窗口的页面与 preload 在构建产物里固定位于 <root>/dist 下，不能按
 * 源文件目录（src/main/ipc）或打包后入口目录（dist/main）的相对层级去拼。
 */
function appRoot() {
  const a = _app();
  if (a && typeof a.getAppPath === 'function') {
    try {
      const p = a.getAppPath();
      if (p) return p;
    } catch (_e) { /* 单测或启动早期取不到时走回退 */ }
  }
  return path.resolve(__dirname, '../..');
}

/**
 * @param {string} name
 * @returns {string}
 */
function rendererPagePath(name) {
  return path.join(appRoot(), 'dist', 'renderer', name);
}

function secondaryPreloadPath() {
  return path.join(appRoot(), 'dist', 'preload', 'preload-secondary.js');
}

/**
 * 页面加载失败时留下可排查的日志，避免静默白窗
 * @param {import('electron').BrowserWindow|null} win
 * @param {string} label
 */
function watchPageLoad(win, label) {
  if (!win || !win.webContents || typeof win.webContents.on !== 'function') return;
  win.webContents.on('did-fail-load', (_event, code, desc, url) => {
    logger.warn(`[window] ${label} 页面加载失败 (${code} ${desc}): ${url}`);
  });
}

/** @type {import('electron').BrowserWindow|null} */
let miniPlayerWin = null;
/** @type {import('electron').BrowserWindow|null} */
let desktopLyricWin = null;
/** @type {'lyric' | 'stage'} */
let desktopLyricMode = 'lyric';
/** @type {'single'|'double'|'scroll'} 桌面歌词条当前版式：决定窗口高度（也就是正文命中区域） */
let desktopLyricLayout = 'scroll';

function _screen() {
  if (_port.screen && typeof _port.screen.getPrimaryDisplay === 'function') return _port.screen;
  try {
    const screen = require('electron').screen;
    if (screen && typeof screen.getPrimaryDisplay === 'function') return screen;
  } catch (_e) { /* 单测里没有 electron */ }
  return null;
}

/**
 * @typedef {Object} WorkAreaLike
 * @property {number|undefined} [width]
 * @property {number|undefined} [height]
 * @property {number|undefined} [x]
 * @property {number|undefined} [y]
 */

/** @param {{ getPrimaryDisplay?: () => { workArea?: WorkAreaLike, bounds?: WorkAreaLike } } | null | undefined} screen */
function desktopWorkArea(screen) {
  let area = null;
  try {
    const display = screen && typeof screen.getPrimaryDisplay === 'function'
      ? screen.getPrimaryDisplay()
      : null;
    area = display && (display.workArea || display.bounds);
  } catch (_e) {
    area = null;
  }
  const width = area ? Number(area.width) : 0;
  const height = area ? Number(area.height) : 0;
  if (area && width > 0 && height > 0) {
    return { x: Number(area.x) || 0, y: Number(area.y) || 0, width, height };
  }
  return { x: 0, y: 0, width: 1280, height: 720 };
}

/**
 * 舞台投到桌面时的窗口规格。独立透明窗，不是系统壁纸，也不挂进桌面宿主。
 * @param {{ x?: number, y?: number, width?: number, height?: number } | null | undefined} workArea
 */
function desktopStageSpec(workArea) {
  const width = workArea ? Number(workArea.width) : 0;
  const height = workArea ? Number(workArea.height) : 0;
  const bounds = workArea && width > 0 && height > 0
    ? { x: Number(workArea.x) || 0, y: Number(workArea.y) || 0, width, height }
    : { x: 0, y: 0, width: 1280, height: 720 };
  return {
    mode: 'stage',
    independent: true,
    transparent: true,
    frame: false,
    focusable: false,
    clickThrough: true,
    skipTaskbar: true,
    show: 'inactive',
    alwaysOnTop: true,
    hasShadow: false,
    resizable: false,
    wallpaper: false,
    hostInjection: false,
    bounds,
  };
}

/**
 * 把已经存在的桌面歌词窗收成歌词条，或铺成穿透的舞台。
 * 舞台模式只 showInactive，不 focus、不 show。
 * @param {import('electron').BrowserWindow|null} win
 * @param {'lyric' | 'stage'} mode
 * @param {{ x?: number, y?: number, width?: number, height?: number } | null | undefined} workArea
 * @returns {object|null}
 */
function presentDesktopLyric(win, mode, workArea) {
  if (!win || (typeof win.isDestroyed === 'function' && win.isDestroyed())) return null;
  if (mode === 'stage') {
    const spec = desktopStageSpec(workArea);
    if (typeof win.setFocusable === 'function') win.setFocusable(false);
    if (typeof win.setBounds === 'function') win.setBounds(spec.bounds);
    if (typeof win.setAlwaysOnTop === 'function') win.setAlwaysOnTop(true);
    if (typeof win.setSkipTaskbar === 'function') win.setSkipTaskbar(true);
    // 整窗穿透，但转发移动：关闭钮靠 mouseenter 打开点击孔。
    // 不带 forward 的话渲染层收不到移动，按钮永远点不中。
    // 歌词控制条的 lock / set-ignore 在舞台模式下仍然被丢掉，抢不回整窗。
    if (typeof win.setIgnoreMouseEvents === 'function') {
      win.setIgnoreMouseEvents(true, { forward: true });
    }
    if (typeof win.showInactive === 'function') win.showInactive();
    return spec;
  }
  if (typeof win.setFocusable === 'function') win.setFocusable(true);
  if (typeof win.setAlwaysOnTop === 'function') win.setAlwaysOnTop(true);
  if (typeof win.setIgnoreMouseEvents === 'function') win.setIgnoreMouseEvents(false);
  const size = desktopLyricSize(desktopLyricLayout);
  if (typeof win.setSize === 'function') win.setSize(size.width, size.height);
  if (typeof win.show === 'function') win.show();
  return {
    mode: 'lyric',
    independent: true,
    transparent: true,
    focusable: true,
    clickThrough: false,
    wallpaper: false,
    hostInjection: false,
    show: 'show',
  };
}

function notifyDesktopStageClosed() {
  const main = getMainWindow();
  if (main && !main.isDestroyed() && main.webContents) {
    main.webContents.send('sync-desktop-lyric', { closed: true });
  }
}

// ── 桌面歌词窗口（舞台投射是这扇窗的另一种摆法，不是第二扇窗） ──
/**
 * @param {string} [mode]
 * @returns {import('electron').BrowserWindow}
 */
function createDesktopLyric(mode) {
  const stage = mode === 'stage';
  desktopLyricMode = stage ? 'stage' : 'lyric';
  // 记住的是上次的版式：开窗时先按它定高度，避免首帧先长后短
  try {
    const savedLayout = prefs.get('desktopLyricLayout');
    if (typeof savedLayout === 'string' && isDesktopLyricLayout(savedLayout)) {
      desktopLyricLayout = /** @type {'single'|'double'|'scroll'} */ (savedLayout);
    }
  } catch (_e) { /* 偏好未初始化时沿用默认版式 */ }
  const area = desktopWorkArea(_screen());
  if (desktopLyricWin && typeof desktopLyricWin.isDestroyed === 'function' && !desktopLyricWin.isDestroyed()) {
    presentDesktopLyric(desktopLyricWin, desktopLyricMode, area);
    if (!stage && typeof desktopLyricWin.focus === 'function') desktopLyricWin.focus();
    return desktopLyricWin;
  }
  const lyricSize = desktopLyricSize(desktopLyricLayout);
  /** @type {import('electron').BrowserWindowConstructorOptions} */
  const options = {
    width: lyricSize.width, height: lyricSize.height,
    frame: false,
    alwaysOnTop: true,
    skipTaskbar: true,
    resizable: false,
    transparent: true,
    // 点击穿透：正文区域 setIgnoreMouseEvents(true)，控制条区域在渲染层
    // 用 mouseenter/leave 切回 false（锁定的拖动条始终可点）。
    // 舞台模式整窗穿透（移动仍转发，只给关闭钮留孔），并且 focusable/show
    // 在下面改掉，避免一创建就抢焦点。
    webPreferences: {
      nodeIntegration: false,
      contextIsolation: true,
      sandbox: true,
      // C4/M2: 本窗口渲染远端歌词 —— 用最小 preload（只含歌词通道），
      // 不再暴露主窗口的 delete-file/save-cookie 等特权 IPC
      preload: secondaryPreloadPath(),
      // sandbox preload 不能 require 应用文件：IPC 契约经 argv 序列化注入
      additionalArguments: [buildContractArg('secondary')],
    },
  };
  if (stage) {
    const spec = desktopStageSpec(area);
    options.x = spec.bounds.x;
    options.y = spec.bounds.y;
    options.width = spec.bounds.width;
    options.height = spec.bounds.height;
    options.focusable = false;
    options.show = false;
    options.hasShadow = false;
  }
  // _BrowserWindow() 返回的是构造器。直接 new 包装函数会拿到构造器本身，窗建不出来。
  desktopLyricWin = new (_BrowserWindow())(options);
  // 二级窗口只登记 secondary 能力面：歌词/播放器通道之外一律在来源闸被拒
  senderTrust.trust(desktopLyricWin.webContents, 'secondary');
  // 二级窗口只加载本地固定页面，任何导航/弹窗一律拒绝
  desktopLyricWin.webContents.on('will-navigate', (event) => event.preventDefault());
  // will-navigate 不覆盖服务端 30x，跳转由 will-redirect 触发（m-5）。
  desktopLyricWin.webContents.on('will-redirect', (event) => event.preventDefault());
  desktopLyricWin.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  watchPageLoad(desktopLyricWin, 'desktop-lyric');
  desktopLyricWin.loadFile(rendererPagePath('desktop-lyric.html'));
  desktopLyricWin.webContents.on('did-finish-load', () => {
    // 通知主窗口推送当前播放状态（含 parsedLyrics）到歌词窗口
    const main = getMainWindow();
    if (main && !main.isDestroyed()) {
      main.webContents.send('sync-desktop-lyric');
    }
  });
  desktopLyricWin.on('closed', () => {
    const wasStage = desktopLyricMode === 'stage';
    desktopLyricWin = null;
    desktopLyricMode = 'lyric';
    if (wasStage) notifyDesktopStageClosed();
  });
  if (stage) presentDesktopLyric(desktopLyricWin, 'stage', area);
  return desktopLyricWin;
}

function closeDesktopLyric() {
  const win = desktopLyricWin;
  if (win && typeof win.isDestroyed === 'function' && !win.isDestroyed()) win.close();
}

/**
 * 桌面歌词条按版式调整窗口高度：窗口边界就是正文命中区域，
 * 单行/双行不必留着滚动版式的空区。舞台投桌面保持整屏规格，不参与。
 */
/**
 * @param {unknown} layout
 * @returns {boolean}
 */
function applyDesktopLyricLayout(layout) {
  if (!isDesktopLyricLayout(layout)) return false;
  const changed = layout !== desktopLyricLayout;
  desktopLyricLayout = /** @type {'single'|'double'|'scroll'} */ (layout);
  if (!changed || desktopLyricMode !== 'lyric') return false;
  const win = desktopLyricWin;
  if (!win || (typeof win.isDestroyed === 'function' && win.isDestroyed())) return false;
  if (typeof win.setSize !== 'function') return false;
  const size = desktopLyricSize(layout);
  win.setSize(size.width, size.height);
  return true;
}

/**
 * 向桌面歌词窗口推送状态（主窗口渲染层经 desktop-lyric-update 转发）
 * @param {{lyricLayout?: unknown}|null|undefined} data
 */
function syncDesktopLyric(data) {
  if (data && typeof data === 'object') applyDesktopLyricLayout(data.lyricLayout);
  if (desktopLyricWin && !desktopLyricWin.isDestroyed()) {
    desktopLyricWin.webContents.send('desktop-lyric-data', data);
  }
}

function createMiniPlayer() {
  if (miniPlayerWin && !miniPlayerWin.isDestroyed()) {
    miniPlayerWin.focus();
    return;
  }
  const main = getMainWindow();
  const [mx, my] = main ? main.getPosition() : [100, 100];
  // 尺寸与 mini-player.html 里 body 的 360×80 一致，小了右侧按钮和底部进度条会被裁掉。
  miniPlayerWin = new (_BrowserWindow())({
    width: 360, height: 80,
    x: mx, y: my,
    frame: false,
    alwaysOnTop: true,
    skipTaskbar: true,
    resizable: false,
    transparent: true,
    webPreferences: {
      nodeIntegration: false,
      contextIsolation: true,
      sandbox: true,
      // C4/M2: 迷你播放器渲染远端歌名/封面 —— 只暴露播放控制最小通道
      preload: secondaryPreloadPath(),
      // sandbox preload 不能 require 应用文件：IPC 契约经 argv 序列化注入
      additionalArguments: [buildContractArg('secondary')],
    },
  });
  senderTrust.trust(miniPlayerWin.webContents, 'secondary');
  miniPlayerWin.webContents.on('will-navigate', (event) => event.preventDefault());
  miniPlayerWin.webContents.on('will-redirect', (event) => event.preventDefault());
  miniPlayerWin.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  watchPageLoad(miniPlayerWin, 'mini-player');
  miniPlayerWin.loadFile(rendererPagePath('mini-player.html'));
  miniPlayerWin.webContents.on('did-finish-load', () => {
    // 通知主窗口推送当前播放状态到迷你播放器
    const main = getMainWindow();
    if (main && !main.isDestroyed()) {
      main.webContents.send('sync-mini-player');
    }
  });
  miniPlayerWin.on('closed', () => { miniPlayerWin = null; });
}

/**
 * 向迷你播放器推送当前播放状态
 * @param {unknown} data
 */
function syncMiniPlayer(data) {
  if (miniPlayerWin && !miniPlayerWin.isDestroyed()) {
    miniPlayerWin.webContents.send('mini-player-update', data);
  }
}

/**
 * @param {{port?: WindowPort}} [opts]
 */
function register(opts = {}) {
  const _p = opts.port || {};
  if (_p.BrowserWindow) _port.BrowserWindow = _p.BrowserWindow;
  if (_p.dialog) _port.dialog = _p.dialog;
  if (_p.shell) _port.shell = _p.shell;
  if (_p.app) _port.app = _p.app;
  on('window-minimize', () => {
    const w = getMainWindow();
    if (w && !w.isDestroyed()) w.minimize();
  });
  on('window-maximize', () => {
    const w = getMainWindow();
    if (!w || w.isDestroyed()) return;
    w.isMaximized() ? w.unmaximize() : w.maximize();
  });
  on('window-close', () => {
    const w = getMainWindow();
    if (w && !w.isDestroyed()) w.close();
  });

  // ── 迷你播放器 ──────────────────────────────────────
  on('open-mini-player', () => createMiniPlayer());

  // 渲染器推送状态到迷你播放器
  on('mini-player-update', (_, data) => syncMiniPlayer(data));

  on('mini-toggle-play', () => {
    const w = getMainWindow();
    if (w && !w.isDestroyed()) w.webContents.send('mini-toggle-play');
  });
  on('mini-next', () => {
    const w = getMainWindow();
    if (w && !w.isDestroyed()) w.webContents.send('mini-next');
  });
  on('mini-prev', () => {
    const w = getMainWindow();
    if (w && !w.isDestroyed()) w.webContents.send('mini-prev');
  });
  on('mini-close', () => {
    if (miniPlayerWin && !miniPlayerWin.isDestroyed()) {
      miniPlayerWin.close();
    }
  });

  // ── 桌面歌词 / 舞台投桌面（同一扇窗） ──────────────
  on('open-desktop-lyric', (_, mode) => {
    if (mode === 'off') {
      closeDesktopLyric();
      return;
    }
    createDesktopLyric(mode === 'stage' ? 'stage' : 'lyric');
  });

  // 主窗口渲染层推送状态到歌词窗口（歌词/进度/播放态）
  on('desktop-lyric-update', (_, data) => syncDesktopLyric(data));

  on('desktop-lyric-close', () => {
    if (desktopLyricWin && !desktopLyricWin.isDestroyed()) {
      desktopLyricWin.close();
    }
  });

  // 锁定切换（与歌词页 setLocked 的约定一致）：锁定=正文穿透鼠标、悬停控制条才恢复点击；
  // 解锁=整窗可点、可拖。舞台投射整窗穿透，这两条不能把点击或焦点抢回来。
  on('desktop-lyric-lock', (_, locked) => {
    if (desktopLyricMode === 'stage') return;
    if (desktopLyricWin && !desktopLyricWin.isDestroyed()) {
      if (locked === true) {
        desktopLyricWin.setIgnoreMouseEvents(true, { forward: true });
      } else {
        desktopLyricWin.setIgnoreMouseEvents(false);
      }
    }
  });

  // 桌面歌词窗 A-/A+：字号偏好只存在主窗口渲染层，这里只转发方向
  on('desktop-lyric-font-step', (_, dir) => {
    const main = getMainWindow();
    if (main && !main.isDestroyed() && main.webContents) {
      main.webContents.send('desktop-lyric-font-step', dir === 'down' ? 'down' : 'up');
    }
  });

  // 点击穿透切换（渲染层 mouseenter/leave 控制条时调用）
  on('desktop-lyric-set-ignore-mouse', (_, ignore) => {
    if (desktopLyricMode === 'stage') return;
    if (desktopLyricWin && !desktopLyricWin.isDestroyed()) {
      desktopLyricWin.setIgnoreMouseEvents(ignore, { forward: true });
    }
  });

  // 舞台关闭钮的点击孔。只有 open === true 才暂时接收鼠标，离开按钮必须回到穿透。
  // 不 setFocusable、不 focus、不 show：孔只解决“点得中”，不把舞台窗变成活动窗。
  on('desktop-stage-hit', (_, open) => {
    if (desktopLyricMode !== 'stage') return;
    const win = desktopLyricWin;
    if (!win || (typeof win.isDestroyed === 'function' && win.isDestroyed())) return;
    if (typeof win.setIgnoreMouseEvents !== 'function') return;
    if (open === true) win.setIgnoreMouseEvents(false);
    else win.setIgnoreMouseEvents(true, { forward: true });
  });

  // 选择下载目录
  handle('select-dir', async () => {
    const parentWin = /** @type {import('electron').BrowserWindow} */ (/** @type {unknown} */ (getMainWindow()));
    const result = await _dialog().showOpenDialog(parentWin, {
      properties: ['openDirectory'],
    });
    if (result.canceled || !result.filePaths?.length) return null;
    // C1: 经原生选器确认的目录登记为「用户批准」，下载/扫描/歌词写入
    // 等通道只接受批准集合内的路径
    approvedDirs.approve(result.filePaths[0]);
    return result.filePaths[0];
  });

  // 默认下载目录（UI 展示与真实落盘兜底同源，字面量收表 shared/downloadDefaults）
  handle('get-default-dir', () => {
    return defaultDownloadDir(_app().getPath('music'));
  });

  // 打开目录 / 外部链接（渲染层经 musicAPI invoke 调用，需 handle）
  /** @param {unknown} folder */
  const openFolderImpl = async (folder) => {
    if (!folder || typeof folder !== 'string') return { ok: false };
    // H11: 拒绝带协议前缀的伪路径（file:/http:/javascript:），仅放行
    // Windows 盘符（"C:\x"）与普通本地路径；原实现把两类判断写反了
    if (/^[a-zA-Z][a-zA-Z0-9+.-]+:/.test(folder) && !/^[a-zA-Z]:[\\/]/.test(folder)) {
      return { ok: false, error: '非法路径' };
    }
    // P1-9：协议前缀只挡"伪路径"，挡不住"合法盘符路径"——渲染层可以拿
    // `D:\` 这类任意路径做存在性探测（返回 ok 差异）并把资源管理器拉到任意
    // 目录。同一仓库 library.js 的 15 处路径通道都过了沙箱，只有这条漏网。
    //
    // 复用 approvedDirs 的既有判据（词法快筛 + 真实路径复核），不另起一套：
    // 渲染层真会送进来的目录 —— saveDir / localDirPath 这几个目录型偏好，
    // 以及原生选器选过的目录 —— 启动时都被 index.js seed 进了注册表
    // （见 DIR_PREF_KEYS），所以收窄到注册表内不会误伤任何一条真实调用点。
    const resolved = path.resolve(folder);
    if (!approvedDirs.isApprovedDir(resolved)) {
      return { ok: false, error: '路径不可访问' };
    }
    try {
      if (await fsa.exists(resolved)) {
        _shell().showItemInFolder(resolved);
      }
    } catch (e) {
      logger.warn('[window] open-folder 失败:', e instanceof Error ? e.message : e);
    }
    return { ok: true };
  };
  /** @param {unknown} url */
  const openExternalImpl = (url) => {
    if (typeof url === 'string' && /^https?:\/\//.test(url)) {
      _shell().openExternal(url);
    }
    return { ok: true };
  };
  handle('open-folder', (_, folder) => openFolderImpl(folder));
  handle('open-external', (_, url) => openExternalImpl(url));

  // 缓存管理
  handle('get-cache-size', async () => {
    const size = await playCache.getCacheSize(_app().getPath('userData'));
    return playCache.formatCacheSize(size);
  });
  handle('clear-play-cache', async () => {
    await playCache.clearAllCache(_app().getPath('userData'));
    return { cleared: true };
  });

  // 队列完成后动作：只接受枚举白名单，命令全部为常量，无任何用户可控拼接。
  // shutdown / sleep 会动系统电源，必须先在发送方窗口上确认，默认按钮是取消。
  // quit 仍直接退出（托盘/菜单的「退出」语义，不关机）。
  // 睡眠定时器通道已随旧渲染层删除，没有到点自动调用方，确认框不需要倒计时。
  handle('system-power', async (event, action) => {
    if (action === 'quit') {
      _app().quit();
      return { ok: true };
    }
    if (process.platform !== 'win32') return { ok: false, error: '仅 Windows 支持关机/睡眠' };
    if (action !== 'shutdown' && action !== 'sleep') return { ok: false, error: '未知动作' };
    const dialog = _dialog();
    if (!dialog || typeof dialog.showMessageBox !== 'function') {
      return { ok: false, error: '无法确认操作' };
    }
    const verb = action === 'shutdown' ? '关机' : '睡眠';
    /** @type {import('electron').MessageBoxOptions} */
    const opts = {
      type: 'warning',
      buttons: ['取消', verb],
      defaultId: 0,
      cancelId: 0,
      noLink: true,
      title: '揽乐',
      message: `确定要${verb}吗？`,
    };
    /** @type {import('electron').BrowserWindow|null} */
    let parent = null;
    try {
      const BW = _BrowserWindow();
      if (BW && typeof BW.fromWebContents === 'function' && event && event.sender) {
        parent = BW.fromWebContents(event.sender) || null;
      }
    } catch (_) { parent = null; }
    /** @type {import('electron').MessageBoxReturnValue|undefined} */
    let choice;
    try {
      choice = parent ? await dialog.showMessageBox(parent, opts) : await dialog.showMessageBox(opts);
    } catch (e) {
      logger.warn('[system-power] 确认框失败:', e instanceof Error ? e.message : e);
      return { ok: false, error: '无法确认操作' };
    }
    if (!choice || choice.response !== 1) return { ok: false, error: '已取消' };
    const { exec } = require('child_process');
    if (action === 'shutdown') {
      exec('shutdown /s /t 0', (err) => { if (err) logger.warn('[system-power] 关机调用失败:', err.message); });
      return { ok: true };
    }
    exec('rundll32.exe powrprof.dll,SetSuspendState 0,1,0', (err) => { if (err) logger.warn('[system-power] 睡眠调用失败:', err.message); });
    return { ok: true };
  });
}

module.exports = {
  register, setWindowPort, syncMiniPlayer, createMiniPlayer, createDesktopLyric,
  desktopStageSpec, presentDesktopLyric, rendererPagePath, secondaryPreloadPath,
};
