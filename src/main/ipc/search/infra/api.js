/**
 * 搜索域 infra —— API 调用封装
 * 仅负责调用 src/api 的各路由，不含业务判断。
 */

const api = require('../../../../api');

module.exports = {
  /**
   * @param {unknown} keyword
   * @param {string} source
   * @param {number} [page]
   * @param {{loggedIn?: string[]}} [opts]
   */
  searchMusic: (keyword, source, page, opts) =>
    api.searchMusic(keyword, source, page, opts),

  /**
   * @param {string} id
   * @param {string} source
   * @param {string} [title]
   * @param {string} [artist]
   */
  getLyrics: (id, source, title, artist) =>
    api.getLyrics(id, source, title, artist),

  getHomeRecommendations: () => api.getHomeRecommendations(),

  /** @param {string} section */
  getHomeSection: (section) => api.getHomeSection(section),

  /**
   * @param {string} platform
   * @param {string} id
   * @param {number} [limit]
   */
  getPlaylistSongs: (platform, id, limit) =>
    api.getPlaylistSongs(platform, id, limit),

  /**
   * @param {string} keyword
   * @param {string} [source]
   * @param {number} [page]
   */
  searchSinger: (keyword, source, page) =>
    api.searchSinger(keyword, source, page),

  /**
   * @param {string} singerMid
   * @param {number} [limit]
   * @param {string} [platform]
   */
  getSingerSongs: (singerMid, limit, platform) =>
    api.getSingerSongs(singerMid, limit, platform || ''),

  /**
   * @param {string} singerMid
   * @param {string} [source]
   * @param {number} [pageNo]
   * @param {number} [pageSize]
   */
  getSingerAlbums: (singerMid, source, pageNo, pageSize) =>
    api.getSingerAlbums(singerMid, source, pageNo, pageSize),

  /**
   * @param {string} platform
   * @param {string} albumMid
   * @param {number} [limit]
   */
  getAlbumSongs: (platform, albumMid, limit) =>
    api.getAlbumSongs(platform, albumMid, limit),

  /**
   * @param {unknown} keyword
   * @param {string} [source]
   * @param {number} [page]
   */
  searchAlbum: (keyword, source, page) =>
    api.searchAlbum(keyword, source, page),

  /** @param {string} text */
  getSongByLink: (text) => api.getSongByLink(text),

  getPlatforms: () => api.registry.toClientPayload(),

  /** @param {string[]} sources */
  getSourceHealthMap: (sources) => api.getSourceHealthMap(sources),

  /**
   * @param {string} source
   * @param {unknown} ok
   */
  recordProbeResult: (source, ok) => api.recordProbeResult(source, ok),

  getProbeSources: () => api.registry.getProbeSources(),

  /**
   * @param {string} id
   * @param {string} source
   * @param {string} [quality]
   */
  getDownloadUrl: (id, source, quality) =>
    api.getDownloadUrl(id, source, quality),
};
