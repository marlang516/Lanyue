/**
 * 本地音频格式表 —— 主进程扫描与渲染层播放共用的唯一事实来源。
 *
 * 扫描收录的容器 ≠ 播放内核能解码的容器：
 *   - Chromium 可直接播：mp3 / flac / m4a / ogg / wav / opus（Ogg Opus，原生解码）
 *   - 内核不能解码：ape（Monkey's Audio）、aiff / aif、wma
 *
 * 不能解码的格式仍要收录进曲库（用户硬盘里本来就有这些文件，应当能被看到、
 * 管理、入队），但播放前必须由 isUndecodableExt 拦下并给出明确提示，
 * 而不是把 file:// URL 塞给 <audio> 后只丢一句泛泛的「播放失败」。
 */

export const AUDIO_EXTS = new Set([
  '.mp3', '.flac', '.m4a', '.ogg', '.wav', '.wma',
  '.opus', '.aiff', '.aif', '.ape',
]);

/** Chromium 内核不能解码的扩展名（含前导点，小写） */
export const UNDECODABLE_EXTS = new Set(['.wma', '.aiff', '.aif', '.ape']);

/**
 * 取路径（或文件名）的小写扩展名，含前导点；没有扩展名返回 ''
 * @param {unknown} filePath
 * @returns {string}
 */
export function extOf(filePath) {
  const base = String(filePath ?? '').replace(/\\/g, '/').split('/').pop() || '';
  const dot = base.lastIndexOf('.');
  return dot > 0 ? base.slice(dot).toLowerCase() : '';
}

/**
 * 归一化扩展名输入（接受 'flac' / '.FLAC'）
 * @param {unknown} ext
 * @returns {string}
 */
export function normalizeExt(ext) {
  const e = String(ext ?? '').trim().toLowerCase();
  if (!e) return '';
  return e.startsWith('.') ? e : `.${e}`;
}

/**
 * 给定扩展名（带不带点都行）是否属于内核不能解码的格式
 * @param {unknown} ext
 * @returns {boolean}
 */
export function isUndecodableExt(ext) {
  return UNDECODABLE_EXTS.has(normalizeExt(ext));
}

/**
 * 给定路径是否属于内核不能解码的格式
 * @param {unknown} filePath
 * @returns {boolean}
 */
export function isUndecodablePath(filePath) {
  return UNDECODABLE_EXTS.has(extOf(filePath));
}
