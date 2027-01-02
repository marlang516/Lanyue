/**
 * 本地音乐库 IPC · domain · 歌词域
 * 纯业务逻辑：所有外部依赖经 deps 注入。
 */

const { isAborted, throwIfAborted } = require('../../../../utils/abort');

/**
 * @param {{
 *   fs: typeof import('../infra/fs'),
 *   localLibrary: typeof import('../infra/localLibrary'),
 *   relink: typeof import('../infra/relink'),
 *   online: typeof import('../infra/online'),
 *   isAllowedPath: (p: string | undefined) => boolean,
 * }} deps
 */
function register(deps) {
  const { fs, localLibrary, relink, online, isAllowedPath } = deps;

  /** @param {Buffer} buf @returns {string} */
  function _decodeLrcBuffer(buf) {
    if (buf[0] === 0xFF && buf[1] === 0xFE) return buf.slice(2).toString('utf16le');
    if (buf[0] === 0xFE && buf[1] === 0xFF) return _swapBytes16(buf.slice(2)).toString('utf16le');
    if (buf[0] === 0xEF && buf[1] === 0xBB && buf[2] === 0xBF) return buf.slice(3).toString('utf8');
    const utf8Text = buf.toString('utf8');
    if (!_hasReplacementChar(utf8Text)) return utf8Text;
    try {
      const iconv = require('iconv-lite');
      return iconv.decode(buf, 'gbk');
    } catch {
      return utf8Text.replace(/[\uFFFD]+/g, '');
    }
  }

  /** @param {string} s @returns {boolean} */
  function _hasReplacementChar(s) {
    for (let i = 0; i < s.length; i++) {
      if (s.charCodeAt(i) === 0xFFFD) return true;
    }
    return false;
  }

  /** @param {Buffer} buf @returns {Buffer} */
  function _swapBytes16(buf) {
    const out = Buffer.alloc(buf.length);
    for (let i = 0; i + 1 < buf.length; i += 2) {
      out[i] = buf[i + 1];
      out[i + 1] = buf[i];
    }
    return out;
  }

  /** @param {unknown} filePath */
  async function readLocalLrc(filePath) {
    if (!filePath || typeof filePath !== 'string') return { lrc: '', source: '' };
    if (!/\.(mp3|flac|m4a|aac|ogg|wav)$/i.test(filePath)) return { lrc: '', source: '' };

    // 1) 同目录 .lrc 优先
    const lrcPath = relink.sidecarPathFor(filePath);
    if (await fs.exists(lrcPath)) {
      const stat = await fs.statOrNull(lrcPath);
      if (stat && stat.size > 0 && stat.size <= 1024 * 1024) {
        const buf = await fs.fsp.readFile(lrcPath);
        const text = _decodeLrcBuffer(buf);
        if (text && text.trim()) return { lrc: text, source: 'sidecar' };
      }
    }

    // 2) 音频内嵌
    try {
      const embedded = await localLibrary.readEmbeddedLyrics(filePath);
      if (embedded && embedded.trim()) {
        return { lrc: embedded, source: 'embedded' };
      }
    } catch (_e) { /* fallback to online */ }

    // 3) 在线拉
    await online.scheduleOnlineLrcFetch(filePath, {
      readAudioMetadata: localLibrary.readAudioMetadata,
      getLyrics: /** @type {((id: unknown, source: string, title: string, artist: string) => Promise<{ lrc?: string } | null>)} */ (/** @type {unknown} */ (online.getLyrics)),
    });
    return { lrc: '', source: '', fetching: true };
  }

  /** @param {string} filePath @param {string} lrc */
  async function writeLocalLrc(filePath, lrc) {
    const lrcPath = relink.sidecarPathFor(filePath);
    const bom = Buffer.from([0xEF, 0xBB, 0xBF]);
    const body = Buffer.from(lrc, 'utf8');
    await fs.fsp.writeFile(lrcPath, Buffer.concat([bom, body]));
    return { success: true };
  }

  /** @param {string} filePath */
  async function scheduleOnlineLrcFetch(filePath) {
    await online.scheduleOnlineLrcFetch(filePath, {
      readAudioMetadata: localLibrary.readAudioMetadata,
      getLyrics: /** @type {((id: unknown, source: string, title: string, artist: string) => Promise<{ lrc?: string } | null>)} */ (/** @type {unknown} */ (online.getLyrics)),
    });
  }

  /**
   * 批量获取歌词：顺序拉取、每条汇报进度、取消后不再处理剩余曲目。
   * 单曲失败只进结果数组；songs 非数组是调用方错误，直接抛出。
   * @param {Array<{ filePath?: string }>} songs
   * @param {{ signal?: AbortSignal, report?: (update: { done?: number, total?: number }) => void }} [opts]
   * @returns {Promise<Array<{ filePath?: string, ok: boolean, error?: string }>>}
   */
  async function fetchBatch(songs, opts = {}) {
    if (!Array.isArray(songs)) throw new Error('参数非法');
    const { signal, report } = opts || {};
    const total = songs.length;
    /** @type {Array<{ filePath?: string, ok: boolean, error?: string }>} */
    const results = [];
    const emit = (/** @type {number} */ done) => { if (typeof report === 'function') report({ done, total }); };

    throwIfAborted(signal);
    emit(0);
    for (let i = 0; i < total; i += 1) {
      throwIfAborted(signal);
      const s = songs[i];
      try {
        // C1: 该通道会在 filePath 旁写 .lrc sidecar —— 必须先过沙箱，
        // 否则等于绕过同文件其余 handler 的 C9 校验往任意路径写文件
        if (!s || typeof isAllowedPath !== 'function' || !isAllowedPath(s.filePath)) {
          results.push({ filePath: s && s.filePath, ok: false, error: '路径不可访问' });
        } else {
          await online.fetchOnlineLrc(/** @type {string} */ (s.filePath), {
            readAudioMetadata: localLibrary.readAudioMetadata,
            getLyrics: /** @type {((id: unknown, source: string, title: string, artist: string) => Promise<{ lrc?: string } | null>)} */ (/** @type {unknown} */ (online.getLyrics)),
          }, { signal });
          results.push({ filePath: s.filePath, ok: true });
        }
      } catch (e) {
        if (isAborted(signal)) throw e;
        results.push({ filePath: s.filePath, ok: false, error: e instanceof Error ? e.message : String(e) });
      }
      emit(i + 1);
    }
    return results;
  }

  return { readLocalLrc, writeLocalLrc, scheduleOnlineLrcFetch, fetchBatch };
}

module.exports = register;
