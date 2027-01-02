/**
 * 网易云音乐平台实现
 *
 * 依赖：
 *   - ncm: @neteasecloudmusicapienhanced/api 第三方 SDK
 *     （NeteaseCloudMusicApi 的活跃维护 fork，ADR-20261017-01 方案 C；
 *     10 个被消费方法模块与老包逐字节一致）
 *   - getCookie(platform): 从 cookieStore 读 cookie
 */

const ncm = require('@neteasecloudmusicapienhanced/api');
const logger = require('../../utils/logger');
const { asSong } = require('../songShape');
const { AppError } = require('../../shared/errors');

/** 单曲搜索每页条数。aggregateLimit 必须与它相同，否则合并前会丢掉本页多取回的歌。 */
const SEARCH_PAGE_SIZE = 30;

/**
 * SDK 请求超时（毫秒）。
 *
 * SDK 默认 `timeout: 0`（见其 util/option.js），axios 不做超时：TCP 半开时
 * 返回的 Promise 可能永远不 resolve。渲染层首播没有截止时间，于是
 * player.loading 恒为 true，暂停与换源都被同一守卫挡住 —— 一次网络抖动就能
 * 放大成「应用不可用」（2026-12-12 评审 M-7）。所有触网的 SDK 调用复用同一值，
 * 避免不同接口的超时口径漂移。
 */
const REQUEST_TIMEOUT_MS = 8000;

/**
 * @typedef {{id?: number|string, name?: string, artists?: Array<{name?: string}>, ar?: Array<{name?: string}>, album?: {name?: string, id?: number|string, picUrl?: string}, al?: {name?: string, id?: number|string, picUrl?: string}, duration?: number, dt?: number, fee?: number}} NeteaseSong
 * @typedef {{id?: number|string, name?: string, picUrl?: string, playCount?: number}} NeteasePlaylist
 * @typedef {{id?: number|string, name?: string, artist?: {name?: string}, picUrl?: string, size?: number, publishTime?: number}} NeteaseAlbum
 * @typedef {{id?: number|string, name?: string, picUrl?: string, musicSize?: number, albumSize?: number, mvSize?: number}} NeteaseArtist
 * @typedef {{url?: string|null, type?: string, br?: number, size?: number, fee?: number}} NeteaseUrlData
 */

/** @typedef {Object} NeteaseTopMap
 * @property {number} 飙升榜
 * @property {number} 热歌榜
 * @property {number} 新歌榜
 * @property {number} 原创榜
 */

/**
 * SDK 返回体的统一放宽。
 * @neteasecloudmusicapienhanced/api 只声明 Response<APIBaseResponse>，body 是 unknown；
 * 各接口的真实形状由平台服务端决定，在消费点收成 any 比逐字段断言更不易漂移。
 * @param {any} res
 * @returns {any}
 */
function bodyOf(res) { return (res && res.body) || {}; }

/**
 * 搜索歌曲
 * @param {string} keyword
 * @param {number} page
 * @param {string} cookie
 * @returns {Promise<Array<import('../songShape').Song>>}
 */
async function neteaseSearch(keyword, page = 1, cookie = '') {
  if (!keyword || typeof keyword !== 'string') return [];
  const res = await ncm.search(/** @type {any} */ ({
    keywords: keyword,
    limit: SEARCH_PAGE_SIZE,
    offset: (page - 1) * SEARCH_PAGE_SIZE,
    timeout: REQUEST_TIMEOUT_MS,
    ...(cookie ? { cookie } : {}),
  }));
  const songs = /** @type {NeteaseSong[]} */ (bodyOf(res).result?.songs || []);
  return songs.map((s) => asSong({
    id: String(s.id),
    title: s.name,
    artist: (s.artists || []).map(a => a.name).join(' / '),
    album: s.album ? s.album.name : '',
    albumMid: s.album ? String(s.album.id || '') : '',
    cover: s.album && s.album.picUrl ? s.album.picUrl + '?param=300y300' : '',
    duration: s.duration,
    source: 'netease',
    fee: s.fee,
  }));
}

/**
 * 获取下载 URL（自动降级链：lossless → hq → standard）
 * @param {string} id
 * @param {string} quality - lossless | hq | standard
 * @param {string} cookie
 * @returns {Promise<{url:string, ext:string, br:number|undefined, size:number|undefined, requestedBr:number}|{error:string, code:string, fatal:boolean}>}
 */
async function neteaseGetUrl(id, quality, cookie = '') {
  // 自动降级链
  const qualityChain = {
    lossless: [999000, 320000, 128000],
    hq: [320000, 128000],
    standard: [128000],
  }[quality] || [128000];

  for (const br of qualityChain) {
    try {
      const res = await ncm.song_url(/** @type {any} */ ({
        id: parseInt(id),
        br,
        timeout: REQUEST_TIMEOUT_MS,
        ...(cookie ? { cookie } : {}),
      }));
      const d = /** @type {NeteaseUrlData|undefined} */ (/** @type {{data?: NeteaseUrlData[]}} */ (res?.body)?.data?.[0]);
      if (d && d.url) {
        return { url: d.url, ext: d.type || 'mp3', br: d.br, size: d.size, requestedBr: br };
      }
      if (d && d.url === null) {
        // 修复 B12：区分 VIP（fee=1）和下架/无版权（fee=0）
        // d.fee: 0=免费, 1=VIP, 4=专辑, 8=低品质免费
        if (d.fee === 1) {
          return AppError.vipRequired('网易云');
        }
        // fee=0 但 url=null：下架 / 版权限制 / 地区限制
        return AppError.copyright('网易云');
      }
    } catch (e) {
      logger.warn(`[netease] getPlayUrl 失败 (id=${id}, br=${br}):`, e instanceof Error ? e.message : String(e));
    }
  }
  // 所有品质都失败 — 标记 fatal
  return AppError.unavailable('网易云');
}

/**
 * 按 id 拉单曲详情（粘贴链接智能识别用）
 * @param {string} id 歌曲 id
 * @returns {Promise<object|null>} 标准歌曲对象（与 searchMusic 返回项同构），拉不到返回 null
 */
async function neteaseGetSongDetail(id) {
  try {
    const res = await ncm.song_detail(/** @type {any} */ ({ ids: String(id), timeout: REQUEST_TIMEOUT_MS }));
    const s = res?.body?.songs?.[0];
    if (!s) return null;
    return {
      id: String(s.id),
      title: s.name || '',
      artist: (s.ar || []).map(a => a.name).join(' / '),
      album: s.al?.name || '',
      cover: s.al?.picUrl ? s.al.picUrl + '?param=300y300' : '',
      duration: s.dt || 0,
      source: 'netease',
    };
  } catch (e) {
    logger.warn(`[netease] song_detail 失败 (id=${id}):`, e instanceof Error ? e.message : String(e));
    return null;
  }
}

/**
 * 获取歌词
 * @param {string} id
 * @returns {Promise<string>}
 */
async function neteaseGetLyrics(id) {
  try {
    const res = await ncm.lyric(/** @type {any} */ ({ id: parseInt(id), timeout: REQUEST_TIMEOUT_MS }));
    const body = bodyOf(res);
    if (body.lrc?.lyric) return body.lrc.lyric;
  } catch (e) {
    logger.warn('[netease] getLyrics 失败:', e instanceof Error ? e.message : String(e));
  }
  return '';
}

/**
 * 验证 Cookie
 * @param {string} cookie
 * @returns {Promise<{valid: boolean, nickname?: string, vip?: boolean}>}
 */
async function neteaseVerifyCookie(cookie) {
  try {
    const res = await ncm.login_status(/** @type {any} */ ({ cookie, timeout: REQUEST_TIMEOUT_MS }));
    const profile = bodyOf(res).profile;
    if (profile && profile.userId) {
      return { valid: true, nickname: profile.nickname || '用户', vip: false };
    }
  } catch (e) {
    logger.warn('网易云 Cookie 验证失败:', e instanceof Error ? e.message : String(e));
  }
  return { valid: false };
}

/**
 * 获取歌单详情
 * @param {string} id
 * @param {number} limit
 * @param {string} [cookie]
 * @returns {Promise<Array<Record<string, unknown>>>}
 */
async function neteaseGetPlaylistDetail(id, limit = 200, cookie = '') {
  // SDK 的 playlist_detail 参数类型没有 limit（接口本身也不认它，取回后再 slice），
  // 但保留传参不改运行时行为，故在此就地放宽。
  const res = await ncm.playlist_detail(/** @type {any} */ ({
    id: parseInt(id),
    limit,
    timeout: REQUEST_TIMEOUT_MS,
    ...(cookie ? { cookie } : {}),
  }));
  const tracks = /** @type {NeteaseSong[]} */ (bodyOf(res).playlist?.tracks || []).slice(0, limit);
  return tracks.map(t => ({
    id: String(t.id),
    title: t.name,
    artist: (t.ar || []).map(a => a.name).join(' / '),
    album: t.al?.name || '',
    albumMid: String(t.al?.id || ''),
    cover: t.al?.picUrl ? t.al.picUrl + '?param=300y300' : '',
    duration: t.dt,
    source: 'netease',
  }));
}

/**
 * 网易云排行榜列表（静态 ID 映射）
 */
/** @type {NeteaseTopMap} */
const NETEASE_TOP_MAP = {
  飙升榜: 19723756,
  热歌榜: 3778678,
  新歌榜: 3779629,
  原创榜: 2884035,
};

/**
 * @param {string} name
 * @param {number} [limit]
 * @returns {Promise<Array<Record<string, unknown>>>}
 */
async function neteaseGetTopList(name, limit = 10) {
  const id = NETEASE_TOP_MAP[/** @type {keyof NeteaseTopMap} */ (name)];
  if (!id) return [];
  return neteaseGetPlaylistDetail(String(id), limit);
}

async function neteaseGetRecommendPlaylists(limit = 6) {
  try {
    const res = await ncm.personalized(/** @type {any} */ ({ limit, timeout: REQUEST_TIMEOUT_MS }));
    const body = bodyOf(res);
    const rawList = body.result || /** @type {any} */ (res)?.result || body || [];
    return /** @type {NeteasePlaylist[]} */ (Array.isArray(rawList) ? rawList : []).map(p => ({
      id: String(p.id),
      name: p.name,
      cover: p.picUrl || '',
      playCount: p.playCount,
      source: 'netease',
    }));
  } catch (e) {
    logger.warn('[netease] playlist 失败:', e instanceof Error ? e.message : String(e));
    return [];
  }
}

/**
 * 搜索专辑
 * @param {string} keyword
 * @param {number} page
 * @returns {Promise<{albums: Array<Record<string, unknown>>, total: number, page: number}>}
 */
async function neteaseSearchAlbum(keyword, page = 1) {
  // SDK 类型声明没带 timeout（运行时支持，见 util/option.js），就地放宽。
  const res = await ncm.search(/** @type {any} */ ({
    keywords: keyword,
    type: 10, // 专辑
    limit: 30,
    offset: (page - 1) * 30,
    timeout: REQUEST_TIMEOUT_MS,
  }));
  const body = bodyOf(res);
  const albums = /** @type {NeteaseAlbum[]} */ (body.result?.albums || []);
  const total = body.result?.albumCount || 0;
  return {
    albums: albums.map(a => ({
      id: String(a.id),
      mid: String(a.id),
      title: a.name,
      artist: a.artist?.name || '',
      cover: a.picUrl ? a.picUrl + '?param=300y300' : '',
      songCount: a.size || 0,
      publishTime: a.publishTime ? new Date(a.publishTime).toISOString().slice(0, 10) : '',
      source: 'netease',
    })),
    total,
    page,
  };
}

/**
 * 搜索歌手
 * @param {string} keyword
 * @param {number} page
 * @returns {Promise<{singers: Array<Record<string, unknown>>, total: number, page: number}>}
 */
async function neteaseSearchSinger(keyword, page = 1) {
  // 同 album 搜索：类型声明缺 timeout，运行时支持。
  const res = await ncm.search(/** @type {any} */ ({
    keywords: keyword,
    type: 100, // 歌手
    limit: 20,
    offset: (page - 1) * 20,
    timeout: REQUEST_TIMEOUT_MS,
  }));
  const body = bodyOf(res);
  const artists = /** @type {NeteaseArtist[]} */ (body.result?.artists || []);
  const total = body.result?.artistCount || 0;
  return {
    singers: artists.map(a => ({
      id: String(a.id),
      mid: String(a.id),
      name: a.name,
      avatar: a.picUrl || '',
      songCount: a.musicSize || 0,
      albumCount: a.albumSize || 0,
      mvCount: a.mvSize || 0,
      source: 'netease',
    })),
    total,
    page,
  };
}

/**
 * 获取歌手热门歌曲（前 50 首）
 * @param {string} singerId
 * @param {number} [limit]
 * @param {string} [cookie]
 * @returns {Promise<Array<Record<string, unknown>>>}
 */
async function neteaseGetSingerSongs(singerId, limit = 50, cookie = '') {
  // 同 playlist_detail：参数类型未声明 limit，接口实际支持，保留传参、就地放宽。
  const res = await ncm.artists(/** @type {any} */ ({
    id: parseInt(singerId),
    limit: Math.min(limit, 100),
    timeout: REQUEST_TIMEOUT_MS,
    ...(cookie ? { cookie } : {}),
  }));
  const songs = /** @type {NeteaseSong[]} */ (bodyOf(res).hotSongs || []);
  return songs.slice(0, limit).map(s => ({
    id: String(s.id),
    title: s.name,
    artist: (s.ar || []).map(a => a.name).join(' / '),
    album: s.al?.name || '',
    albumMid: String(s.al?.id || ''),
    cover: s.al?.picUrl ? s.al.picUrl + '?param=300y300' : '',
    duration: s.dt || 0,
    source: 'netease',
  }));
}

/**
 * 获取歌手专辑列表
 * @param {string} singerId
 * @param {number} [pageNo]
 * @param {number} [pageSize]
 * @returns {Promise<{albums: Array<Record<string, unknown>>, total: number, page: number}>}
 */
async function neteaseGetSingerAlbums(singerId, pageNo = 1, pageSize = 20) {
  const res = await ncm.artist_album(/** @type {any} */ ({
    id: parseInt(singerId),
    limit: pageSize,
    offset: (pageNo - 1) * pageSize,
    timeout: REQUEST_TIMEOUT_MS,
  }));
  const body = bodyOf(res);
  const albums = /** @type {NeteaseAlbum[]} */ (body.hotAlbums || []);
  const total = body.artist?.albumSize || albums.length;
  return {
    albums: albums.map(a => ({
      id: String(a.id),
      mid: String(a.id),
      title: a.name,
      artist: a.artist?.name || '',
      cover: a.picUrl ? a.picUrl + '?param=300y300' : '',
      songCount: a.size || 0,
      publishTime: a.publishTime ? new Date(a.publishTime).toISOString().slice(0, 10) : '',
      source: 'netease',
    })),
    total,
    page: pageNo,
  };
}

/**
 * 获取专辑内歌曲
 * @param {string} albumId
 * @param {number} [limit]
 * @param {string} [cookie]
 * @returns {Promise<Array<Record<string, unknown>>>}
 */
async function neteaseGetAlbumSongs(albumId, limit = 999, cookie = '') {
  const res = await ncm.album(/** @type {any} */ ({
    id: parseInt(albumId),
    timeout: REQUEST_TIMEOUT_MS,
    ...(cookie ? { cookie } : {}),
  }));
  const songs = /** @type {NeteaseSong[]} */ (bodyOf(res).songs || []);
  return songs.slice(0, limit).map(s => ({
    id: String(s.id),
    title: s.name,
    artist: (s.ar || []).map(a => a.name).join(' / '),
    album: s.al?.name || '',
    cover: s.al?.picUrl ? s.al.picUrl + '?param=300y300' : '',
    duration: s.dt || 0,
    source: 'netease',
  }));
}

module.exports = {
  // ── PlatformManifest（v3 单一事实来源）──────────────────────
  id: 'netease',
  name: '网易云音乐',
  nameEn: 'NetEase',
  icon: '🎵',
  badge: { bg: 'rgba(230,50,50,.15)', fg: 'var(--c-danger)', border: 'rgba(230,50,50,.2)' },
  hosts: { origins: ['https://music.163.com'] },
  playReferer: 'https://music.163.com/',
  homeSections: [
    { sec: 'netease.tops', titleKey: 'home.subtab.tops', kind: 'list' },
    { sec: 'netease.hot', titleKey: 'home.subtab.hot', kind: 'list' },
    { sec: 'netease.new', titleKey: 'home.subtab.new', kind: 'list' },
    { sec: 'netease.original', titleKey: 'home.subtab.original', kind: 'list' },
    { sec: 'netease.playlists', titleKey: 'home.subtab.playlists', kind: 'list', expand: 'playlist' },
  ],
  linkPatterns: [
    // 歌曲：/song?id=123 或 /song/#/123（旧版 hash 路由）
    { type: 'song', re: /music\.163\.com\/song(?:\/#\/|#\/)?(?:\?id=|\/)?(\d{4,15})/, extract: (/** @type {RegExpExecArray} */ m) => m[1] },
    // 专辑：/album?id=123 或 /album/123
    { type: 'album', re: /music\.163\.com\/album(?:\?id=|\/)(\d{4,15})/, extract: (/** @type {RegExpExecArray} */ m) => m[1] },
    // 歌单：/playlist?id=123（当作专辑处理——上层逐首入队）
    { type: 'playlist', re: /music\.163\.com\/playlist(?:\?id=|\/)(\d{4,15})/, extract: (/** @type {RegExpExecArray} */ m) => m[1] },
  ],
  // aggregateLimit = 单曲搜索页大小。小于页大小会把已经取回的歌丢掉。
  policies: { order: 10, fallbackSource: true, probeable: true, aggregateLimit: SEARCH_PAGE_SIZE },

  // ── 实现（方法存在 = 能力存在）──────────────────────────────
  search: neteaseSearch,
  getUrl: neteaseGetUrl,
  getLyrics: neteaseGetLyrics,
  getSongDetail: neteaseGetSongDetail,
  verifyCookie: neteaseVerifyCookie,
  searchAlbum: neteaseSearchAlbum,
  getAlbumSongs: neteaseGetAlbumSongs,
  searchSinger: neteaseSearchSinger,
  getSingerSongs: neteaseGetSingerSongs,
  getSingerAlbums: neteaseGetSingerAlbums,
  // 歌单 / 推荐域（v3 阶段 1 收尾：正式纳入 manifest，
  // 使 gateway 与 capabilities 可从方法存在性推导，不再靠硬编码映射表）
  getPlaylistSongs: neteaseGetPlaylistDetail,
  getTopList: neteaseGetTopList,
  getRecommendPlaylists: neteaseGetRecommendPlaylists,

  // ── 老式具名导出（阶段 3 清理前保留）────────────────────────
  neteaseSearch,
  neteaseGetUrl,
  neteaseGetLyrics,
  neteaseGetSongDetail,
  neteaseVerifyCookie,
  neteaseGetPlaylistDetail,
  neteaseGetTopList,
  neteaseGetRecommendPlaylists,
  neteaseSearchAlbum,
  neteaseSearchSinger,
  neteaseGetSingerSongs,
  neteaseGetSingerAlbums,
  neteaseGetAlbumSongs,
  NETEASE_TOP_MAP,
};
