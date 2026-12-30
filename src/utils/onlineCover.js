/**
 * MusicDL 在线封面拉取工具
 *
 * 当本地音频文件没有嵌入封面时，根据歌名+歌手去在线平台搜索封面
 * 降级链：QQ → Kugou（QQ 搜索已修复数 _t 时间戳参数，无 cookie 也能返回结果）
 */

const https = require('https');
const http = require('http');
const logger = require('./logger');

/** 重定向跳数上限 / 图片体积上限（封面源 URL 不可信，与 downloader 同规） */
const MAX_REDIRECTS = 5;
const MAX_IMAGE_BYTES = 10 * 1024 * 1024;

/** 结果缓存 TTL：成功结果 30 分钟，空结果短负缓存 60 秒 */
const COVER_CACHE_TTL_MS = 30 * 60 * 1000;
const COVER_CACHE_NEG_TTL_MS = 60 * 1000;

/**
 * 下载图片到 Buffer（支持重定向）
 * 每跳都过 urlGuard（封面搜索结果/重定向目标都不可信），body 有体积上限。
 *
 * 每一跳都有独立的终态闸门（settled/hopDone）：
 * - 任一事件先到达终态后，后续 data/end/error/close 一律忽略，Promise 只 settle 一次
 * - 终态（成功、失败、超时、重定向）都会清掉本跳的硬截止定时器
 * - 响应中途断连（aborted/error/未完整 close）都会 fail，不再无限挂起
 * - 声明超限 / 非 200 / 流式超限都会释放响应连接
 */
async function downloadImageBuffer(url, timeout = 10000, redirectCount = 0) {
  if (!url) throw new Error('empty url');
  if (redirectCount > MAX_REDIRECTS) throw new Error('重定向次数超上限');
  const { assertPublicHttpUrl, makePinnedLookup } = require('./urlGuard');
  const check = await assertPublicHttpUrl(url);
  if (!check.ok) throw new Error('封面地址被 SSRF 防护拒绝: ' + (check.reason || url));
  const u = check.url;
  const lib = u.protocol === 'https:' ? https : http;
  const hardTimeout = (typeof timeout === 'number' && timeout > 0) ? timeout : 10000;

  return new Promise((resolve, reject) => {
    let settled = false;
    let hopDone = false;
    let timerId = null;
    let req = null;

    const clearHopTimer = () => {
      if (timerId) {
        clearTimeout(timerId);
        timerId = null;
      }
    };
    const finish = (buf) => {
      if (settled) return;
      settled = true;
      clearHopTimer();
      resolve(buf);
    };
    const fail = (err) => {
      if (settled) return;
      settled = true;
      clearHopTimer();
      reject(err);
    };

    // 硬截止：socket 关闭后 req.setTimeout 不会再触发，这里用独立定时器兜底
    timerId = setTimeout(() => {
      timerId = null;
      if (settled || hopDone) return;
      fail(new Error('下载超时'));
      if (req) {
        try { req.destroy(); } catch (_e) { /* 销毁失败忽略 */ }
      }
    }, hardTimeout);

    try {
      req = lib.get({
        hostname: u.hostname,
        port: u.port || (u.protocol === 'https:' ? 443 : 80),
        path: u.pathname + u.search,
        servername: u.hostname,
        lookup: makePinnedLookup(check.ips),
        headers: { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36' },
      }, res => {
        if (settled || hopDone) {
          res.on('error', () => {});
          res.resume();
          return;
        }
        const onAborted = () => {
          if (settled || hopDone) return;
          fail(new Error('连接中断'));
        };
        const onResError = (err) => {
          if (settled || hopDone) return;
          fail(new Error('连接中断: ' + ((err && err.message) || err)));
        };
        const onClose = () => {
          if (settled || hopDone) return;
          if (!res.complete) fail(new Error('连接中断'));
        };
        res.on('aborted', onAborted);
        res.on('error', onResError);
        res.on('close', onClose);

        if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
          res.resume();
          hopDone = true;
          clearHopTimer();
          const next = new URL(res.headers.location, url).toString();
          downloadImageBuffer(next, timeout, redirectCount + 1).then(finish, fail);
          return;
        }
        if (res.statusCode !== 200) {
          res.resume();
          fail(new Error('HTTP ' + res.statusCode));
          return;
        }
        const declared = parseInt(res.headers['content-length'] || '0', 10);
        if (declared > MAX_IMAGE_BYTES) {
          res.resume();
          fail(new Error('图片超过体积上限'));
          return;
        }
        const chunks = [];
        let total = 0;
        res.on('data', c => {
          if (settled || hopDone) return;
          total += c.length;
          if (total > MAX_IMAGE_BYTES) {
            // 先以超限原因收口，再销毁响应；res.destroy 同步触发的 aborted 会被终态闸门忽略
            fail(new Error('图片超过体积上限'));
            res.destroy();
            return;
          }
          chunks.push(c);
        });
        res.on('end', () => {
          if (settled || hopDone) return;
          finish(Buffer.concat(chunks));
        });
      });
    } catch (e) {
      fail(e);
      return;
    }
    req.on('error', (err) => {
      if (settled || hopDone) return;
      fail(err);
    });
  });
}

/**
 * 探测图片 MIME
 */
function detectImageMime(buf) {
  if (buf.length < 4) return 'image/jpeg';
  // JPEG: FF D8 FF
  if (buf[0] === 0xFF && buf[1] === 0xD8 && buf[2] === 0xFF) return 'image/jpeg';
  // PNG: 89 50 4E 47
  if (buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4E && buf[3] === 0x47) return 'image/png';
  // WebP: RIFF...WEBP
  if (buf.slice(0, 4).toString() === 'RIFF' && buf.slice(8, 12).toString() === 'WEBP') return 'image/webp';
  // GIF: GIF8
  if (buf[0] === 0x47 && buf[1] === 0x49 && buf[2] === 0x46) return 'image/gif';
  return 'image/jpeg';  // 默认
}

/**
 * 通过 QQ 音乐搜索封面（异步）
 * @param {string} title - 歌曲名
 * @param {string} artist - 歌手（可选）
 * @returns {Promise<{coverBase64: string, mime: string, sourceUrl: string, size?: number, source?: string} | null>}
 */
async function fetchCoverFromQQ(title, artist = '') {
  if (!title) return null;
  const keyword = `${title} ${artist || ''}`.trim();

  // 延迟 require + 经 gateway 调用，避免循环依赖且不直连平台模块
  const { searchViaGateway } = require('../api/gatewayAccess');

  let songs;
  try {
    songs = await searchViaGateway('qq', keyword, 1);
  } catch (e) {
    logger.warn('[onlineCover] QQ 搜索失败:', e.message);
    return null;
  }
  if (!songs.length) return null;

  // 优先选一个匹配的（标题+歌手都匹配）
  let picked = songs[0];
  if (artist) {
    const m = songs.find(s => {
      const a = (s.artist || '').toLowerCase();
      return a.includes(artist.toLowerCase());
    });
    if (m) picked = m;
  }
  if (!picked.cover) return null;

  // 下载封面
  try {
    const buf = await downloadImageBuffer(picked.cover);
    const mime = detectImageMime(buf);
    return {
      coverBase64: `data:${mime};base64,${buf.toString('base64')}`,
      mime,
      size: buf.length,
      sourceUrl: picked.cover,
      source: 'qq-online',
    };
  } catch (e) {
    logger.warn('[onlineCover] QQ 封面下载失败:', e.message);
    return null;
  }
}

/**
 * 通过酷狗音乐搜索封面（异步）
 * 酷狗搜索不要求 cookie，封面 URL 可直接下载
 * @param {string} title - 歌曲名
 * @param {string} artist - 歌手（可选）
 * @returns {Promise<{coverBase64: string, mime: string, sourceUrl: string, size?: number, source?: string} | null>}
 */
async function fetchCoverFromKugou(title, artist = '') {
  if (!title) return null;
  const keyword = `${title} ${artist || ''}`.trim();

  const { searchViaGateway } = require('../api/gatewayAccess');

  let songs;
  try {
    songs = await searchViaGateway('kugou', keyword, 1);
  } catch (e) {
    logger.warn('[onlineCover] 酷狗搜索失败:', e.message);
    return null;
  }
  if (!songs || !songs.length) return null;

  // 优先选一个歌手匹配的
  let picked = songs[0];
  if (artist) {
    const m = songs.find(s => {
      const a = (s.artist || '').toLowerCase();
      return a.includes(artist.toLowerCase());
    });
    if (m) picked = m;
  }
  if (!picked.cover) return null;

  // 下载封面
  try {
    const buf = await downloadImageBuffer(picked.cover);
    const mime = detectImageMime(buf);
    return {
      coverBase64: `data:${mime};base64,${buf.toString('base64')}`,
      mime,
      size: buf.length,
      sourceUrl: picked.cover,
      source: 'kugou-online',
    };
  } catch (e) {
    logger.warn('[onlineCover] 酷狗封面下载失败:', e.message);
    return null;
  }
}

/**
 * 主入口：根据 title/artist 拉取在线封面
 * 多平台降级链：QQ → Kugou → null
 *   - QQ:    2026 年起需 _t 时间戳参数（已修复），无 cookie 也能返回结果
 *   - Kugou: 部分封面可能返回占位图，作为备用
 */
// key -> { value, expiresAt }；负缓存独立保存且 TTL 更短，不占用成功缓存容量
const _coverCache = new Map();
const _negCache = new Map();        // key -> expiresAt
const _inflight = new Map();        // key -> Promise（同一 key 在途请求合并）
const COVER_CACHE_MAX = 1000;
let _now = () => Date.now();

function _coverCacheKey(title, artist) {
  return `${String(title || '').toLowerCase()} ${String(artist || '').toLowerCase()}`;
}

function _getCached(cacheKey) {
  const now = _now();
  const positive = _coverCache.get(cacheKey);
  if (positive) {
    if (positive.expiresAt > now) return { hit: true, value: positive.value };
    _coverCache.delete(cacheKey);
  }
  const negExpiresAt = _negCache.get(cacheKey);
  if (typeof negExpiresAt === 'number') {
    if (negExpiresAt > now) return { hit: true, value: null };
    _negCache.delete(cacheKey);
  }
  return { hit: false, value: undefined };
}

function _pruneCache(now) {
  for (const [key, entry] of _coverCache) {
    if (!entry || entry.expiresAt <= now) _coverCache.delete(key);
  }
  for (const [key, expiresAt] of _negCache) {
    if (expiresAt <= now) _negCache.delete(key);
  }
}

function _setCached(cacheKey, value) {
  const now = _now();
  if (value === null) {
    _coverCache.delete(cacheKey);
    _negCache.delete(cacheKey);
    _negCache.set(cacheKey, now + COVER_CACHE_NEG_TTL_MS);
    if (_negCache.size > COVER_CACHE_MAX) {
      const oldest = _negCache.keys().next().value;
      if (oldest !== undefined) _negCache.delete(oldest);
    }
    return;
  }
  _negCache.delete(cacheKey);
  if (_coverCache.has(cacheKey)) _coverCache.delete(cacheKey);
  if (_coverCache.size >= COVER_CACHE_MAX) {
    _pruneCache(now);
    while (_coverCache.size >= COVER_CACHE_MAX) {
      const oldest = _coverCache.keys().next().value;
      if (oldest === undefined) break;
      _coverCache.delete(oldest);
    }
  }
  _coverCache.set(cacheKey, { value, expiresAt: now + COVER_CACHE_TTL_MS });
}

async function _fetchAndCache(title, artist, cacheKey) {
  let result = null;
  try {
    // 1) QQ 音乐（优先，封面字段 albummid 拿到的图更准确）
    const qqResult = await fetchCoverFromQQ(title, artist);
    if (qqResult) result = qqResult;
  } catch (e) {
    logger.warn(`[fetchOnlineCover] QQ error:`, e.message);
  }
  if (!result) {
    try {
      // 2) 酷狗（备用）
      const kugouResult = await fetchCoverFromKugou(title, artist);
      if (kugouResult) result = kugouResult;
    } catch (e) {
      logger.warn(`[fetchOnlineCover] Kugou error:`, e.message);
    }
  }
  _setCached(cacheKey, result);
  return result;
}

async function fetchOnlineCover(title, artist = '') {
  if (!title) return null;
  const cacheKey = _coverCacheKey(title, artist);
  const cached = _getCached(cacheKey);
  if (cached.hit) return cached.value;

  const pending = _inflight.get(cacheKey);
  if (pending) return pending;

  const task = _fetchAndCache(title, artist, cacheKey);
  _inflight.set(cacheKey, task);
  try {
    return await task;
  } finally {
    if (_inflight.get(cacheKey) === task) _inflight.delete(cacheKey);
  }
}

/**
 * 测试用：清空缓存与在途表（不重置时钟钩子）
 */
function _reset() {
  _coverCache.clear();
  _negCache.clear();
  _inflight.clear();
}

/**
 * 测试用：注入时钟（传非函数则恢复 Date.now）
 */
function _setNow(fn) {
  _now = typeof fn === 'function' ? fn : () => Date.now();
}

module.exports = {
  fetchOnlineCover,
  downloadImageBuffer,
  detectImageMime,
  COVER_CACHE_MAX,
  COVER_CACHE_TTL_MS,
  COVER_CACHE_NEG_TTL_MS,
  _reset,
  _setNow,
};
