/**
 * 酷狗音乐平台实现
 *
 * 基于酷狗公开 Web API：
 *   - songsearch.kugou.com 搜索
 *   - kugou.com/yy/index.php 获取播放/下载 URL
 *   - lyrics.kugou.com 获取歌词
 */

const request = require('../request');
const { readSearchJson } = require('../services/searchJson');
const logger = require('../../utils/logger');
const { asSong } = require('../songShape');
const { fail } = require('../../shared/errors');
const { decodeKrc } = require('../../utils/krcCodec');

/**
 * 搜索响应：优先走 request.consumeSearchBody（状态>=400 或非对象即抛）。
 * 桩测试会把 request 换成普通函数，那时退回「非对象就抛」，避免 4xx/坏 JSON 被当成 0 首。
 */
/** 单曲搜索每页条数。aggregateLimit 必须与它相同，否则合并前会丢掉本页多取回的歌。 */
const SEARCH_PAGE_SIZE = 30;

/**
 * @typedef {Object} KugouSearchSong
 * @property {string} [SongName]
 * @property {string} [SingerName]
 * @property {string} [AlbumName]
 * @property {string} [FileHash]
 * @property {number} [Duration]
 * @property {string} [SQFileHash]
 * @property {string} [HQFileHash]
 * @typedef {Object} KugouApiSong
 * @property {string} [hash]
 * @property {string} [sqhash]
 * @property {string} [hqhash]
 * @property {string} [filename]
 * @property {string} [songname]
 * @property {string} [album_name]
 * @property {string} [imgurl]
 * @property {number} [duration]
 * @typedef {Object} KugouAlbumApi
 * @property {string|number} [albumid]
 * @property {string|number} [albumID]
 * @property {string} [albumname]
 * @property {string} [albumName]
 * @property {string} [singername]
 * @property {string} [singerName]
 * @property {string} [imgurl]
 * @property {number} [songcount]
 * @property {number} [songCount]
 * @property {string} [publishtime]
 * @property {string} [publishTime]
 * @typedef {Object} KugouSingerApi
 * @property {string|number} [singerid]
 * @property {string|number} [singerID]
 * @property {string|number} [id]
 * @property {string} [singername]
 * @property {string} [singerName]
 * @property {string} [imgurl]
 * @property {string} [pic]
 * @property {string} [imgsmall]
 * @property {number} [songcount]
 * @property {number} [songCount]
 * @property {number} [albumcount]
 * @property {number} [albumCount]
 * @typedef {Object} KugouInfoResult
 * @property {string} [url]
 * @property {string} [play_url]
 * @property {string} [error]
 * @typedef {Object} KugouLyricCandidate
 * @property {string} [id]
 * @property {number|string} [krctype]
 * @property {number|string} [contenttype]
 * @property {string} [accesskey]
 * @typedef {{candidates?: KugouLyricCandidate[]}} KugouLyricSearch
 * @typedef {{content?: string}} KugouLyricDownload
 * @typedef {Object} KugouRankSong
 * @property {string} [hash]
 * @property {string} [songname]
 * @property {string} [filename]
 * @property {string} [h5_author_name]
 * @property {Array<{author_name?: string}>} [authors]
 * @property {string} [sqhash]
 * @property {string} [remark]
 * @property {string|number} [album_id]
 * @property {string} [album_sizable_cover]
 * @property {number} [duration]
 * @typedef {Object} KugouRankNode
 * @property {string|number} [rankid]
 * @property {string|number} [id]
 * @property {string} [rankname]
 * @property {string} [img_9]
 * @property {string} [banner_9]
 * @property {KugouRankNode[]} [children]
 * @typedef {Object} KugouPlaylistApi
 * @property {string|number} [specialid]
 * @property {string|number} [global_specialid]
 * @property {string} [specialname]
 * @property {string} [intro]
 * @property {string} [imgurl]
 * @property {number} [playcount]
 * @property {number} [songcount]
 * @typedef {Object} KugouSongDetail
 * @property {string} [hash]
 * @property {string} [FileName]
 * @property {string} [songname]
 * @property {string} [sq_hash]
 * @property {string} [SQFileHash]
 * @property {string} [hq_hash]
 * @property {string} [HQFileHash]
 * @property {string} [filename]
 * @property {string} [singername]
 * @property {string} [SingerName]
 * @property {string} [albumname]
 * @property {string} [AlbumName]
 * @property {number} [duration]
 * @property {number} [Duration]
 * @typedef {Object} KugouTopMap
 * @property {number} 飙升榜
 * @property {number} 网络热歌榜
 * @property {number} 短视频热歌榜
 * @property {number} TOP500
 */

// 编码/解码三种音质的 hash 到 id
const HASH_SEP = '::';

/**
 * @param {string} fileHash
 * @param {string} sqHash
 * @param {string} hqHash
 * @returns {string}
 */
function encodeKugouId(fileHash, sqHash, hqHash) {
  return `${fileHash}${HASH_SEP}${sqHash || ''}${HASH_SEP}${hqHash || ''}`;
}

/**
 * @param {string} encodedId
 * @returns {{fileHash:string, sqHash:string, hqHash:string}}
 */
function decodeKugouId(encodedId) {
  const parts = encodedId.split(HASH_SEP);
  return {
    fileHash: parts[0] || '',
    sqHash: parts[1] || '',
    hqHash: parts[2] || '',
  };
}

/**
 * 专辑曲目 / 歌手热门歌曲接口的条目 → 标准歌曲对象。
 *
 * 两个接口字段一致（hash / sqhash / hqhash / filename / album_name / imgurl /
 * duration），只差标题回退来源：album/song 在 filename 缺失时还能摊到
 * songname，singer/song 没有这个字段。id 统一走 encodeKugouId，字段收敛走 asSong。
 *
 * @param {KugouApiSong} s 接口条目
 * @param {string} splitText 用来切「歌手 - 歌名」的原始串
 * @returns {import('../songShape').Song}
 */
function kugouSongFromApi(s, splitText) {
  const parts = (splitText || '').split(' - ');
  const title = parts.length > 1 ? parts.slice(1).join(' - ') : (s.filename || '');
  const artist = parts.length > 1 ? parts[0] : '';
  return asSong({
    id: encodeKugouId(s.hash || '', s.sqhash || '', s.hqhash || ''),
    title,
    artist,
    album: s.album_name || '',
    cover: s.imgurl || (s.hash ? `https://imgessl.kugou.com/stdmusic/${s.hash.slice(0, 2)}/${s.hash}.jpg` : ''),
    duration: (s.duration || 0) * 1000,
    source: 'kugou',
  });
}

/**
 * 专辑接口条目 → 专辑对象（搜索专辑与歌手专辑共用，字段口径一致）
 * @param {KugouAlbumApi} a
 * @returns {{id:string, mid:string, title:string, artist:string, cover:string, songCount:number, publishTime:string, source:string}}
 */
function kugouAlbumFromApi(a) {
  return {
    id: String(a.albumid || a.albumID || ''),
    mid: String(a.albumid || a.albumID || ''),
    title: a.albumname || a.albumName || '',
    artist: a.singername || a.singerName || '',
    cover: a.imgurl || (a.albumid ? `https://imgessl.kugou.com/album/${String(a.albumid).slice(0, 2)}/${a.albumid}.jpg` : ''),
    songCount: a.songcount || a.songCount || 0,
    publishTime: (a.publishtime || a.publishTime || '').replace(/\s.*$/, ''),
    source: 'kugou',
  };
}

// 随机设备 ID（酷狗需要，用一次生成缓存）
let _mid = '';

function getMid() {
  if (!_mid) {
    _mid = Date.now().toString(36) + Math.random().toString(36).slice(2, 10);
  }
  return _mid;
}

/**
 * 搜索歌曲
 * @param {string} keyword
 * @param {number} page
 * @returns {Promise<Array<import('../songShape').Song>>}
 */
async function kugouSearch(keyword, page = 1) {
  if (!keyword || typeof keyword !== 'string') return [];
  const url = `https://songsearch.kugou.com/song_search_v2?keyword=${encodeURIComponent(keyword)}&page=${Number(page) || 1}&pagesize=${SEARCH_PAGE_SIZE}&platform=WebFilter`;
  const result = /** @type {{data?: {lists?: KugouSearchSong[]}}} */ (await readSearchJson(request, url, { timeout: 10000 }));
  const songs = result?.data?.lists || [];
  return songs.map((s) => asSong({
    title: s.SongName || '',
    artist: s.SingerName || '',
    album: s.AlbumName || '',
    cover: s.FileHash
      ? `https://imgessl.kugou.com/stdmusic/${s.FileHash.slice(0, 2)}/${s.FileHash}.jpg`
      : '',
    // 源单位是秒（Duration），这里折算成约定的毫秒
    duration: (s.Duration || 0) * 1000,
    source: 'kugou',
    // 将三种音质的 hash 编码到 id 中，方便 getUrl 按需取用
    id: encodeKugouId(s.FileHash || '', s.SQFileHash || '', s.HQFileHash || ''),
  }));
}

/**
 * 获取下载 URL（使用酷狗移动端 API v3）
 * @param {string} id
 * @param {string} [quality]
 * @returns {Promise<{url:string, ext:string}|{error:string, code:string, fatal:boolean}>}
 */
async function kugouGetUrl(id, quality = 'standard') {
  const { fileHash, sqHash, hqHash } = decodeKugouId(id);

  // H3：ext 必须跟随**实际选中的 hash 档位**，不能按请求音质查表 ——
  // 请求 lossless 但缺 SQFileHash 时会静默回落标准档 fileHash（mp3），
  // 若仍报 flac，落盘文件扩展名与内容不符，播放器按 flac 解码直接失败。
  let hash = fileHash;
  let ext = 'mp3';
  if (quality === 'lossless' && sqHash) { hash = sqHash; ext = 'flac'; }
  else if (quality === 'hq' && hqHash) { hash = hqHash; }

  if (!hash) return fail('BAD_PARAMS', '缺少歌曲 hash');

  try {
    // 主链路：m.kugou.com 移动端 playInfo（免费曲直接返回 sharefs URL，
    // 付费曲返回 error=需要付费）。原 mobilecdn.kugou.com 在部分网络下
    // DNS 污染（解析到腾讯 CDN，证书不匹配直接 TLS 报错），已弃用。
    let playUrl = '';
    let payError = '';
    const info = await request(`https://m.kugou.com/app/i/getSongInfo.php?cmd=playInfo&hash=${encodeURIComponent(hash)}`, { timeout: 10000 });
    if (info && typeof info === 'object') {
      const infoObj = /** @type {KugouInfoResult} */ (info);
      playUrl = infoObj.url || infoObj.play_url || '';
      payError = infoObj.error || '';
    }

    // 备选：trackercdn v2（key=md5(hash+kgcloudv2)）——部分网络下仍可用
    if (!playUrl) {
      try {
        const crypto = require('crypto');
        const key = crypto.createHash('md5').update(hash + 'kgcloudv2').digest('hex').toLowerCase();
        const cdnUrl = `https://trackercdn.kugou.com/i/v2/?appid=1005&pid=2&cmd=25&behavior=play&hash=${encodeURIComponent(hash)}&key=${encodeURIComponent(key)}&br=${quality === 'lossless' ? 2000 : quality === 'hq' ? 320 : 128}&mid=${encodeURIComponent(getMid())}`;
        const cdnResult = /** @type {{data?: KugouInfoResult}|KugouInfoResult} */ (await request(cdnUrl, { timeout: 8000 }));
        const cdnData = /** @type {KugouInfoResult} */ (/** @type {{data?: KugouInfoResult}} */ (cdnResult)?.data || cdnResult || {});
        if (cdnData.play_url) playUrl = cdnData.play_url;
      } catch (_e) { /* 备选失败走降级链 */ }
    }

    // 降级链：无损拿不到试 HQ，HQ 拿不到试标准
    if (!playUrl && quality === 'lossless') return kugouGetUrl(id, 'hq');
    if (!playUrl && quality === 'hq') return kugouGetUrl(id, 'standard');
    if (!playUrl) {
      // playInfo 明确说付费：版权错误码。文案只说本源没有整曲音源 ——
      // 跨源换源自af84b70 起默认关闭（fallbackPolicy.crossSourceEnabled），
      // 这里再写「已自动尝试其他源」就是在撒谎。
      if (payError && /付费|VIP|版权/.test(payError)) {
        return fail('COPYRIGHT_RESTRICTED', `酷狗：${payError}（该曲需付费或会员，本源无整曲音源）`, { fatal: false });
      }
      return fail('PLATFORM_CHANGED', '酷狗音源获取受限（反爬保护），请改用网易云/QQ音乐/B站搜索相同歌曲下载');
    }

    return { url: playUrl, ext };
  } catch (e) {
    const message = e instanceof Error ? e.message : String(e);
    logger.warn('[kugou] getPlayUrl 失败:', message);
    // 2026-10-13：这里原先是 `return { error: e.message }` —— 既无 code 也无 fatal，
    // 是取流成功率上的一个黑洞：既不触发跨源换源（无 code 可匹配白名单），
    // 也不被判为 fatal，队列会拿它去重试 maxAttempts 次，而网络故障重试是对的，
    // 反爬/接口变更重试是白跑。
    //
    // 现在补上 code（与 shared/errors 的码表对齐，勿另造字符串）：
    //   · 有 HTTP 状态 ⇒ 那条链的状态码本身就是最有价值的分类线索（403 = 签名
    //     过期，换源有意义；404/410 = 资源没了；5xx/429 = 网络侧，重试有意义）
    //   · 否则按 netClass 判是不是传输故障
    const status = Number(e && typeof e === 'object' ? /** @type {{statusCode?: number|string}} */ (e).statusCode : undefined) || null;
    const isTransport = (() => {
      try { return require('../../shared/netClass').isTransportFailure(e); } catch (_x) { return false; }
    })();
    if (status === 403) {
      // 实测形态：取流直链签名过期时上游一律 403。换个源通常能拿到新链。
      return fail('AUTH_EXPIRED', '酷狗：直链已过期或需要鉴权', { status, fatal: false });
    }
    if (status === 404 || status === 410) {
      return fail('UNAVAILABLE', '酷狗：音源不存在或已移除', { status, fatal: false });
    }
    return fail(
      isTransport ? 'NETWORK_ERROR' : 'PLATFORM_CHANGED',
      message || '请求失败',
      { status, fatal: !isTransport },
    );
  }
}

/**
 * 歌词链路核心：按歌曲 hash 搜候选 → 下载 → （官方 KRC 时）逐字解码。
 *
 * ⚠️ 2026-09-18 实测修正三处旧 bug（此前酷狗歌词在真实请求下**完全拿不到**）：
 *   - search 必须带 `hash=`（纯 keyword 端点返回 0 候选），`lrctxt=1` 才会给出
 *     krctype 字段；
 *   - 候选字段/下载参数是 `accesskey`（全小写），旧代码写的 accessToken 取不到值；
 *   - 官方候选（krctype=1 且 contenttype≠1）只有 fmt=krc 有内容，格式为
 *     base64+XOR+zlib 封装的逐字歌词（解码在 utils/krcCodec）。
 *
 * @param {string} fileHash 酷狗歌曲 hash（非编码 id）
 * @param {number} [timelengthMs] 歌曲时长（毫秒，可选，提高匹配度）
 * @returns {Promise<{lrc:string, karaoke?:Object}>}
 */
async function fetchLyricByHash(fileHash, timelengthMs = 0) {
  if (!fileHash) return { lrc: '' };
  const timelength = timelengthMs > 0 ? `&timelength=${Number(timelengthMs) || 0}` : '';
  const searchUrl = `https://lyrics.kugou.com/search?ver=1&man=yes&client=pc&keyword=${encodeURIComponent(fileHash)}&hash=${encodeURIComponent(fileHash)}&lrctxt=1${timelength}`;
  const searchResult = /** @type {KugouLyricSearch} */ (await request(searchUrl, { timeout: 8000 }));
  const candidates = searchResult?.candidates || [];
  if (!candidates.length || !candidates[0].id) return { lrc: '' };

  const first = candidates[0];
  const firstId = String(first.id);
  const fmt = (Number(first.krctype) === 1 && Number(first.contenttype) !== 1) ? 'krc' : 'lrc';
  const dlUrl = `https://lyrics.kugou.com/download?ver=1&client=pc&id=${encodeURIComponent(firstId)}&accesskey=${encodeURIComponent(first.accesskey || '')}&fmt=${fmt}&charset=utf8`;
  const dl = /** @type {KugouLyricDownload} */ (await request(dlUrl, { timeout: 8000 }));
  const content = dl?.content || '';
  if (!content) return { lrc: '' };

  if (fmt === 'krc') {
    try {
      const { parsed, lrc } = decodeKrc(content);
      return { lrc, karaoke: parsed };
    } catch (e) {
      logger.warn('[kugou] KRC 解码失败（不影响其余链路）:', e instanceof Error ? e.message : String(e));
      return { lrc: '' };
    }
  }
  // 酷狗 lrc 内容为 base64 编码
  try {
    return { lrc: Buffer.from(content, 'base64').toString('utf-8') };
  } catch {
    return { lrc: content };
  }
}

/**
 * 获取歌词（按歌曲 id）。返回 { lrc, karaoke? }。
 * @param {string} id - encodeKugouId 编码的三 hash 串
 * @returns {Promise<{lrc:string, karaoke?:Object}>}
 */
async function kugouGetLyrics(id) {
  if (!id) return { lrc: '' };
  try {
    const { fileHash } = decodeKugouId(id);
    return await fetchLyricByHash(fileHash);
  } catch (e) {
    logger.warn('酷狗获取歌词失败:', e instanceof Error ? e.message : String(e));
    return { lrc: '' };
  }
}

/**
 * 按「歌名+歌手」取歌词：先歌曲搜索解析出 hash 与时长，再走同一歌词链路。
 * @param {string} title
 * @param {string} [artist]
 * @returns {Promise<{lrc:string, karaoke?:Object}>}
 */
async function kugouGetLyricsByTitle(title, artist) {
  if (!title) return { lrc: '' };
  try {
    const songs = await kugouSearch(`${title} ${artist || ''}`.trim(), 1);
    if (!songs.length) return { lrc: '' };
    const { fileHash } = decodeKugouId(String(songs[0].id));
    return await fetchLyricByHash(fileHash, songs[0].duration || 0);
  } catch (e) {
    logger.warn('酷狗歌词 fallback 搜索失败:', e instanceof Error ? e.message : String(e));
    return { lrc: '' };
  }
}

/**
 * 搜索专辑
 * @param {string} keyword
 * @param {number} page
 * @returns {Promise<{albums: Array<Record<string, unknown>>, total: number, page: number}>}
 */
async function kugouSearchAlbum(keyword, page = 1) {
  const url = `https://mobilecdn.kugou.com/api/v3/search/album?keyword=${encodeURIComponent(keyword)}&page=${Number(page) || 1}&pagesize=30&sort=1`;
  const result = /** @type {{data?: {info?: KugouAlbumApi[], total?: number}}} */ (await readSearchJson(request, url, { timeout: 10000 }));
  const list = result?.data?.info || [];
  const total = result?.data?.total || 0;
  return {
    albums: list.map(kugouAlbumFromApi),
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
async function kugouSearchSinger(keyword, page = 1) {
  const url = `https://mobilecdn.kugou.com/api/v3/search/singer?keyword=${encodeURIComponent(keyword)}&page=${Number(page) || 1}&pagesize=10`;
  const result = /** @type {{data?: KugouSingerApi[]|{info?: KugouSingerApi[], total?: number}}} */ (await readSearchJson(request, url, { timeout: 10000 }));
  const list = /** @type {KugouSingerApi[]} */ (Array.isArray(result?.data) ? result.data : (/** @type {{info?: KugouSingerApi[]}} */ (result?.data || {}).info || []));
  const total = /** @type {{total?: number}} */ (result?.data || {}).total || list.length;
  return {
    singers: list.map(s => ({
      id: String(s.singerid || s.singerID || s.id || ''),
      mid: String(s.singerid || s.singerID || s.id || ''),
      name: s.singername || s.singerName || '',
      avatar: s.imgurl || s.pic || s.imgsmall || '',
      songCount: s.songcount || s.songCount || 0,
      albumCount: s.albumcount || s.albumCount || 0,
      source: 'kugou',
    })),
    total,
    page,
  };
}

/**
 * 获取专辑内歌曲
 * @param {string|number} albumId
 * @param {number} limit
 * @returns {Promise<Array<import('../songShape').Song>>}
 */
async function kugouGetAlbumSongs(albumId, limit = 999) {
  const url = `https://mobilecdn.kugou.com/api/v3/album/song?albumid=${encodeURIComponent(albumId)}&page=1&pagesize=${encodeURIComponent(limit)}`;
  const result = /** @type {{data?: {info?: KugouApiSong[]}}} */ (await request(url, { timeout: 10000 }));
  const list = result?.data?.info || [];
  return list.map(s => kugouSongFromApi(s, s.filename || s.songname || ''));
}

/**
 * 获取歌手热门歌曲
 * @param {string|number} singerId
 * @param {number} [limit]
 * @returns {Promise<Array<import('../songShape').Song>>}
 */
async function kugouGetSingerSongs(singerId, limit = 50) {
  const url = `https://mobilecdn.kugou.com/api/v3/singer/song?singerid=${encodeURIComponent(singerId)}&page=1&pagesize=${encodeURIComponent(Math.min(limit, 100))}`;
  const result = /** @type {{data?: {info?: KugouApiSong[]}}} */ (await request(url, { timeout: 10000 }));
  const list = result?.data?.info || [];
  return list.slice(0, limit).map(s => kugouSongFromApi(s, s.filename || ''));
}

/**
 * 获取歌手专辑列表
 * @param {string|number} singerId
 * @param {number} [pageNo]
 * @param {number} [pageSize]
 * @returns {Promise<{albums: Array<Record<string, unknown>>, total: number, page: number}>}
 */
async function kugouGetSingerAlbums(singerId, pageNo = 1, pageSize = 20) {
  const url = `https://mobilecdn.kugou.com/api/v3/singer/album?singerid=${encodeURIComponent(singerId)}&page=${encodeURIComponent(pageNo)}&pagesize=${encodeURIComponent(pageSize)}`;
  const result = /** @type {{data?: {info?: KugouAlbumApi[], total?: number}}} */ (await request(url, { timeout: 10000 }));
  const list = result?.data?.info || [];
  const total = result?.data?.total || 0;
  return {
    albums: list.map(kugouAlbumFromApi),
    total,
    page: pageNo,
  };
}

/**
 * 榜单名 → rankid 映射。
 *
 * 与 netease 的 NETEASE_TOP_MAP 同一约定：榜单是**产品配置**（投放哪几个榜
 * 是产品决定），不是平台能力，故不能由 registry 推导，只能显式声明。
 *
 * rankid 取自 mobileservice 榜单清单（2026-11-18 复测仍是这四个 id，
 * 且榜名仍是飙升榜 / 网络热歌榜 / 短视频热歌榜 / TOP500）。
 * 这里只登记要上首页的四个，与 netease 的「飙升/热歌/新歌/原创」四榜对齐。
 */
/** @type {KugouTopMap} */
const KUGOU_TOP_MAP = {
  飙升榜: 6666,
  网络热歌榜: 82831,
  短视频热歌榜: 52144,
  TOP500: 8888,
};

/**
 * mobileservice 榜单接口认 pagesize（2026-11-18 实测 pagesize=100 返回 100 条）。
 * 旧的 m.kugou.com/rank/info 单页写死 30 且现在整页被防爬壳替换，不再使用。
 */
const KUGOU_RANK_PAGE_SIZE = 100;

/**
 * 榜单歌曲列表。新接口在 data.info，旧桩与旧响应在 songs.list。
 * @param {{data?: {info?: KugouRankSong[]}, songs?: {list?: KugouRankSong[]}}|null|undefined} result
 * @returns {KugouRankSong[]}
 */
function kugouRankSongList(result) {
  if (Array.isArray(result?.data?.info)) return result.data.info;
  if (Array.isArray(result?.songs?.list)) return result.songs.list;
  return [];
}

/**
 * 把榜单接口的歌曲条目转成标准歌曲对象。
 *
 * 字段来源（2026-11-18 实测 mobileservice /api/v3/rank/song，
 * 旧 m.kugou.com/rank/info 的字段仍兼容）：
 *   - songname            「甲乙丙丁 (你我怎么两清)」——标题
 *   - authors[].author_name / h5_author_name —— 歌手
 *   - hash/sqhash/320hash 三种音质的 hash，直接喂 encodeKugouId 让下载侧择优
 *   - album_sizable_cover 形如 http://imge.kugou.com/stdmusic/{size}/xxx.jpg
 *   - duration            单位是**秒**（标准图谱里 duration 是毫秒，此处必须 ×1000）
 *   - album_id            专辑 ID
 *
 * ⚠️ 封面 URL **必须把 http 升级为 https**：榜单接口下发的是 `http://imge.kugou.com/...`，
 *    而渲染进程处于 https 上下文，混合内容会被直接拦掉（图全裂）。
 *    实测 https 下同一路径返回 200 image/jpeg。{size} 占位符替换为 240
 *    （榜单行封面实际渲染 36px，取 240 是为 2x/3x 屏留余量）。
 */
/**
 * @param {KugouRankSong|null|undefined} s
 * @returns {import('../songShape').Song & Record<string, unknown>|null}
 */
function kugouRankItemToSong(s) {
  if (!s || typeof s !== 'object') return null;
  const fileHash = s.hash || '';
  if (!fileHash) return null;

  const title = s.songname || s.filename || '';
  if (!title) return null;

  // 歌手：旧接口的 h5_author_name，新接口的 authors[].author_name，
  // 都没有时再从 filename 的 "歌手 - 歌名" 里切。
  let artist = s.h5_author_name || '';
  if (!artist && Array.isArray(s.authors)) {
    artist = s.authors.map((a) => a && a.author_name).filter(Boolean).join(' / ');
  }
  if (!artist && s.filename && String(s.filename).includes(' - ')) {
    artist = String(s.filename).split(' - ')[0];
  }

  const raw = /** @type {Record<string, unknown>} */ (s);
  const hqHash = typeof raw['320hash'] === 'string' ? raw['320hash'] : '';
  return {
    id: encodeKugouId(fileHash, s.sqhash || '', hqHash),
    title,
    artist,
    album: s.remark || '',
    albumMid: s.album_id ? String(s.album_id) : '',
    cover: kugouNormalizeCover(s.album_sizable_cover || ''),
    duration: (s.duration || 0) * 1000,
    source: 'kugou',
  };
}

/**
 * 封面 URL 规范化：http → https，并把 {size} 占位符换成分辨率。
 * @param {string} url
 * @param {number} [size]
 * @returns {string} 不可用时返回空串（渲染层会走 SVG 占位，不留裂图）
 */
function kugouNormalizeCover(url, size = 240) {
  if (!url || typeof url !== 'string') return '';
  return url.replace('{size}', String(size)).replace(/^http:\/\//i, 'https://');
}

/**
 * 排行榜曲目。
 *
 * @param {string|number} name - 榜单名（见 KUGOU_TOP_MAP）或直接给 rankid
 * @param {number} limit - 期望条数；单页最多 KUGOU_RANK_PAGE_SIZE，超出再翻页
 * @returns {Promise<Array<import('../songShape').Song>>} 标准歌曲对象数组；失败返回 []
 */
async function kugouGetTopList(name, limit = 30) {
  const rankId = typeof name === 'number' ? name : KUGOU_TOP_MAP[/** @type {keyof KugouTopMap} */ (name)];
  if (!rankId) return [];

  try {
    const want = Math.max(1, Number(limit) || 1);
    const pages = Math.ceil(want / KUGOU_RANK_PAGE_SIZE);
    /** @type {Array<import('../songShape').Song>} */
    const out = [];

    // m.kugou.com/rank/info 自 2026-11 起只回防爬壳（__Tpl=outsidetpl.html，
    // 没有 songs），首页四个榜因此全部变成 0 条。mobileservice 的 v3 榜单
    // 不需要签名，字段与旧映射兼容。
    for (let page = 1; page <= pages; page++) {
      const url = `https://mobileservice.kugou.com/api/v3/rank/song?rankid=${encodeURIComponent(rankId)}&page=${encodeURIComponent(page)}&pagesize=${KUGOU_RANK_PAGE_SIZE}`;
      const result = /** @type {{data?: {info?: KugouRankSong[]}, songs?: {list?: KugouRankSong[]}}} */ (await request(url, {
        timeout: 10000,
        headers: { Referer: 'https://m.kugou.com/' },
      }));
      const list = kugouRankSongList(result);
      if (!list.length) break;
      for (const raw of list) {
        const song = kugouRankItemToSong(raw);
        if (song) out.push(song);
        if (out.length >= want) break;
      }
      if (out.length >= want || list.length < KUGOU_RANK_PAGE_SIZE) break;
    }

    return out.slice(0, want);
  } catch (e) {
    logger.warn(`[kugou] getTopList 失败 (rankid=${rankId}):`, e instanceof Error ? e.message : String(e));
    return [];
  }
}

/**
 * 榜单清单（供 UI 展示可选榜单，或验证 rankid 是否仍有效）。
 *
 * 之所以单独提供：酷狗的 rankid 是**服务端下发的**，可能随运营调整而失效。
 * 硬编码映射一旦过期就会静默返回空榜单 —— 这个方法让「榜单还有效吗」
 * 可被主动查询，而不是只能靠用户发现首页空了。
 *
 * @param {KugouRankNode[]} nodes
 * @param {KugouRankNode[]} [out]
 * @returns {KugouRankNode[]} 扁平的节点数组（同步返回，不是 Promise）
 */
function flattenRankNodes(nodes, out = []) {
  for (const node of nodes || []) {
    if (!node || typeof node !== 'object') continue;
    out.push(node);
    if (Array.isArray(node.children) && node.children.length) flattenRankNodes(node.children, out);
  }
  return out;
}

/**
 * @returns {Promise<Array<Record<string, unknown>>>}
 */
async function kugouGetRankList() {
  try {
    // 与榜单曲目同一主机。旧 m.kugou.com/rank/list 现在也是防爬壳。
    const result = /** @type {{data?: {info?: KugouRankNode[]}, rank?: {list?: KugouRankNode[]}}} */ (await request('https://mobileservice.kugou.com/api/v3/rank/list', {
      timeout: 10000,
      headers: { Referer: 'https://m.kugou.com/' },
    }));
    const list = flattenRankNodes(result?.data?.info || result?.rank?.list || []);
    return list.map(r => ({
      id: String(r.rankid || r.id || ''),
      name: r.rankname || '',
      cover: kugouNormalizeCover(r.img_9 || r.banner_9 || ''),
      source: 'kugou',
    })).filter(r => r.id && r.name && r.id !== '0');
  } catch (e) {
    logger.warn('[kugou] getRankList 失败:', e instanceof Error ? e.message : String(e));
    return [];
  }
}

/**
 * 推荐歌单。
 *
 * 酷狗**没有**「个性化推荐歌单」这类接口（不同于 netease 的 personalized /
 * QQ 的 recommend）。可用的是歌单广场。
 * 2026-11-18：m.kugou.com/plist/index 与榜单一样只回防爬壳。
 * 改走 mobileservice 分类歌单（实测 total=600，字段仍是 specialid / specialname / imgurl）：
 *   https://mobileservice.kugou.com/api/v3/category/special
 * 旧响应 `{ plist.list.info }` 仍兼容，避免打桩测试和历史样本失效。
 *
 * 歌单条目字段（实测）：
 *   specialid      数字 ID（下载侧要的）
 *   specialname    歌单名
 *   imgurl         封面，含 {size} 占位符
 *   playcount      播放量（另有 play_count_text 是「1048.3万」这种已格式化串）
 *   songcount      曲目数
 *
 * 若后续发现更合适的接口，只需替换本函数体，manifest 与 UI 都不用动。
 *
 * @param {number} limit
 * @returns {Promise<Array<{id:string, name:string, cover:string, playCount:number, songCount:number, source:string}>>}
 */
async function kugouGetRecommendPlaylists(limit = 30) {
  try {
    const size = Math.max(1, Number(limit) || 30);
    const result = /** @type {{data?: {info?: KugouPlaylistApi[]}, plist?: {list?: {info?: KugouPlaylistApi[]}}}} */ (await request(
      `https://mobileservice.kugou.com/api/v3/category/special?page=1&pagesize=${encodeURIComponent(size)}`,
      { timeout: 10000, headers: { Referer: 'https://m.kugou.com/' } },
    ));
    const info = result?.data?.info || result?.plist?.list?.info || [];
    return info
      .filter(p => p && (p.specialid || p.global_specialid))
      .map(p => ({
        id: String(p.specialid || p.global_specialid),
        name: p.specialname || p.intro || '',
        cover: kugouNormalizeCover(p.imgurl || '', 300),
        playCount: p.playcount || 0,
        songCount: p.songcount || 0,
        source: 'kugou',
      }))
      .filter(p => p.name)
      .slice(0, limit);
  } catch (e) {
    logger.warn('[kugou] getRecommendPlaylists 失败:', e instanceof Error ? e.message : String(e));
    return [];
  }
}

/**
 * 按 hash 拉单曲详情（粘贴链接智能识别用）
 *
 * 链接里只有单 hash（无 SQ/HQ hash），id 用 encodeKugouId(hash,'','') 编码——
 * kugouGetUrl 对缺失的高品质 hash 已有降级处理。
 * @param {string} hash 歌曲 FileHash
 * @returns {Promise<object|null>} 标准歌曲对象，拉不到返回 null
 */
async function kugouGetSongDetail(hash) {
  if (!hash) return null;
  try {
    const url = `https://mobilecdn.kugou.com/api/v3/song/detail?hash=${encodeURIComponent(hash)}&mid=${encodeURIComponent(getMid())}`;
    const detail = /** @type {{data?: {info?: KugouSongDetail[], [key: string]: unknown}}} */ (await request(url, { timeout: 10000 }));
    const info = /** @type {KugouSongDetail} */ (detail?.data?.info?.[0] || detail?.data || {});
    if (!info || (!info.hash && !info.FileName && !info.songname)) return null;
    // 接口同时回传 SQ/HQ hash 时编码进 id，下载侧可上更高音质
    const fileHash = info.hash || hash;
    const sqHash = info.sq_hash || info.SQFileHash || '';
    const hqHash = info.hq_hash || info.HQFileHash || '';
    const title = info.songname || info.FileName || (info.filename ? String(info.filename).split(' - ').pop() : '');
    if (!title) return null;
    return {
      id: encodeKugouId(fileHash, sqHash, hqHash),
      title,
      artist: info.singername || info.SingerName || '',
      album: info.albumname || info.AlbumName || '',
      cover: fileHash
        ? `https://imgessl.kugou.com/stdmusic/${String(fileHash).slice(0, 2)}/${fileHash}.jpg`
        : '',
      duration: (info.duration || info.Duration || 0) * 1000,
      source: 'kugou',
    };
  } catch (e) {
    logger.warn(`[kugou] song detail 失败 (hash=${String(hash).slice(0, 12)}...):`, e instanceof Error ? e.message : String(e));
    return null;
  }
}

module.exports = {
  // ── PlatformManifest（v3 单一事实来源）──────────────────────
  id: 'kugou',
  name: '酷狗音乐',
  nameEn: 'Kugou',
  icon: '🎸',
  badge: { bg: 'rgba(16,185,129,.14)', fg: 'var(--c-ok)', border: 'rgba(16,185,129,.22)' },
  // 酷狗音频域有多个动态前缀，精确枚举不完，故额外做后缀匹配
  hosts: {
    origins: ['https://www.kugou.com'],
    originSuffixes: ['.kugou.com'],
  },
  playReferer: 'https://www.kugou.com/',
  homeSections: [
    { sec: 'kugou.tops', titleKey: 'home.subtab.tops', kind: 'list' },
    { sec: 'kugou.hot', titleKey: 'home.section.netHot', kind: 'list' },
    { sec: 'kugou.short', titleKey: 'home.section.shortVideoHot', kind: 'list' },
    { sec: 'kugou.top500', titleKey: 'home.section.top500', kind: 'list' },
    { sec: 'kugou.playlists', titleKey: 'home.subtab.playlists', kind: 'list', expand: 'playlist' },
  ],
  linkPatterns: [
    // 单曲：mixsong/12345.html（数字即 id）
    { type: 'song', re: /kugou\.com\/mixsong\/(\d{4,15})\.html/, extract: (/** @type {RegExpExecArray} */ m) => m[1] },
    // 单曲：/song/xxx.html?hash=YYYY（hash 即 id）
    { type: 'song', re: /kugou\.com\/song\/[a-z0-9]+\.html\?hash=([A-Fa-f0-9]{20,40})/, extract: (/** @type {RegExpExecArray} */ m) => m[1] },
    // 专辑：/album/xxx.html（slug 型 id，保持原样）
    { type: 'album', re: /kugou\.com\/album\/([a-z0-9_-]{6,40})\.html/, extract: (/** @type {RegExpExecArray} */ m) => m[1] },
  ],
  policies: { order: 40, fallbackSource: true, probeable: true, aggregateLimit: SEARCH_PAGE_SIZE },

  // ── 实现（方法存在 = 能力存在）──────────────────────────────
  search: kugouSearch,
  getUrl: kugouGetUrl,
  getLyrics: kugouGetLyrics,
  // 按标题兜底取词：供 api/index 的歌词 fallback 遍历（原先是被直连的私有函数）
  getLyricsByTitle: kugouGetLyricsByTitle,
  getSongDetail: kugouGetSongDetail,
  searchAlbum: kugouSearchAlbum,
  getAlbumSongs: kugouGetAlbumSongs,
  searchSinger: kugouSearchSinger,
  getSingerSongs: kugouGetSingerSongs,
  getSingerAlbums: kugouGetSingerAlbums,
  // 推荐域（2026-09-18 补齐）：此前酷狗只实现 search 三件套，
  // 首页推荐页因此覆盖不到它。方法存在即能力存在 —— 补上这三个，
  // registry 会自动推导出 topList / recommendPlaylists 能力位，
  // gateway 的 recommendCall 立即可用，无需改动 gateway 或 UI。
  getTopList: kugouGetTopList,
  getRecommendPlaylists: kugouGetRecommendPlaylists,

  // ── 老式具名导出（阶段 3 清理前保留）────────────────────────
  kugouSearch,
  kugouGetUrl,
  kugouGetSongDetail,
  kugouGetLyrics,
  kugouGetLyricsByTitle,
  kugouSearchAlbum,
  kugouSearchSinger,
  kugouGetAlbumSongs,
  kugouGetSingerSongs,
  kugouGetSingerAlbums,
  kugouGetTopList,
  kugouGetRankList,
  kugouGetRecommendPlaylists,
  KUGOU_TOP_MAP,
  // 内部纯函数：仅作单测断言入口，不属于对外契约
  _internal: {
    encodeKugouId,
    decodeKugouId,
    kugouRankItemToSong,
    kugouSongFromApi,
    kugouAlbumFromApi,
    kugouNormalizeCover,
    KUGOU_TOP_MAP,
    KUGOU_RANK_PAGE_SIZE,
  },
};
