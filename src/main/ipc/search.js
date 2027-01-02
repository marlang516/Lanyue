/**
 * 搜索 / 歌词 / 推荐 IPC —— 三层架构接线层
 *
 * 注册：search-music / get-lyrics / get-home-recommendations /
 *       get-home-section / get-playlist-songs / search-singer / get-singer-songs /
 *       get-singer-albums / get-album-songs / search-album / get-song-by-link /
 *       get-platforms / get-source-health / probe-sources
 *
 * 参数形状校验（keyword 截断、page/limit 钳制）已上移至 IPC 契约
 * （src/shared/ipcContract.js，经 ./register 的 handle 统一执行），
 * handler 只接收规范化后的位置参数。
 *
 * 所有业务逻辑委托给 domain/*，所有外部依赖经 infra/* 注入。
 * 本模块不直接 require electron / api / prefs / cookieStore 等全局模块。
 */

const { handle } = require('./register');

/**
 * @typedef {typeof import('./search/domain')} SearchDomain
 * @typedef {{ api: typeof import('./search/infra/api'), cookie: typeof import('./search/infra/cookie'), logger: typeof import('./search/infra/logger') }} SearchInfra
 */

/**
 * @param {{ domain?: SearchDomain, infra?: SearchInfra }} [deps]
 */
function register(deps = {}) {
  const { domain, infra } = deps;

  // 注册期 fail-fast：缺失必填依赖立即抛错，避免拖到首个 IPC 调用才暴露
  if (!domain || typeof domain !== 'object') {
    throw new Error('[ipc/search] 必须注入 domain');
  }
  if (!infra || typeof infra !== 'object') {
    throw new Error('[ipc/search] 必须注入 infra');
  }
  /** @type {readonly (keyof SearchDomain)[]} */
  const requiredDomain = [
    'searchMusic',
    'getLyrics',
    'getHomeRecommendations',
    'getHomeSection',
    'getPlaylistSongs',
    'searchSinger',
    'getSingerSongs',
    'getSingerAlbums',
    'getAlbumSongs',
    'searchAlbum',
    'getSongByLink',
    'getPlatforms',
    'getSourceHealth',
    'probeSources',
  ];
  for (const name of requiredDomain) {
    if (typeof domain[name] !== 'function') {
      throw new Error(`[ipc/search] domain.${name} 必须是函数`);
    }
  }
  if (!infra.api || !infra.cookie || !infra.logger) {
    throw new Error('[ipc/search] infra 必须包含 api/cookie/logger');
  }

  const { api, cookie, logger } = infra;

  // ── 搜索 ──────────────────────────────────────────────
  handle('search-music', async (_, keyword, source, page) => {
    try {
      return await domain.searchMusic({
        api,
        keyword,
        source,
        page,
        opts: { loggedIn: cookie.getLoggedInSources() },
      });
    } catch (e) {
      return { error: e instanceof Error ? e.message : String(e), songs: [] };
    }
  });

  // ── 歌词 ──────────────────────────────────────────────
  handle('get-lyrics', async (_, id, source, title, artist) => {
    try {
      return await api.getLyrics(id, source, title, artist);
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      logger.warn('获取歌词失败:', msg);
      return { lrc: '', error: msg };
    }
  });

  // ── 首页推荐 ──────────────────────────────────────────
  handle('get-home-recommendations', async () => {
    try {
      return await domain.getHomeRecommendations({ api });
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      logger.warn('获取推荐内容失败:', msg);
      return { netease: { tops: [], playlists: [] }, qq: { playlists: [] }, error: msg };
    }
  });

  handle('get-home-section', async (_, section) => {
    try {
      return await domain.getHomeSection({ api, section });
    } catch (e) {
      return { ok: false, section, data: [], error: e instanceof Error ? e.message : String(e) };
    }
  });

  // ── 歌单 / 专辑曲目 ───────────────────────────────────
  handle('get-playlist-songs', async (_, platform, id, limit) => {
    try {
      return await domain.getPlaylistSongs({ api, platform, id, limit });
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      logger.warn('获取歌单歌曲失败:', msg);
      return [];
    }
  });

  handle('get-album-songs', async (_, platform, albumMid, limit) => {
    try {
      return await domain.getAlbumSongs({ api, platform, albumMid, limit });
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      logger.warn('获取专辑歌曲失败:', msg);
      return [];
    }
  });

  // ── 歌手 ──────────────────────────────────────────────
  handle('search-singer', async (_, keyword, source, page) => {
    try {
      return await domain.searchSinger({ api, keyword, source, page });
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      logger.warn('搜索歌手失败:', msg);
      return { singers: [], total: 0 };
    }
  });

  handle('get-singer-songs', async (_, singerMid, limit, platform) => {
    try {
      return await domain.getSingerSongs({ api, singerMid, limit, platform });
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      logger.warn('获取歌手歌曲失败:', msg);
      return [];
    }
  });

  handle('get-singer-albums', async (_, singerMid, source, pageNo, pageSize) => {
    try {
      return await domain.getSingerAlbums({ api, singerMid, source, pageNo, pageSize });
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      logger.warn('获取歌手专辑失败:', msg);
      return { albums: [], total: 0 };
    }
  });

  // ── 专辑搜索 ──────────────────────────────────────────
  handle('search-album', async (_, keyword, source, page) => {
    try {
      return await domain.searchAlbum({ api, keyword, source, page });
    } catch (e) {
      return { albums: [], total: 0, error: e instanceof Error ? e.message : String(e) };
    }
  });

  // ── 链接识别 ──────────────────────────────────────────
  handle('get-song-by-link', async (_, text) => {
    try {
      return await domain.getSongByLink({ api, text: String(text || '') });
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      logger.warn('链接识别失败:', msg);
      return { matched: false, error: msg };
    }
  });

  // ── 平台清单（v3）────────────────────────────────────
  // 渲染层的平台名 / 图标 / 徽标配色 / 下拉选项 / 能力全部由这一次调用驱动。
  // 平台 id 清单以各平台 manifest 为唯一来源；渲染层仅保留 format.ts 的品牌名兜底表
  // （未命中的新平台用这里下发的 manifest.name），新增平台无需改渲染层清单。
  handle('get-platforms', () => {
    try {
      return domain.getPlatforms({ api });
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      logger.warn('获取平台清单失败:', msg);
      return [];
    }
  });

  // ── 源可用性探针（P2）─────────────────────────────────
  // 被动健康度快照：getDownloadUrlSmart 各环节记的滑动窗口统计
  handle('get-source-health', () => {
    try {
      return domain.getSourceHealth({ api, sources: api.getProbeSources() });
    } catch (_e) {
      return {};
    }
  });

  // 主动探测：各源搜一首公共曲并尝试取流。搜索通=源可达；取流通=源健康。
  // 探测结果记入 sourceHealth 滑动窗口（与真实下载共用同一分数）。
  handle('probe-sources', async () => {
    try {
      return await domain.probeSources({ api, logger });
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      logger.warn('探测源失败:', msg);
      return { probes: [], health: {} };
    }
  });
}

module.exports = { register };
