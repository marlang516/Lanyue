/**
 * Windows 任务栏缩略图播放按钮（BrowserWindow.setThumbarButtons）。
 *
 * 鼠标悬停任务栏图标时弹出的缩略图下方出现「上一首 / 播放·暂停 / 下一首」，
 * 点击走与托盘菜单相同的既有通道（tray-prev / tray-toggle-play / tray-next），
 * 不新增 IPC 契约。只在 Windows 生效，其它平台静默 no-op。
 *
 * 图标是运行时内嵌的 32×32 RGBA PNG（2x 密度 → 16 DIP），不依赖打包资源路径。
 * 状态由渲染层每 300ms 推来的 tray-update-play-state 驱动，按 isPlaying 去重。
 */
const logger = require('../utils/logger');

const LOGGER_PREFIX = '[thumbar]';

/** 32×32 白色图形 + 透明底，2x 密度。 */
/** @type {Record<string, string>} */
const ICONS = {
  prev: 'iVBORw0KGgoAAAANSUhEUgAAACAAAAAgCAYAAABzenr0AAAAqElEQVR4nGP4//8/w0DiAbV81AEjxgEC////X0+OA5BBA5mWO/z///891Ay6OgDk6340M+jmAJCv7//HBHRxQAMWi+niAIP///+fx2M5TR2Az9c0dYDC////9xNpOdUdUICUvejqAAESfU1VBwSQ4evh5YABj4JBkQgHTTZExgNWECHjAS2KiQ0NujiAYaCrYxge0AYJemiQ3SSjFia7UUoXPOqAUQcAACSV6csWdkr3AAAAAElFTkSuQmCC',
  play: 'iVBORw0KGgoAAAANSUhEUgAAACAAAAAgCAYAAABzenr0AAAAjUlEQVR4nO2WQQ2AQAwEkYAEJCABCUhAAhJwgAQkIAEJSEACEoY04d48gEwIN0nfN8n22hZAYZb6eBb4pMAElKZAsAG1KZDobYFgvhvJXYFgBxpTIDHYAsECVKZAiqQ1BRKjLRCsVzPjbQHOSLrfCqgRaE2ofkN1EGmjWF1G6jrWDhL1JNOP0scrC2SBA2hVmVF1BGcSAAAAAElFTkSuQmCC',
  pause: 'iVBORw0KGgoAAAANSUhEUgAAACAAAAAgCAYAAABzenr0AAAAPUlEQVR4nO3OMQoAMAgDQJ/uz+1eXDqIUC6QLZCLqorNrp4DALwA7mSzyWYHAAAAAAAAAADwD2CsAADrgANuAKgVNAaU8wAAAABJRU5ErkJggg==',
  next: 'iVBORw0KGgoAAAANSUhEUgAAACAAAAAgCAYAAABzenr0AAAAlUlEQVR4nO2WQQ2AMBAEkYAEJCABCUhBQh0gBQlIQAISkDCkCSTwg4YwJHST+7aTbe9uC6AwS708A3weYABKEyBqAZrEwwNnJQHs6hPceBQgar7pxuMAu4INEDUBtQlwxY1XAKJGoDIB2Nq1MwGObpQmAJsb7W8BtCdQP6HahtogUkextozUdawFEjWS6aH0lcoAGWAFxxbpy6EGLMcAAAAASUVORK5CYII=',
};

const ICON_SCALE_FACTOR = 2;

/**
 * @typedef {Object} ThumbarWindow
 * @property {() => boolean} [isDestroyed]
 * @property {{send: (channel: string) => void}} webContents
 * @property {(buttons: import('electron').ThumbarButton[]) => boolean} setThumbarButtons
 */

/** @type {() => ThumbarWindow|null} */
let _getMainWindow = () => null;
/** @type {{createFromBuffer: (buf: Buffer, opts?: {scaleFactor?: number}) => unknown}|null} */
let _nativeImage = null;
/** @type {string} */
let _platform = process.platform;
/** @type {boolean|null} */
let _lastPlaying = null;
/** @type {Map<string, unknown>|null} */
let _iconCache = null;

/**
 * 按钮布局（纯数据，可单测）：顺序即缩略图下方从左到右。
 * @param {boolean} isPlaying
 */
function buildButtonActions(isPlaying) {
  return [
    { action: 'prev', channel: 'tray-prev', icon: 'prev', tooltip: '上一首' },
    {
      action: 'toggle',
      channel: 'tray-toggle-play',
      icon: isPlaying ? 'pause' : 'play',
      tooltip: isPlaying ? '暂停' : '播放',
    },
    { action: 'next', channel: 'tray-next', icon: 'next', tooltip: '下一首' },
  ];
}

/**
 * @param {string} name
 * @returns {unknown}
 */
function iconFor(name) {
  if (!_iconCache) _iconCache = new Map();
  if (_iconCache.has(name)) return _iconCache.get(name);
  const buf = Buffer.from(ICONS[name], 'base64');
  const img = /** @type {{createFromBuffer: (buf: Buffer, opts?: {scaleFactor?: number}) => unknown}} */ (_nativeImage).createFromBuffer(buf, { scaleFactor: ICON_SCALE_FACTOR });
  _iconCache.set(name, img);
  return img;
}

/** @param {{getMainWindow?: () => ThumbarWindow|null, nativeImage?: {createFromBuffer: (buf: Buffer, opts?: {scaleFactor?: number}) => unknown}, platform?: string}} deps */
function init(deps = {}) {
  if (typeof deps.getMainWindow === 'function') _getMainWindow = deps.getMainWindow;
  if (deps.nativeImage) _nativeImage = deps.nativeImage;
  if (typeof deps.platform === 'string') _platform = deps.platform;
  _lastPlaying = null;
  _iconCache = null;
}

/**
 * 按播放态刷新缩略图按钮；只在 Windows 且状态变化时重建。
 * @returns {boolean} 本次是否实际调用了 setThumbarButtons
 * @param {{isPlaying?: boolean}} [playState]
 */
function update(playState = {}) {
  if (_platform !== 'win32' || !_nativeImage) return false;
  const win = _getMainWindow();
  if (!win || (typeof win.isDestroyed === 'function' && win.isDestroyed())) return false;
  const isPlaying = !!playState.isPlaying;
  if (isPlaying === _lastPlaying) return false;
  try {
    const buttons = /** @type {import('electron').ThumbarButton[]} */ (buildButtonActions(isPlaying).map((b) => ({
      tooltip: b.tooltip,
      icon: iconFor(b.icon),
      flags: ['enabled'],
      click: () => {
        const w = _getMainWindow();
        if (w && !(typeof w.isDestroyed === 'function' && w.isDestroyed())) {
          w.webContents.send(b.channel);
        }
      },
    })));
    const ok = win.setThumbarButtons(buttons);
    _lastPlaying = isPlaying;
    return ok !== false;
  } catch (e) {
    // 某些 Windows 版本（无任务栏/服务会话）会抛错：只影响缩略图按钮，不阻断播放
    try { logger.warn(`${LOGGER_PREFIX} 缩略图按钮设置失败:`, e instanceof Error ? e.message : e); } catch (_e) { /* 仅日志 */ }
    return false;
  }
}

/** 测试用：重置去重与图标缓存 */
function _reset() {
  _lastPlaying = null;
  _iconCache = null;
}

module.exports = { init, update, buildButtonActions, _reset, ICONS, ICON_SCALE_FACTOR };
