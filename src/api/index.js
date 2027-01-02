/**
 * 音乐 API 聚合层（v3 — 插件架构）
 *
 * 架构说明：
 *   - **平台 manifest 是唯一事实来源**：pluginRegistry 自动发现 platforms/ 目录，
 *     探针 / 换源候选 / CORS 白名单 / 链接识别 / 聚合条数 / 渲染层下拉
 *     全部由 registry 派生，本文件不再持有任何平台清单
 *   - 所有路由函数（searchMusic / getDownloadUrl / getLyrics 等）统一走插件系统
 *   - 新平台 = 在 platforms/ 新建 1 个文件，本文件无需改动
 *
 * 阶段 3 已移除：8 个原始平台模块再导出 + qqSearch/qqGetUrl/qqVerifyCookie 兼容别名。
 *   依据是全仓调用方普查（src/ test/ scripts/ .preview/ 零命中）。
 *   要取平台实现请用 registry.get(id) / registry.getCapabilities(id)，
 *   不要再从本模块 import 平台模块 —— 那会让"平台清单"重新长出第二份。
 */

/// <reference path="../types/qq-music-api.d.ts" />

/**
 * @typedef {import('./recommendations').RecommendationGateway & {
 *   search: (platformId: string, keyword: string, page?: number) => Promise<unknown[]>,
 *   searchRaw: (platformId: string, keyword: string, page?: number) => Promise<unknown>,
 *   searchAlbum: (platformId: string, keyword: string, page?: number) => Promise<{albums: unknown[], total: number}>,
 *   searchAlbumRaw: (platformId: string, keyword: string, page?: number) => Promise<unknown>,
 *   getUrl: (platformId: string, id: string, quality?: string) => Promise<import('../shared/dto').TrackResult>,
 *   getLyrics: (platformId: string, id: string) => Promise<{lrc: string}>,
 *   getLyricsByTitle: (platformId: string, title: string, artist: string|undefined) => Promise<{lrc: string}>,
 *   getSongDetail: (platformId: string, id: string) => Promise<unknown>,
 *   verifyCookie: (platformId: string, cookie: string) => Promise<{valid?: boolean, freshMusickey?: string, cookieRefreshed?: boolean}>
 * }} ApiGateway
 */

/**
 * @typedef {{get: (platform: string) => string|undefined|null}} CookieStoreLike
 */

const { defaultRegistry, loadPlatformPlugins } = require('./pluginRegistry');
const { createPlatformGateway } = require('./gateway');
const { planAggregateSearch, clipAggregateSongs, aggregateHasMore, singleSourceHasMore } = require('./services/aggregateSearch');
const recommendations = require('./recommendations');
const logger = require('../utils/logger');
const { normalizeQQCookie, detectQQCookieType, extractQQUin, extractQQMusickey } = require('../utils/cookie');
const sourceHealth = require('../utils/sourceHealth');
const crossSourceAggregate = require('../utils/crossSourceAggregate');
const { isUndecodablePath } = require('../shared/audioFormats.mjs');

// ── 注册平台插件（v3：registry 自动发现 platforms/ 目录）──────
// 平台顺序与各派生清单（探针 / 换源候选 / CORS 白名单 / 链接模式 /
// 聚合条数）全部由各平台 manifest 声明并派生，不再在此手写适配器。
// 新平台 = 在 platforms/ 新建 1 个文件。
const _registry = defaultRegistry;
loadPlatformPlugins(_registry);
logger.log(`[API] 平台加载完成，共 ${_registry.size} 个: ${_registry.getIds().join(', ')}`);

// ── Cookie 存储 ───────────────────────────────────────────
/** @type {CookieStoreLike|null|undefined} */
let cookieStore = null;

// ── 平台网关（v3 阶段 2：平台调用的唯一出口）─────────────────
// 所有对平台的调用都应经 gateway，而不是 registry.get(id).method()。
// gateway 负责：能力检查、cookie 注入、统一 safeRun、空值退化约定。
const gateway = /** @type {ApiGateway} */ (/** @type {unknown} */ (createPlatformGateway({
  registry: _registry,
  getCookie: (platform) => getCookie(platform),
})));
// 推荐域同样注入 gateway，消灭它原先的平台直连 + 手写分派
recommendations.setGateway(gateway);

// ── 用户音源插件（导入脚本 → 沙箱校验 → 与内置源同构注册）──────
// 启动时由主进程调用 initUserSources 加载并注册已启用音源；
// 未初始化时（如单测直接 require api）零副作用，内置 8 源行为不变。
/**
 * @param {{userDataDir: string, hostVersion?: string}} deps
 */
function initUserSources({ userDataDir, hostVersion }) {
  const sourcePlugins = require('./sourcePlugins');
  return sourcePlugins.initSourcePlugins({
    userDataDir,
    registry: /** @type {import('./sourcePlugins/manager').PluginRegistryLike} */ (/** @type {unknown} */ (_registry)),
    request,
    hostVersion: hostVersion || '0.0.0',
    logger,
    searchFn: (/** @type {string} */ platformId, /** @type {string} */ keyword, /** @type {number} */ page) => gateway.search(platformId, keyword, page),
  });
}

/** @param {CookieStoreLike|null|undefined} store */
function setCookieStore(store) {
  cookieStore = store;
  if (store) {
    const qqCookie = store.get('qq');
    if (qqCookie) _pushQQCookieToLib(qqCookie);
  }
  recommendations.setCookieReader(getCookie);
}
/**
 * @param {string} platform
 * @returns {string}
 */
function getCookie(platform) {
  if (!cookieStore) return '';
  return cookieStore.get(platform) || '';
}

// ─── QQ 音乐 Cookie 全局状态管理 ──────────────────────────
/** @param {string} cookie */
function _pushQQCookieToLib(cookie) {
  const qqMusic = require('qq-music-api');
  if (cookie) {
    qqMusic.setCookie(normalizeQQCookie(cookie));
  } else {
    qqMusic.setCookie('');
  }
}
/**
 * @param {string} platform
 * @param {string|undefined} cookie
 */
function updateCookie(platform, cookie) {
  if (platform !== 'qq') return;
  _pushQQCookieToLib(cookie || '');
}

// ─── 搜索聚合（插件架构版）─────────────────────────────────
// opts.loggedIn: string[] 已登录平台 id（跨源合并的择优排序用；
//   由 IPC handler 从 cookieStore 取出传入——api 层不直接读登录态，
//   与 aggregate-cross-source 的权威来源约定一致）
/**
 * @param {unknown} keyword
 * @param {string} source
 * @param {number} [page]
 * @param {{loggedIn?: string[]}} [opts]
 */
async function searchMusic(keyword, source, page = 1, opts) {
  if (!keyword || typeof keyword !== 'string' || !keyword.trim()) {
    return { songs: [], source: source || 'all', error: '搜索关键词不能为空' };
  }
  // 聚合走 searchRaw（不吞错）：平台异常由 fanOut 捕获并标记 ok=false，
  // failed[] 才能真正报出挂掉的源（M1）。单源路径仍走 search 的兜底。
  if (source === 'all') {
    // all: 并行搜索所有平台的「请求的那一页」。
    // aggregateLimit 等于该源搜索页大小（见各平台 manifest）：再往下截
    // 会把已经取回的歌丢掉。limit<=0 的源不参与（用户脚本用 0 退出）。
    // 跨源同曲合并（006）只标记不删除——同名不同曲的误判代价是用户找不到想要的版本。
    const allPlugins = _registry.getAll();
    const plan = planAggregateSearch(allPlugins, page);
    const active = plan.slots.filter((s) => s.limit > 0);
    const results = await gateway.fanOut(
      active.map((s) => /** @type {string} */ (s.id)),
      (id) => gateway.searchRaw(id, keyword, plan.page),
    );
    /** @type {string[]} */
    const failed = [];
    const groups = results.map((r, i) => {
      const slot = active[i];
      if (!r.ok) {
        failed.push(/** @type {string} */ (slot.id));
        return { source: slot.id, songs: [], limit: slot.limit };
      }
      return {
        source: slot.id,
        songs: clipAggregateSongs(r.value, slot.limit),
        limit: slot.limit,
      };
    });
    const merged = crossSourceAggregate.aggregateAcrossSources(/** @type {Array<{source?: string, songs?: import('../utils/crossSourceAggregate').AggSong[]}>} */ (groups));
    crossSourceAggregate.markVariants(merged.songs);
    const songs = crossSourceAggregate.orderMergedResults(
      merged.songs,
      (opts && opts.loggedIn) || []
    );
    return {
      songs,
      source: 'all',
      error: null,
      stats: merged.stats,
      failed,
      hasMore: aggregateHasMore(groups),
    };
  }
  if (!_registry.has(source)) return { songs: [], source, error: `未知平台: ${source}` };
  const plugin = _registry.get(source);
  const songs = await gateway.search(source, keyword, page);
  // hasMore 看搜索页大小（pageSize，缺省回退 aggregateLimit），与「是否进全部聚合」解耦：
  // 代理搜索源 aggregateLimit=0（不进「全部」）但 pageSize=20，显式选中时仍可翻页。
  return { songs, source, error: null, hasMore: singleSourceHasMore(plugin, songs) };
}

// ─── 专辑搜索（插件架构版）─────────────────────────────────
/**
 * @param {unknown} keyword
 * @param {string} [source]
 * @param {number} [page]
 */
async function searchAlbum(keyword, source = 'qq', page = 1) {
  if (!keyword || typeof keyword !== 'string' || !keyword.trim()) {
    return { albums: [], total: 0 };
  }

  if (source !== 'all') {
    return await gateway.searchAlbum(source, keyword, page);
  }

  // all: 并行搜索所有支持专辑的平台（能力由 registry 推导）
  const ids = gateway.platformsWith('album');
  const results = await gateway.fanOut(ids, (id) => gateway.searchAlbumRaw(id, keyword, page));
  /** @type {string[]} */
  const failed = [];
  /** @type {Array<{mid?: unknown, source?: string, publishTime?: string}>} */
  const allAlbums = [];
  const seen = new Set();
  for (const r of results) {
    const value = /** @type {{albums?: Array<{mid?: unknown, source?: string, publishTime?: string}>}|undefined} */ (r.value);
    if (!r.ok || !value || !Array.isArray(value.albums)) {
      if (r && r.platform) failed.push(r.platform);
      continue;
    }
    for (const a of value.albums) {
      const mid = a && a.mid != null ? String(a.mid).trim() : '';
      if (mid) {
        const source = (a && a.source) || r.platform || '';
        const key = `${source}\u0001${mid}`;
        if (seen.has(key)) continue;
        seen.add(key);
      }
      allAlbums.push(a);
    }
  }
  allAlbums.sort((a, b) => {
    if (!a.publishTime && !b.publishTime) return 0;
    if (!a.publishTime) return 1;
    if (!b.publishTime) return -1;
    return b.publishTime.localeCompare(a.publishTime);
  });
  return { albums: allAlbums, total: allAlbums.length, page, failed };
}

// ─── 下载 URL 聚合（插件架构版）────────────────────────────
/**
 * @param {string} id
 * @param {string} source
 * @param {string} [quality]
 */
async function getDownloadUrl(id, source, quality) {
  return gateway.getUrl(source, id, quality);
}

// ── 智能取流（换源机制）───────────────────────────────────
// 实现已抽到 services/resolveTrackService.js（Sprint B）：
//   本文件只保留「组装依赖 + 薄委托」的 facade 角色。
// 换源策略（何时换、候选从哪来、健康度怎么记）全在 service 内，
// 使该策略可独立单测（桩注入，不触网、不加载平台）。

const { findMatchedCandidates } = require('../utils/matchMusic');
const { createResolveTrackService } = require('./services/resolveTrackService');
const { crossSourceEnabled } = require('./services/fallbackPolicy');
const request = require('./request');
const { probeHeaders } = require('../shared/playReferer.mjs');

const resolveTrack = /** @type {{resolve: (song: import('../shared/dto').Song, quality?: string, options?: import('./services/resolveTrackService').ResolveOptions) => Promise<import('../shared/dto').TrackResult>}} */ (createResolveTrackService({
  getUrl: (id, source, quality) => gateway.getUrl(source, id, quality),
  searchFn: (platformId, keyword, page) => gateway.search(platformId, keyword, page),
  hasCookie: (platformId) => !!getCookie(platformId),
  findCandidates: /** @type {import('./services/resolveTrackService').ResolveDeps['findCandidates']} */ (/** @type {unknown} */ (findMatchedCandidates)),
  // 同平台 LX 音源兜底（音源插件页启用 LX 源后才生效；懒 require 避免模块初始化耦合）
  resolveLxUrl: (song, quality) => require('./sourcePlugins/lxProviders').resolveLxUrl(song, quality),
  sourceHealth: /** @type {import('./services/resolveTrackService').ResolveDeps['sourceHealth']} */ (/** @type {unknown} */ (sourceHealth)),
  // 候选直链预检：HEAD 被拒自动退化为 Range GET（见 request.testAudioLink）。
  // 第二参是取流结果。不带 Referer 时部分 CDN 回 200 且类型是 text，预检会把能播的
  // 候选当成死链丢掉。403 仍按不定证据接受，这里只补头。
  probeUrl: (url, result) => request.testAudioLink(url, { timeout: 6000, headers: probeHeaders(result) }),
  // 换源禁用平台清单：懒加载 prefs —— 本模块被大量测试 require，
  // 不在模块初始化期拖入 prefs 的磁盘路径依赖；未 init 时 get 自然落空按无禁用。
  getDisabledPlatforms: () => require('../utils/prefs').get('fallbackDisabledPlatforms'),
  // 跨源换源总开关：产品口径见 fallbackPolicy.crossSourceEnabled ——
  // 搜索结果里的歌只播它自己平台的音源，拿不到就诚实失败，不拿别家整曲冒充。
  fallbackEnabled: crossSourceEnabled,
  // 005 判据②：取流全败后的本地同曲回退。懒 require——本模块被大量测试 require，
  // 不在初始化期拖入 libraryIndex 的磁盘依赖。匹配用跨源同曲的严格口径
  // （歌名+歌手+时长 5s 容差）：防「晴天(伴奏)」顶替「晴天」；所请求歌缺时长
  // 或缺歌手则不回退（判据不全宁可漏判，与聚合层同一条纪律）。
  findLocalMatch: async (song) => {
    if (!song || !song.title || !song.artist || !(Number(song.duration) > 0)) return null;
    let files;
    try {
      const { loadIndex } = require('../utils/libraryIndex');
      const index = await loadIndex();
      files = (index && Array.isArray(index.songs)) ? index.songs : [];
    } catch (_e) { return null; /* 索引不可读=没有可回退的本地副本 */ }
    for (const f of files) {
      if (!f || !f.filePath || !(Number(f.durationMs) > 0)) continue;
      // 播放内核解不了的本地格式（APE/AIFF/WMA）不能作为本地回退命中：
      // 否则既播不出来，还可能把后面真正能播的同曲（如 FLAC）挡掉。
      if (isUndecodablePath(f.filePath)) continue;
      const hit = crossSourceAggregate.isCrossSourceSameSong(song, {
        title: /** @type {string|undefined} */ (f.title),
        artist: /** @type {string|undefined} */ (f.artist),
        duration: Number(f.durationMs),
      });
      if (hit) {
        const ext = (/\.(\w{2,4})$/.exec(String(f.filePath)) || [])[1];
        return { filePath: f.filePath, title: f.title, artist: f.artist, duration: Number(f.durationMs), ext };
      }
    }
    return null;
  },
}));

/**
 * 智能取流：本源 → （总开关开启且）失败可换源 → 跨源匹配候选逐个试。
 * 兼容 facade：签名与返回形状与重构前完全一致（零回归）。
 *
/**
 * 智能取流说明（行为由 resolveTrackService 决定，参数与返回值见 ResolveOptions / TrackResult）。
 * @returns {Promise<import('../shared/dto').TrackResult>} 成功形如 {url, ext, ...}，失败形如 {error, code, ...}
 */
/**
 * @param {import('../shared/dto').Song} song
 * @param {string|undefined} quality
 * @param {import('./services/resolveTrackService').ResolveOptions} [options]
 */
async function getDownloadUrlSmart(song, quality, options) {
  return resolveTrack.resolve(song, quality, options);
}

// 源健康度快照（设置页探针展示用）
/**
 * @param {string[]} sources
 */
function getSourceHealthMap(sources) {
  return sourceHealth.getHealthMap(sources);
}

// 主动探针结果记入**独立**的探测窗口（P2-7）。
//
// 原实现与被动下载共用同一分数，于是设置页里「点一次源可用性实测」会把全部源
// 一起打进换源排序的窗口 —— 弱网下这一下就把所有源降到末尾：用户为了诊断点的
// 按钮，反而把所有源都降权了。现在探测只用于展示（healthMap 的 probe 字段），
// 排序仍只看真实下载的表现。
/**
 * @param {string} source
 * @param {unknown} ok
 */
function recordProbeResult(source, ok) {
  sourceHealth.recordProbeResult(source, !!ok);
}


// ── 歌词聚合（插件架构版）─────────────────────────────────
/**
 * @param {string} id
 * @param {string} source
 * @param {string} [title]
 * @param {string} [artist]
 */
async function getLyrics(id, source, title, artist) {
  // 优先按来源获取
  const primary = await gateway.getLyrics(source, id);
  if (primary.lrc) return primary;

  // fallback 1：用 title/artist 去网易云搜（netease 是实现该兜底的首选源）
  if (title) {
    const results = /** @type {Array<{id: string}>} */ (await gateway.search('netease', `${title} ${artist}`, 1));
    if (results.length > 0) {
      const r = await gateway.getLyrics('netease', results[0].id);
      if (r.lrc) return r;
    }
  }

  // fallback 2：交给实现了 getLyricsByTitle 的平台按"歌名+歌手"兜底
  // （原先直连 kugou 的私有函数 ⇒ 绕过插件抽象，新平台无法参与这条 fallback）
  // 平台集合由 registry 的能力推导（capabilities.lyricsByTitle）决定。
  if (title) {
    for (const platformId of gateway.platformsWith('lyricsByTitle')) {
      const r = await gateway.getLyricsByTitle(platformId, title, artist);
      if (r.lrc) return r;
    }
  }

  return { lrc: '' };
}

// ─── 粘贴链接智能识别（cobalt 式「贴链接即得歌」）──────────
const { parseMusicLink, detectShortLink } = require('../utils/linkParser');

/**
 * 解析用户输入：链接 → { matched, song?, album?, playlist?, shortLink? }
 *
 * 单曲链接拉详情；专辑/歌单链接返回 { type, id, title } 由渲染层
 * 走现有专辑/歌单曲目流程（getAlbumSongs / getPlaylistSongs）。
 * 平台短链（163cn.tv / b23.tv）无法本地解析，返回 shortLink 标记。
 */
/**
 * @param {string} text
 */
async function getSongByLink(text) {
  const link = parseMusicLink(text);
  if (!link) {
    const short = detectShortLink(text);
    if (short) return { matched: false, shortLink: short };
    return { matched: false };
  }

  // 单曲：按平台拉详情
  if (link.type === 'song') {
    // 平台是否支持由 manifest 的 getSongDetail 方法存在性决定（capabilities.linkDetail）；
    // 原先这里是四路 if-else 硬编码，加平台必须回来加分支。
    const song = await gateway.getSongDetail(link.platform, link.id);
    if (!song) return { matched: true, link, error: '未能获取歌曲信息（链接可能已失效或需要登录）' };
    return { matched: true, link, song };
  }

  // 专辑/歌单：只解析出 { type, id }，渲染层复用现有曲目录入流程
  return { matched: true, link };
}

// ─── Cookie 验证聚合（插件架构版）──────────────────────────
/**
 * @param {string} platform
 * @param {string} cookie
 */
async function verifyCookie(platform, cookie) {
  return gateway.verifyCookie(platform, cookie);
}

// ─── 首页推荐 / 歌单 ───────────────────────────────────
const getHomeRecommendations = recommendations.getHomeRecommendations;
const getHomeSection         = recommendations.getHomeSection;
const getPlaylistSongs       = recommendations.getPlaylistSongs;
const getAlbumSongs          = recommendations.getAlbumSongs;
const searchSinger           = recommendations.searchSinger;
const getSingerSongs         = recommendations.getSingerSongs;
const getSingerAlbums        = recommendations.getSingerAlbums;

module.exports = {
  // 路由（插件架构）
  searchMusic,
  searchAlbum,
  getDownloadUrl,
  getDownloadUrlSmart,
  getSourceHealthMap,
  recordProbeResult,
  getLyrics,
  verifyCookie,
  getSongByLink,
  parseMusicLink,
  detectShortLink,
  // Cookie
  setCookieStore,
  getCookie,
  updateCookie,
  // 用户音源
  initUserSources,
  // 推荐
  getHomeRecommendations,
  getHomeSection,
  getPlaylistSongs,
  getAlbumSongs,
  searchSinger,
  getSingerSongs,
  getSingerAlbums,
  // 转发 utils/cookie
  detectQQCookieType,
  normalizeQQCookie,
  extractQQUin,
  extractQQMusickey,
  // 插件注册中心（供外部检查）
  registry: _registry,
  // 平台网关（平台调用的推荐入口；registry 用于查询事实，gateway 用于调用）
  gateway,
  // 统一错误码
  AppError: require('../shared/errors').AppError,
};
