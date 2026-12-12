/**
 * 内嵌封面 → 索引可承受的 data URL
 *
 * 为什么需要（2026-12-12 评审 M-8）：
 *   localLibrary 此前把内嵌封面原样 base64（FLAC 3000×3000 常见 1–5 MB，
 *   base64 再 +33%）写进 library-index.json，并经 IPC 全量回送渲染层。
 *   曲库上千首就是数百 MB 级的索引文件与窗口内存，而且这是唯一随使用时间
 *   单调恶化的问题。
 *
 * 策略：
 *   1. 主进程有 electron.nativeImage 时缩到 160px 宽、JPEG 质量 72 —— 典型
 *      成品 5–20 KB；
 *   2. 拿不到 nativeImage（纯 Node 单测）时，只在原图 ≤ 48 KB 时保留，
 *      否则丢弃（宁可没有封面，也不把索引撑爆）；
 *   3. 最终 data URL 超过 96K 字符一律丢弃：上限是判据，不因编码路径不同而放宽。
 */

/** 未缩放原图的保留上限（原始字节） */
const MAX_RAW_COVER_BYTES = 48 * 1024;
/** data URL 字符上限（base64 后字符数 ≈ 字节数 × 1.37） */
const MAX_COVER_DATAURL_CHARS = 96 * 1024;
/** 缩略图目标宽度 */
const THUMB_WIDTH = 160;

/**
 * 用 Electron 的 nativeImage 缩放并转 JPEG。
 * @param {Buffer} buf
 * @returns {Buffer|null} 失败（不是图片 / 环境无 nativeImage）返回 null
 */
function _shrinkWithNativeImage(buf) {
  try {
    // 惰性 require：纯 Node 单测里 require('electron') 是二进制路径字符串
    const { nativeImage } = require('electron');
    if (!nativeImage || typeof nativeImage.createFromBuffer !== 'function') return null;
    const img = nativeImage.createFromBuffer(buf);
    if (!img || img.isEmpty()) return null;
    const { width } = img.getSize();
    const resized = width > THUMB_WIDTH ? img.resize({ width: THUMB_WIDTH, quality: 'good' }) : img;
    const jpeg = resized.toJPEG(72);
    return jpeg && jpeg.length ? jpeg : null;
  } catch (_e) {
    return null;
  }
}

/**
 * 把封面二进制压成可入库的 data URL。
 * @param {Buffer|Uint8Array} data
 * @param {string} [mime]
 * @returns {string|null} 超限或不可用返回 null
 */
function toCoverThumb(data, mime) {
  if (!data || !data.length) return null;
  const buf = Buffer.isBuffer(data) ? data : Buffer.from(data);
  const shrunk = _shrinkWithNativeImage(buf);
  let out;
  if (shrunk) {
    out = `data:image/jpeg;base64,${shrunk.toString('base64')}`;
  } else if (buf.length <= MAX_RAW_COVER_BYTES) {
    out = `data:${mime || 'image/jpeg'};base64,${buf.toString('base64')}`;
  } else {
    return null;
  }
  return out.length <= MAX_COVER_DATAURL_CHARS ? out : null;
}

/**
 * 判断一个已存在的 cover 是否超出索引预算（老索引迁移用）。
 * @param {unknown} cover
 * @returns {boolean}
 */
function isOversizedDataCover(cover) {
  return typeof cover === 'string'
    && cover.startsWith('data:')
    && cover.length > MAX_COVER_DATAURL_CHARS;
}

module.exports = {
  toCoverThumb,
  isOversizedDataCover,
  MAX_RAW_COVER_BYTES,
  MAX_COVER_DATAURL_CHARS,
  THUMB_WIDTH,
};