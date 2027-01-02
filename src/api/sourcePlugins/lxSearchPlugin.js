/**
 * 把「声明支持搜索的 LX 音源」注册成 lanyue 的一等音源（pluginRegistry 插件）
 *
 * 背景：LX 官方自定义源协议只提供 musicUrl 取流；社区里有源声明了 `search` 动作
 * （info: { keyword, page, limit } → 歌曲数组）。本模块把这个可选扩展映射成
 * lanyue 平台的 search/getUrl，使它能像内置源一样进入搜索聚合、来源筛选与换源。
 *
 * 歌曲 id 采用 `lxq:<lxPlatform>.<base64url(musicInfo)>`：播放/下载时只拿得到 id，
 * 把 musicInfo 一并编码进 id，getUrl 无需服务端状态即可还原取流参数。
 */

'use strict';

const { asSong } = require('../songShape');
const { fail } = require('../../shared/errors');
const { pickLxQuality, buildLxMusicInfo } = require('./lxCompat');
const { extFromLxUrl } = require('./lxProviders');

/**
 * @typedef {Object} LxPlatformDecl
 * @property {boolean} [canPlay]
 * @property {boolean} [searchAction]
 * @property {string} [lanyueId]
 * @property {string[]} [qualitys]
 */

/**
 * @typedef {Object} LxSearchRuntime
 * @property {string} id
 * @property {string} name
 * @property {Record<string, LxPlatformDecl>} platforms
 * @property {(platform: string, keyword: string, page: number) => Promise<Array<Record<string, unknown>>>} search
 * @property {(platform: string, quality: string, musicInfo: unknown) => Promise<string>} resolveUrl
 */

/**
 * @typedef {{warn?: (msg: string) => void}|null} LxLogger
 */

const MAX_RESULTS = 50;
const MAX_ID_LEN = 2000;

const LX_SEARCH_BADGE = Object.freeze({
  bg: 'rgba(56,189,248,.16)',
  fg: '#38bdf8',
  border: 'rgba(56,189,248,.32)',
});

/**
 * @param {unknown} v
 * @param {number} max
 * @returns {string}
 */
function capStr(v, max) {
  if (v == null) return '';
  return String(v).slice(0, max);
}

/**
 * 编码搜索结果 id（内嵌 musicInfo）。
 * @param {string} lxPlatform
 * @param {unknown} musicInfo
 * @returns {string}
 */
function encodeLxSongId(lxPlatform, musicInfo) {
  /** @type {Record<string, unknown>} */
  const info = {};
  for (const [k, v] of Object.entries(/** @type {Record<string, unknown>} */ (musicInfo || {}))) {
    if (v == null) continue;
    if (typeof v === 'string') info[k] = v.slice(0, 300);
    else if (typeof v === 'number' || typeof v === 'boolean') info[k] = v;
    else if (k === '_types' && v && typeof v === 'object') info[k] = v;
  }
  const b64 = Buffer.from(JSON.stringify(info), 'utf8').toString('base64url');
  const id = `lxq:${lxPlatform}.${b64}`;
  return id.length <= MAX_ID_LEN ? id : `lxq:${lxPlatform}.${b64.slice(0, MAX_ID_LEN - 8)}`;
}

/**
 * 解码 id。失败返回 null。
 * @param {unknown} id
 * @returns {{platform:string, musicInfo:Record<string, unknown>}|null}
 */
function decodeLxSongId(id) {
  const m = /^lxq:([a-z]{2})\.([A-Za-z0-9_-]+)$/.exec(String(id || ''));
  if (!m) return null;
  try {
    const obj = JSON.parse(Buffer.from(m[2], 'base64url').toString('utf8'));
    if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return null;
    return { platform: m[1], musicInfo: obj };
  } catch (_e) {
    return null;
  }
}

/**
 * 为一个 LX 运行时构造可注册进 pluginRegistry 的搜索/取流插件。
 * 仅当至少一个平台声明了 search / musicSearch 动作时才有意义。
 *
 * @param {LxSearchRuntime} runtime buildLxRuntime 返回的 runtime
 * @param {LxLogger} [logger]
 * @returns {Object|null}
 */
function createLxSearchPlugin(runtime, logger = null) {
  if (!runtime || !runtime.platforms) return null;
  const searchable = Object.keys(runtime.platforms).filter((p) => runtime.platforms[p].searchAction);
  if (!searchable.length) return null;

  const pluginId = `lx:${runtime.id}`;

  const plugin = {
    id: pluginId,
    name: runtime.name,
    nameEn: runtime.name,
    icon: '🔍',
    badge: { ...LX_SEARCH_BADGE },
    hosts: { origins: [] },
    policies: {
      order: 300,
      fallbackSource: true,
      probeable: false,
      aggregateLimit: 20,
      pageSize: 20,
    },

    /**
     * @param {unknown} keyword
     * @param {number} [page]
     */
    async search(keyword, page = 1) {
      const kw = capStr(keyword, 200).trim();
      const pg = Math.max(1, Math.min(99, parseInt(String(page), 10) || 1));
      if (!kw) return [];
      const tasks = searchable.map((p) => Promise.resolve()
        .then(() => runtime.search(p, kw, pg))
        .then((list) => list.map((item) => ({ platform: p, item })))
        .catch((e) => {
          try { if (logger && typeof logger.warn === 'function') logger.warn(`[lx-source:${runtime.id}] ${p} 搜索失败: ${(e && e.message) || e}`); } catch (_e) { /* 忽略 */ }
          return [];
        }));
      const groups = await Promise.all(tasks);
      /** @type {unknown[]} */
      const out = [];
      const seen = new Set();
      for (const group of groups) {
        for (const { platform, item } of group) {
          const key = `${platform}:${item.id}`;
          if (seen.has(key)) continue;
          seen.add(key);
          out.push(asSong({
            id: encodeLxSongId(platform, item.musicInfo),
            title: item.title,
            artist: item.artist,
            album: item.album,
            cover: item.cover,
            duration: item.duration,
            source: pluginId,
          }));
          if (out.length >= MAX_RESULTS) return out;
        }
      }
      return out;
    },

    getUrl: makeGetUrl(runtime),
  };

  return plugin;
}

/**
 * 生成共享的 getUrl：id 解码 → LX musicUrl 取流。
 * @param {LxSearchRuntime} runtime
 * @returns {(id: unknown, quality: unknown) => Promise<unknown>}
 */
function makeGetUrl(runtime) {
  return async function getUrl(id, quality) {
    const decoded = decodeLxSongId(id);
    if (!decoded) return fail('BAD_PARAMS', '无效的 LX 搜索歌曲 id');
    const decl = runtime.platforms[decoded.platform];
    if (!decl || !decl.canPlay) return fail('BAD_PARAMS', '该 LX 音源不支持此平台取流');
    const lxQuality = pickLxQuality(/** @type {string[]} */ (decl.qualitys), /** @type {string} */ (quality));
    if (!lxQuality) return fail('BAD_PARAMS', '该 LX 音源不支持所选音质');
    try {
      const url = await runtime.resolveUrl(decoded.platform, lxQuality, decoded.musicInfo);
      return { url, ext: extFromLxUrl(url) };
    } catch (e) {
      return fail('FETCH_FAILED', e instanceof Error ? e.message : 'LX 音源取流失败', { fatal: false });
    }
  };
}

/**
 * 为「仅声明取流能力」的 LX 源构造代理搜索插件：
 * search 阶段按它声明的平台走内置平台搜索（searchFn = gateway.search），
 * 结果 id 内嵌 musicInfo 并把 source 标成该 LX 源；getUrl 走该 LX 源的 musicUrl。
 *
 * 不参与「全部」聚合（aggregateLimit=0，避免同一平台结果重复刷屏），
 * 也不作为跨源换源候选（fallbackSource=false）；只在用户显式选该源时搜索。
 *
 * @param {LxSearchRuntime} runtime
 * @param {{searchFn: (platformId: string, keyword: string, page: number) => Promise<unknown[]>, logger?: LxLogger}} [opts]
 * @returns {Object|null}
 */
function createLxProxySearchPlugin(runtime, { searchFn, logger = null } = /** @type {any} */ ({})) {
  if (!runtime || !runtime.platforms || typeof searchFn !== 'function') return null;
  const playable = Object.keys(runtime.platforms).filter((p) => runtime.platforms[p].canPlay);
  if (!playable.length) return null;
  const pluginId = `lx:${runtime.id}`;

  return {
    id: pluginId,
    name: runtime.name,
    nameEn: runtime.name,
    icon: '🔍',
    badge: { ...LX_SEARCH_BADGE },
    hosts: { origins: [] },
    policies: {
      order: 310,
      fallbackSource: false,
      probeable: false,
      aggregateLimit: 0,
      pageSize: 20,
    },

    /**
     * @param {unknown} keyword
     * @param {number} [page]
     */
    async search(keyword, page = 1) {
      const kw = capStr(keyword, 200).trim();
      const pg = Math.max(1, Math.min(99, parseInt(String(page), 10) || 1));
      if (!kw) return [];
      const groups = await Promise.all(playable.map(async (platform) => {
        const decl = runtime.platforms[platform];
        try {
          const songs = await searchFn(/** @type {string} */ (decl.lanyueId), kw, pg);
          /** @type {Array<{platform: string, song: Record<string, unknown>, musicInfo: Record<string, unknown>}>} */
          const out = [];
          for (const song of (Array.isArray(songs) ? songs : [])) {
            if (!song || typeof song !== 'object') continue;
            const base = buildLxMusicInfo(song);
            if (!base) continue;
            out.push({ platform, song: /** @type {Record<string, unknown>} */ (song), musicInfo: base.musicInfo });
          }
          return out;
        } catch (e) {
          try { if (logger && typeof logger.warn === 'function') logger.warn(`[lx-source:${runtime.id}] 代理搜索 ${decl.lanyueId} 失败: ${e instanceof Error ? e.message : e}`); } catch (_e) { /* 忽略 */ }
          return [];
        }
      }));
      /** @type {unknown[]} */
      const out = [];
      const seen = new Set();
      for (const group of groups) {
        for (const { platform, song, musicInfo } of group) {
          const key = `${platform}:${song.id}`;
          if (seen.has(key)) continue;
          seen.add(key);
          out.push(asSong({
            id: encodeLxSongId(platform, musicInfo),
            title: capStr(song.title, 500),
            artist: capStr(song.artist, 500),
            album: capStr(song.album, 500),
            cover: capStr(song.cover, 2000),
            duration: Number(song.duration) || 0,
            source: pluginId,
          }));
          if (out.length >= MAX_RESULTS) return out;
        }
      }
      return out;
    },

    getUrl: makeGetUrl(runtime),
  };
}

module.exports = {
  createLxSearchPlugin,
  createLxProxySearchPlugin,
  encodeLxSongId,
  decodeLxSongId,
  LX_SEARCH_BADGE,
};
