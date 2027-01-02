/**
 * 主窗口创建（M2-T5：从 main/index.js 抽出）
 *
 * 只负责「造窗口 + 装窗口级防护」：渲染层入口校验、导航拦截、快捷键屏蔽、
 * 关闭转托盘。生命周期/托盘/队列装配仍留在 main/index.js。
 *
 * 依赖显式注入：Electron 能力（BrowserWindow / app）与队列引用都从参数来，
 * 本模块不读取共享上下文。
 *
 * 为什么现在只剩一个渲染层入口（2026-12-04，旧渲染层整层删除）：
 *   旧层还在时，主进程靠一个环境变量在新旧两套渲染层产物之间切换，
 *   并把该变量限制在「穷举白名单目录」内 —— 因为主窗口挂着全量特权 IPC 桥，
 *   任何能被指到任意本机目录的开关，都是把攻击者页面放进特权窗口的攻击面。
 *   旧层删除后，回退分支失去存在意义：唯一该被加载的入口就是
 *   dist/renderer/index.html。入口于是从「运行期可配置 + 白名单校验」
 *   变成「编译期常量」—— **没有可配置面，就没有需要校验的面**，
 *   攻击面随开关一起消失。
 *   但入口收敛 ≠ 可以放弃校验：包内若被塞进指向包外的符号链接
 *   （供应链投毒 / 解包篡改），固定路径照样会被拐走，所以仍保留
 *   「realpath 必须仍在 dist 内」这一道。
 */

const path = require('path');
const fs = require('fs');
const { fileURLToPath } = require('url');
const { buildContractArg } = require('../shared/ipcContract');
const senderTrust = require('./ipc/senderTrust');

// dist 根：打包后 __dirname 是 <app>/dist/main，上一级即 <app>/dist。
const DIST_ROOT = path.resolve(__dirname, '..');
// 主窗口渲染层目录与入口：唯一入口，且是编译期常量（没有环境变量能改它）。
//
// ⚠️ 别把独立窗口页算进来：迷你播放器（mini-player.html）与桌面歌词
// （desktop-lyric.html）由 src/main/ipc/window.js 直接 loadFile
// dist/renderer/<page>.html，与主窗口入口是两条路径 —— 主窗口收口不影响它们。
const RENDERER_DIR = path.join(DIST_ROOT, 'renderer');
const RENDERER_ENTRY = path.join(RENDERER_DIR, 'index.html');

/**
 * target 是否严格位于 root 之下（root 自身不算）。
 * @param {string} root
 * @param {string} target
 * @returns {boolean}
 */
function isStrictlyInside(root, target) {
  const rel = path.relative(root, target);
  return rel !== '' && !rel.startsWith('..') && !path.isAbsolute(rel);
}

/**
 * 解析主窗口入口（固定 dist/renderer/index.html）。
 *
 * 为什么还要校验（入口已经是常量了）：主窗口挂着全量特权 IPC 桥
 * （写文件、读 Cookie、发起下载…），入口一旦被拐到 dist 之外，等于把任意
 * 本机 HTML 放进特权窗口。入口不再能被环境变量指走，但包内若被塞进指向包外
 * 的符号链接（供应链投毒 / 解包篡改），固定路径照样会被拐走 —— 所以仍要求
 * realpath 后仍在 dist 根内，且入口必须是个普通文件。
 *
 * 为什么「文件不存在」不算校验失败：开发态的渲染层由 vite dev server 提供，
 * dist/renderer/index.html 本来就可能不存在（loadFile 失败后由调用方回退
 * dev server URL）。把它判成非法，开发态就起不来了。
 *
 * 校验不过时返回 null —— **不回退到任何别的入口**：旧层已删除，没有第二个
 * 候选；凭空造一个「兜底入口」等于把刚收掉的可配置面又打开。
 *
 * @param {{ logger: typeof import('../utils/logger') }} deps
 * @returns {string|null} 可交给 loadFile 的绝对路径；null 表示不可加载 */
function resolveRendererEntry({ logger }) {
  try {
    if (!fs.existsSync(RENDERER_ENTRY)) return RENDERER_ENTRY; // 开发态：交给 dev server 回退
    const realRoot = fs.realpathSync(DIST_ROOT);
    const realEntry = fs.realpathSync(RENDERER_ENTRY);
    if (!isStrictlyInside(realRoot, realEntry)) {
      logger.warn('[main] 渲染层入口不在 dist 内，拒绝加载:', RENDERER_ENTRY);
      return null;
    }
    if (!fs.statSync(realEntry).isFile()) {
      logger.warn('[main] 渲染层入口不是普通文件，拒绝加载:', RENDERER_ENTRY);
      return null;
    }
    return RENDERER_ENTRY;
  } catch (e) {
    logger.warn('[main] 渲染层入口校验失败:', e instanceof Error ? e.message : String(e));
    return null;
  }
}

/** @param {string} p */
function _isAsarPath(p) {
  return /(?:^|[\\/])[^\\/]+\.asar(?:[\\/]|$)/i.test(String(p || ''));
}

/** @param {string} p @returns {string} */
function _realpathForNav(p) {
  const resolved = path.resolve(p);
  try {
    return fs.realpathSync(resolved);
  } catch (e) {
    // 打包后的 app.asar 是虚拟目录。Electron 的 fs 补丁对归档内 realpath
    // 可能原样返回，纯 Node 则 ENOENT。归档里没有可逃逸的符号链接，失败时保留词法路径，
    // 避免正常打包运行被误杀。非 asar 路径解析失败则上抛，由调用方拒绝。
    if (_isAsarPath(resolved)) return resolved;
    throw e;
  }
}

/**
 * 主窗口 file: 导航只允许渲染层入口 HTML。
 * 目标与入口都 realpath，必须是同一个文件，且入口的真实路径仍在应用根内。
 * realpath 失败（不存在、无权限、链接解不开）则拒绝。
 * @param {string|URL} rawUrl
 * @param {string} appRoot app.getAppPath()
 * @param {string} [entryPath]
 * @returns {boolean}
 */
function isAllowedMainFileNav(rawUrl, appRoot, entryPath = RENDERER_ENTRY) {
  if (!appRoot || !entryPath) return false;
  let fp;
  try {
    const u = rawUrl instanceof URL ? rawUrl : new URL(String(rawUrl));
    if (u.protocol !== 'file:') return false;
    fp = fileURLToPath(u);
  } catch (_) {
    return false;
  }
  try {
    const realRoot = _realpathForNav(appRoot);
    const realEntry = _realpathForNav(entryPath);
    const realFp = _realpathForNav(fp);
    if (path.relative(realEntry, realFp) !== '') return false;
    const rel = path.relative(realRoot, realEntry);
    return rel !== '' && !rel.startsWith('..') && !path.isAbsolute(rel);
  } catch (_) {
    return false;
  }
}

/**
 * 创建主窗口并装好窗口级防护。
 *
 * @param {object} deps
 * @param {import('electron').App} deps.app                electron app（getAppPath 用）
 * @param {typeof import('electron').BrowserWindow} deps.BrowserWindow         electron BrowserWindow 构造器（注入的是 class，Function 类型不可 new）
 * @param {typeof import('../utils/logger')} deps.logger             日志器
 * @param {(channel: string, payload?: unknown) => void} deps.safeSend         统一投递（首屏队列快照补发）
 * @param {() => unknown[]} deps.getDownloadQueue 返回当前下载队列数组
 * @param {() => { isPaused: () => boolean } | null} deps.getDownloadQueueEngine 返回队列引擎（可能为 null）
 * @param {{ isQuittingApp: () => boolean, getTray: () => import('electron').Tray|null }} deps.trayMod            托盘模块（isQuittingApp / getTray）
 * @param {number} deps.bootT0             模块加载时刻（[perf] 基准）
 * @returns {import('electron').BrowserWindow} 新建的 BrowserWindow
 */
function createWindow({
  app,
  BrowserWindow,
  logger,
  safeSend,
  getDownloadQueue,
  getDownloadQueueEngine,
  trayMod,
  bootT0,
}) {
  const win = new BrowserWindow({
    width: 1100,
    height: 720,
    minWidth: 900,
    minHeight: 600,
    frame: false,
    backgroundColor: '#1a1a2e',
    webPreferences: {
      nodeIntegration: false,
      contextIsolation: true,
      // 渲染层与 preload 均运行在 Chromium OS 沙箱内：preload 不能 require electron
      // 内置模块，IPC 契约经 argv 注入（见下方 additionalArguments），无需放宽。
      sandbox: true,
      webSecurity: true, // 启用安全策略，CORS 通过 session.defaultSession.webRequest 头部处理
      preload: path.join(__dirname, '../preload/preload.js'),
      // sandbox preload 不能 require 应用文件：IPC 契约经 argv 序列化注入
      additionalArguments: [buildContractArg('main')],
    },
    titleBarStyle: 'hidden',
    icon: path.join(__dirname, '../../assets/icon.png'),
  });

  // 主窗口是唯一持有完整 IPC 能力面的窗口；先登记再加载页面，
  // 首屏脚本的第一条 invoke 就能通过来源闸。
  senderTrust.trust(win.webContents, 'main');

  // 唯一入口：dist/renderer/index.html（编译期常量；旧层删除后不再有回退分支，
  // 也没有那个能把入口指到任意本机目录的环境变量开关）。
  // 校验不通过就什么都不加载 —— 没有第二个入口可退，凭空造兜底等于把攻击面又打开。
  const rendererEntry = resolveRendererEntry({ logger });
  if (!rendererEntry) {
    logger.warn('[main] 渲染层入口不可用，主窗口不加载任何页面');
  } else {
    logger.log('[main] 渲染层入口:', rendererEntry);
    win.loadFile(rendererEntry).then(() => {
      logger.log('[main] loadFile done');
    }).catch(err => {
      logger.warn('[main] loadFile failed:', err);
      // 开发模式下可能 dist/renderer 还没构建好
      const devUrl = process.env.VITE_DEV_SERVER_URL;
      if (devUrl) {
        if (app.isPackaged) {
          logger.warn('[main] 已打包应用忽略 VITE_DEV_SERVER_URL');
          return;
        }
        let parsedDevUrl;
        try { parsedDevUrl = new URL(devUrl); } catch (_) { parsedDevUrl = null; }
        if (!parsedDevUrl
          || parsedDevUrl.protocol !== 'http:'
          || !['localhost', '127.0.0.1', '[::1]'].includes(parsedDevUrl.hostname)
          || parsedDevUrl.username
          || parsedDevUrl.password) {
          logger.warn('[main] 拒绝非本地开发渲染层 URL');
          return;
        }
        logger.log('[main] trying dev server URL:', devUrl);
        win.loadURL(devUrl).catch(e => logger.warn('[main] loadURL also failed:', e));
      }
    });
  }

  // 渲染层就绪后补发一次队列快照：新界面首次打开下载页即可看到重启前遗留的
  // pending/downloading 任务（只靠增量事件的话，重启后会漏展示）。
  win.webContents.on('did-finish-load', () => {
    // 首屏就绪耗时：从模块加载到渲染层 load 完成（与 [perf] app-ready 同一基准）。
    logger.log(`[perf] window-ready ${Date.now() - bootT0}ms`);
    try {
      safeSend('queue-updated', getDownloadQueue());
      const engine = getDownloadQueueEngine();
      safeSend('queue-paused-changed', engine ? engine.isPaused() : false);
    } catch (e) {
      logger.warn('[main] 队列快照补发失败:', e instanceof Error ? e.message : e);
    }
  });

  // 关闭开发者工具自动开启（按需通过菜单 → 视图 → 开发者工具 手动打开）
  // 导航防护：主窗口只加载本地内容，任何远程/file 导航一律拒绝
  // （渲染层一旦有脚本注入，window.open / location 跳转可把窗口导向
  // 钓鱼页或本地文件协议，此处统一拦截）
  /** @param {string} url */
  const denyNav = (url) => {
    logger.warn('[main] 拒绝主窗口导航:', url);
  };
  win.webContents.on('will-navigate', (event, url) => {
    const u = (() => { try { return new URL(url); } catch (_) { return null; } })();
    if (!u) { denyNav(url); event.preventDefault(); return; }
    // file: 只允许入口 HTML，且 realpath 后仍在应用根内（符号链接逃逸拒绝）
    let appRoot = '';
    try { appRoot = app.getAppPath(); } catch (_) { appRoot = ''; }
    const isLocal = u.protocol === 'file:' && isAllowedMainFileNav(u, appRoot);
    // 同源 http(s) 导航放行（dev 模式下 vite 服务器整页刷新）。
    // 不能直接比 u.origin === current.origin：file: 页的 origin 恒为
    // 字符串 'null'，会把所有 file: 导航误判成同源。
    const cur = (() => {
      try { return new URL(win.webContents.getURL()); } catch (_) { return null; }
    })();
    const sameHttpOrigin = !!cur
      && (cur.protocol === 'http:' || cur.protocol === 'https:')
      && u.protocol === cur.protocol && u.host === cur.host;
    if (!isLocal && !sameHttpOrigin) {
      denyNav(url);
      event.preventDefault();
    }
  });
  win.webContents.setWindowOpenHandler(({ url }) => {
    denyNav(url);
    return { action: 'deny' };
  });

  // 拦截 F12 / Ctrl+Shift+I / Ctrl+Shift+J / Ctrl+U 防止误开
  const blockList = new Set(['F12']);
  win.webContents.on('before-input-event', (event, input) => {
    if (input.type !== 'keyDown') return;
    if (blockList.has(input.key)) {
      event.preventDefault();
      return;
    }
    if (input.control && input.shift && ['I', 'i', 'J', 'j', 'C', 'c'].includes(input.key)) {
      event.preventDefault();
      return;
    }
    if (input.control && ['U', 'u'].includes(input.key)) {
      event.preventDefault();
      return;
    }
    // Ctrl+R 刷新页面（保留）
    if (input.key === 'r' && (input.control || input.meta)) {
      event.preventDefault();
      win.webContents.reload();
    }
  });

  // 窗口关闭时最小化到托盘（不是真的关闭）
  win.on('close', (event) => {
    if (!trayMod.isQuittingApp()) {
      event.preventDefault();
      win.hide();
      const t = trayMod.getTray();
      if (t) {
        t.displayBalloon({ title: '揽乐', content: '已最小化到托盘，点击恢复' });
      }
    }
  });

  return win;
}

module.exports = { createWindow, resolveRendererEntry, isAllowedMainFileNav };
