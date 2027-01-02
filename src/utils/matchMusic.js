/**
 * 跨源同曲匹配（换源机制的核心）
 *
 * 借鉴 lx-music-desktop musicSdk/index.js findMusic 的规范化思路：
 *   - 歌名/歌手规范化：全角→半角、去标点空白后比较，规避（Live）(伴奏) 等后缀干扰
 *   - 多人歌手排序拼接："周杰伦/费玉清" 与 "费玉清/周杰伦" 视为相同
 *   - 时长 ±5s 容差 + 打分门槛，过滤同名翻唱/伴奏版误匹配
 * 工程防护（lx core/music/utils.ts getOtherSource 模式）：
 *   - in-flight Map：同一首歌并发只搜一次
 *   - LRU 结果缓存 + 失败结果 60s 防抖（避免反复失败反复打接口）
 *   - 总超时 15s
 *
 * 候选源：netease / qq / kugou / kuwo。B 站默认不入候选——其"歌名"是视频标题，
 * 同曲匹配会把翻唱合集、DJ 版误当原曲（lx 同样排除了部分噪声源）。
 * 酷我（2026-09 接入）：免 Cookie、有免费 128k 直链，是有效的兜底源。
 */

/**
 * @typedef {Object} MatchSong
 * @property {string|number} [id]
 * @property {string} [title]
 * @property {string} [artist]
 * @property {number} [duration]
 * @property {string} [source]
 * @property {number} [fee]
 * @property {{payplay?: number, paydownload?: number}} [pay]
 */

/**
 * @typedef {Object} MatchDeps
 * @property {(platformId: string, keyword: string|undefined) => Promise<MatchSong[]>|MatchSong[]} searchFn
 * @property {(platformId: string|undefined) => boolean} hasCookie
 */

/**
 * @typedef {Object} MatchCacheEntry
 * @property {MatchSong[]} candidates
 * @property {number} at
 * @property {boolean} negative
 */

const logger = require('./logger');
const { defaultRegistry, loadPlatformPlugins } = require('../api/pluginRegistry');

// ── 换源候选源（由 registry 派生：policies.fallbackSource）──────
// B 站不入候选——其"歌名"是视频标题，同曲匹配会把翻唱合集、DJ 版误当原曲。
// 该策略现在显式声明在 platforms/bilibili.js 的 policies 里（原先只活在注释里）。
//
// ⚠️ 必须惰性求值：单测会直接 require 本模块（不先加载 api/index），
// 若在模块顶层派生，此时 registry 还是空的 ⇒ 候选集静默变成空数组。
// loadPlatformPlugins() 是幂等的，谁先来谁触发扫描，结果一致。
/** @type {string[]|null} */
let _candidateSources = null;
function getCandidateSources() {
  if (!_candidateSources) {
    loadPlatformPlugins();
    _candidateSources = defaultRegistry.getFallbackSources();
  }
  return _candidateSources;
}
const SEARCH_TIMEOUT_MS = 15000;
let searchTimeoutMs = SEARCH_TIMEOUT_MS;
const NEGATIVE_TTL_MS = 60 * 1000; // 失败结果缓存时长
const CACHE_MAX = 200;             // LRU 上限

// ── B 站歌名拆歌手 ────────────────────────────────────
// B 站搜索结果的 artist 是 UP 主名，与音乐源的真实歌手永远对不上；
// 但其 title 普遍是「歌名 - 歌手」「歌手 - 歌名」格式。匹配前先拆出
// 真实歌名/歌手（带「-」分隔且两侧都像人名/歌名时才拆，避免误拆英文歌名）。
// 装饰标题先剥壳：去【装饰段】与分隔符，保留《歌名》- 歌手结构。
/**
 * @param {unknown} title
 * @returns {string}
 */
function _biliCoreTitle(title) {
  return String(title || '')
    .replace(/【[^】]*】/g, ' ')        // 【Hi-Res】【4K修复】 等装饰段（含其内部连字符）
    .replace(/[｜|]/g, ' ')            // 全半角竖线分隔符
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * @param {MatchSong} song
 * @returns {MatchSong}
 */
function splitBiliTitle(song) {
  if (song.source !== 'bilibili') return song;
  const core = _biliCoreTitle(song.title);
  if (!core) return song;
  const patched = { ...song, title: core };
  // 剥掉尾部的引号装饰段（‘故事的小黄花’ 等），再从「最后一个 -」拆歌手：
  // 另一侧不含书名号/装饰符，避免装饰连字符被误切（歌手侧超长如「晴天MV 2160P修复版」仍可拆）
  const QUOTE_CHARS = String.fromCharCode(0x2018, 0x2019, 0x201C, 0x201D, 0x27, 0x22); // ‘’“”'”
  const tailRe = new RegExp('[' + QUOTE_CHARS + '].*$');
  const tailStripped = core.replace(tailRe, '').trim().replace(/[-\u2013\u2014]\s*$/, '').trim();
  const m = tailStripped.match(new RegExp('^(.{1,40})\\s*[-\\u2013\\u2014]\\s*([^' + '《》【】『』·|｜' + QUOTE_CHARS + ']{1,40})$'));
  if (!m) {
    // 无「- 歌手」段：书名号《歌名》直接作为歌名
    const book = core.match(/《([^》]{1,40})》/);
    return book ? { ...patched, title: book[1] } : patched;
  }
  const [, leftRaw, right] = m;
  // 左侧剥掉引号装饰尾巴并保留书名号内歌名
  const leftBook = leftRaw.match(/《([^》]{1,40})》/);
  const left = leftBook ? leftBook[1] : leftRaw.replace(tailRe, '').trim();
  const artistNorm = normalizeName(song.artist);
  const leftHasArtist = artistNorm && normalizeName(leftRaw).includes(artistNorm);
  const rightHasArtist = artistNorm && normalizeName(right).includes(artistNorm);
  if (rightHasArtist && !leftHasArtist) {
    return { ...patched, title: left, artist: right.trim() }; // 歌名 - 歌手
  }
  if (leftHasArtist && !rightHasArtist) {
    return { ...patched, title: right.trim(), artist: left }; // 歌手 - 歌名
  }
  // artist 对不上任一侧：右侧像歌手（纯词、短、无三位以上数字）按「歌名 - 歌手」拆
  if (normalizeName(right) && !/\d{3,}/.test(right)) {
    return { ...patched, title: left, artist: right.trim() };
  }
  return patched;
}

// ── 名称规范化 ────────────────────────────────────────

// 换源匹配时同一首原曲会与几十上百条候选逐一比对，歌名/歌手的归一化（Unicode
// 属性正则）会被重复计算上百次。归一化是纯函数，按原串做有界记忆化。
const NORM_CACHE_MAX = 4000;
/** @type {Map<string, string>} */
const _nameCache = new Map();
/** @type {Map<string, string>} */
const _artistCache = new Map();

/**
 * @param {unknown} s
 * @returns {string}
 */
function normalizeName(s) {
  const key = String(s || '');
  const cached = _nameCache.get(key);
  if (cached !== undefined) return cached;
  const out = key
    .toLowerCase()
    // 全角 ASCII 区 → 半角
    .replace(/[\uFF01-\uFF5E]/g, c => String.fromCharCode(c.charCodeAt(0) - 0xFEE0))
    // 只留字母数字（含 CJK），去掉 (Live)、【伴奏】、空格、标点
    .replace(/[^\p{L}\p{N}]/gu, '');
  if (_nameCache.size >= NORM_CACHE_MAX) _nameCache.clear();
  _nameCache.set(key, out);
  return out;
}

/**
 * @param {unknown} s
 * @returns {string}
 */
function normalizeArtists(s) {
  const key = String(s || '');
  const cached = _artistCache.get(key);
  if (cached !== undefined) return cached;
  const out = key
    .split(/[/\\,&;、，；]\s*/)
    .map(normalizeName)
    .filter(Boolean)
    .sort()
    .join(',');
  if (_artistCache.size >= NORM_CACHE_MAX) _artistCache.clear();
  _artistCache.set(key, out);
  return out;
}

// 版本装饰词：只认分隔符或括号后面的整段标记，不在归一后按后缀硬剥。
// 「Alive」归一成 alive 再剥 live 会剩 a，titleHit('Alive','A') 会误中。
const VERSION_TAILS = [
  'live', 'djversion', 'dj', 'remix', 'cover', '伴奏', '纯音乐', '纯音乐版',
  'instrumental', 'accompaniment', 'mv', 'mv修复版', '4k修复版', '4k', 'hires',
  'flac', '修复版', '完整版', 'mv版', '版',
];
const VERSION_MODIFIERS = ['版本', '版'];
const MIN_VERSION_CORE = 2;

const DEFAULT_VERSION_TAIL_SET = new Set(VERSION_TAILS);
const DEFAULT_VERSION_MODS = VERSION_MODIFIERS
  .slice()
  .sort((a, b) => b.length - a.length);

/**
 * @param {unknown} phrase
 * @param {string[]} [tails]
 * @param {string[]} [modifiers]
 * @returns {boolean}
 */
function phraseIsVersion(phrase, tails, modifiers) {
  const n = normalizeName(phrase);
  if (!n) return false;
  const set = !tails ? new Set()
    : (tails === VERSION_TAILS ? DEFAULT_VERSION_TAIL_SET : new Set(tails));
  if (set.has(n)) return true;
  const mods = (modifiers && modifiers.length)
    ? modifiers.slice().sort((a, b) => b.length - a.length)
    : DEFAULT_VERSION_MODS;
  for (const mod of mods) {
    if (n.endsWith(mod) && n.length > mod.length && set.has(n.slice(0, -mod.length))) return true;
  }
  return false;
}

/**
 * 反复剥掉末尾「(Live)」「- 伴奏」「[DJ版]」这类标记。剥不动就停。
 * @param {unknown} raw
 * @param {string[]} [tails]
 * @param {string[]} [modifiers]
 * @returns {string}
 */
function peelVersionMarks(raw, tails, modifiers) {
  let s = String(raw || '').trim();
  for (let i = 0; i < 4; i++) {
    const bracket = s.match(/^(.*?)[ \t\u3000]*[（([【]([^（）()[\]【】]{1,40})[）)\]】][ \t\u3000]*$/);
    if (bracket && phraseIsVersion(bracket[2], tails, modifiers)) {
      s = bracket[1].trim();
      continue;
    }
    const seps = /[-–—~～|｜/／:：]/g;
    let last = null;
    let m;
    while ((m = seps.exec(s))) last = m;
    if (!last) {
      // 空白也是分隔符：「晴天 高音质」。没有空白分隔时不剥，避免 Alive→a。
      const spaced = s.match(/^(.*\S)[ \t\u3000]+(\S{1,40})$/);
      if (spaced && phraseIsVersion(spaced[2], tails, modifiers)) {
        s = spaced[1].trim();
        continue;
      }
      break;
    }
    const phrase = s.slice(last.index + last[0].length).trim();
    if (!phrase || phrase.length > 40 || !phraseIsVersion(phrase, tails, modifiers)) break;
    s = s.slice(0, last.index).trim();
  }
  return s;
}

/**
 * 比较用的歌名核。剥离只发生在分隔符/括号之后；剥完过短（不足 2 个字符）
 * 不采纳，退回未剥离的归一串，避免「A (Live)」被收成单字母后误配。
 */
/** @type {Map<string, string>} */
const _coreCache = new Map();

/**
 * @param {unknown} raw
 * @param {string[]} [tails]
 * @param {string[]} [modifiers]
 * @returns {string}
 */
function normalizedVersionCore(raw, tails, modifiers) {
  const original = String(raw || '').trim();
  const isDefault = !tails && !modifiers;
  if (isDefault) {
    const cached = _coreCache.get(original);
    if (cached !== undefined) return cached;
  }
  const list = tails || VERSION_TAILS;
  const mods = modifiers || VERSION_MODIFIERS;
  const peeled = peelVersionMarks(original, list, mods);
  const normRaw = normalizeName(original);
  const normPeeled = normalizeName(peeled);
  const out = (peeled !== original && normPeeled.length < MIN_VERSION_CORE) ? normRaw : (normPeeled || normRaw);
  if (isDefault) {
    if (_coreCache.size >= NORM_CACHE_MAX) _coreCache.clear();
    _coreCache.set(original, out);
  }
  return out;
}

/**
 * 歌名比较：全等，或剥掉括号/分隔符后的版本标记再全等（「晴天 (Live)」≡「晴天」）。
 * 剥完必须全等——不做子串包含，也不剥粘在词里的 live（Alive ≠ A）。
 */
/**
 * @param {unknown} songTitle
 * @param {unknown} candTitle
 * @returns {boolean}
 */
function titleHit(songTitle, candTitle) {
  const a = normalizedVersionCore(songTitle);
  const b = normalizedVersionCore(candTitle);
  return !!a && !!b && a === b;
}

/**
 * @param {MatchSong|null|undefined} song
 * @param {MatchSong|null|undefined} cand
 * @returns {'unknown'|'ok'|'mismatch'}
 */
function durationRelation(song, cand) {
  const a = Number(song && song.duration);
  const b = Number(cand && cand.duration);
  if (!Number.isFinite(a) || !Number.isFinite(b) || a <= 0 || b <= 0) return 'unknown';
  return Math.abs(a - b) <= 5000 ? 'ok' : 'mismatch';
}

/**
 * 匹配打分：
 *   3 = 歌名+歌手+时长(±5s) 全中（最强）
 *   2 = 歌名+歌手且缺时长；或歌名+时长且歌手信息缺失
 *   1 = 仅歌名；或歌手不同；或两侧时长都有但不容（不采纳）
 *   0 = 不匹配
 * 门槛：>=2 采纳。两侧时长都已知时必须相容，与 isCrossSourceSameSong 对齐；
 * 缺时长仍按原来的歌名+歌手给 2 分（咪咕等源没有时长）。
 */
/**
 * @param {MatchSong} song
 * @param {MatchSong} cand
 * @returns {number}
 */
function matchScore(song, cand) {
  const t = titleHit(song.title, cand.title);
  if (!t) return 0;
  const bothArtists = song.artist && cand.artist;
  const a = bothArtists
    && normalizeArtists(song.artist) === normalizeArtists(cand.artist);
  const d = durationRelation(song, cand);
  if (a && d === 'ok') return 3;
  if (a && d === 'mismatch') return 1;
  if (a) return 2;
  // 歌手明确不同：同名同长也大概率是翻唱，只给 1 分
  if (bothArtists && !a) return 1;
  // 一侧无歌手信息：用时长兜底
  if (d === 'ok') return 2;
  return 1;
}

// ── 候选过滤 ──────────────────────────────────────────

// 无 Cookie 时跳过 VIP/付费候选：netease fee 1=VIP 4=专辑收费；qq pay.payplay/paydownload=1 付费
/**
 * @param {MatchSong} cand
 * @returns {boolean}
 */
function isPaidCandidate(cand) {
  if (cand.source === 'netease' && (cand.fee === 1 || cand.fee === 4)) return true;
  if (cand.source === 'qq' && cand.pay && (cand.pay.payplay === 1 || cand.pay.paydownload === 1)) return true;
  return false;
}

/**
 * @param {MatchSong[]} songs
 * @param {MatchSong} origSong
 * @param {(source: string|undefined) => boolean} hasCookie
 * @returns {MatchSong[]}
 */
function filterCandidates(songs, origSong, hasCookie) {
  /** @type {MatchSong[]} */
  const out = [];
  for (const cand of songs) {
    if (!cand || cand.id == null || cand.id === '' || !cand.source) continue;
    if (cand.source === origSong.source) continue; // 跳过原源
    if (getCandidateSources().includes(cand.source) === false) continue; // 只认音乐源
    if (matchScore(origSong, cand) < 2) continue;
    // 无 Cookie 时付费候选降权而非丢弃：QQ 无登录时大量正版曲全 paid，
    // 直接过滤会导致换源 0 候选（原歌付费 → 其他源同曲也付费 → 全被滤掉）。
    // 付费候选排免费候选之后，取流仍会试——失败由 getDownloadUrlSmart
    // 的逐候选重试兜底。
    out.push(cand);
  }
  // 分数降序，同分时长更近者优先；无 Cookie 时付费候选同分降 0.5 压后
  /** @param {MatchSong} c */
  const scoreOf = (c) => {
    let s = matchScore(origSong, c);
    if (!hasCookie(c.source) && isPaidCandidate(c)) s -= 0.5;
    return s;
  };
  /** @param {MatchSong} c */
  const durGap = c => (origSong.duration && c.duration)
    ? Math.abs(origSong.duration - c.duration) : Infinity;
  out.sort((x, y) => (scoreOf(y) - scoreOf(x)) || (durGap(x) - durGap(y)));
  return out.slice(0, 5); // 每源最多试前 5 个
}

// ── 搜索与缓存 ────────────────────────────────────────

/** @type {Map<string, Promise<MatchSong[]>>} */
const _inflight = new Map();  // key → Promise（并发去重）
/** @type {Map<string, MatchCacheEntry>} */
const _cache = new Map();     // key → { candidates, at, negative }
// Map 迭代序 = 插入序，删最旧即 LRU
/**
 * @param {string} key
 * @param {MatchCacheEntry} val
 */
function cachePut(key, val) {
  _cache.delete(key);
  _cache.set(key, val);
  if (_cache.size > CACHE_MAX) {
    const oldest = _cache.keys().next().value;
    if (oldest !== undefined) _cache.delete(oldest);
  }
}

/**
 * 跨源找同曲候选（不含取 URL）
 * @param {MatchDeps} deps 注入避免循环依赖：{ searchFn(platformId, keyword), hasCookie(platformId) }
 *   searchFn 返回歌曲数组（plugin.search 形状）
 * @param {MatchSong} song { id, source, title, artist, duration }
 * @returns {Promise<MatchSong[]>} 过滤排序后的候选（可能为空）
 */
async function findMatchedCandidates(deps, song) {
  if (!song || !song.title || !song.source) return [];

  // B 站：artist 是 UP 主，先从「歌名 - 歌手」title 拆出真实歌名/歌手
  const orig = splitBiliTitle(song);

  const key = `${song.source}:${song.id || ''}|${normalizeName(orig.title)}|${normalizeArtists(orig.artist)}`;

  // in-flight 去重
  const inflight = _inflight.get(key);
  if (inflight) return inflight;

  const cached = _cache.get(key);
  if (cached) {
    const fresh = (Date.now() - cached.at) < (cached.negative ? NEGATIVE_TTL_MS : 10 * 60 * 1000);
    if (fresh) return cached.candidates;
    _cache.delete(key);
  }

  const p = (async () => {
    const keyword = orig.artist ? `${orig.title} ${orig.artist}` : orig.title;
    /**
     * @param {Promise<MatchSong[]>|MatchSong[]} pr
     * @returns {Promise<{timedOut: boolean, value: MatchSong[]}>}
     */
    const withTimeout = (pr) => {
      /** @type {ReturnType<typeof setTimeout>|null} */
      let timer = null;
      /** @type {Promise<{timedOut: boolean, value: MatchSong[]}>} */
      const timeout = new Promise((resolve) => {
        timer = setTimeout(() => resolve({ timedOut: true, value: [] }), searchTimeoutMs);
      });
      const work = Promise.resolve(pr).then(
        (value) => ({ timedOut: false, value: Array.isArray(value) ? value : [] }),
        () => ({ timedOut: false, value: [] }),
      );
      return Promise.race([work, timeout]).finally(() => {
        if (timer) clearTimeout(timer);
      });
    };

    const sources = getCandidateSources().filter(s => s !== song.source);
    let anyTimeout = false;
    const settled = await Promise.all(
      sources.map(src => withTimeout(
        Promise.resolve(deps.searchFn(src, keyword)).catch(e => {
          logger.warn(`[matchMusic] ${src} 搜索失败:`, e && e.message);
          return [];
        })
      ))
    );
    /** @type {MatchSong[]} */
    const flat = [];
    for (const item of settled) {
      if (item && item.timedOut) anyTimeout = true;
      else if (item && Array.isArray(item.value)) flat.push(...item.value);
    }
    const candidates = filterCandidates(flat, orig, deps.hasCookie);
    // 有源超时说明这份结果是残的，写进 10 分钟缓存会把后来恢复的源挡住。
    if (!anyTimeout) {
      cachePut(key, { candidates, at: Date.now(), negative: candidates.length === 0 });
    }
    return candidates;
  })().finally(() => { _inflight.delete(key); });

  _inflight.set(key, p);
  return p;
}

// 测试辅助
function _resetForTest() {
  _inflight.clear();
  _cache.clear();
  searchTimeoutMs = SEARCH_TIMEOUT_MS;
}

/**
 * @param {unknown} ms
 */
function _setSearchTimeoutForTest(ms) {
  searchTimeoutMs = Number(ms) > 0 ? Number(ms) : SEARCH_TIMEOUT_MS;
}

module.exports = {
  normalizeName,
  normalizeArtists,
  matchScore,
  isPaidCandidate,
  findMatchedCandidates,
  // getter：解构时求值并触发平台加载；保持数组形态以兼容既有 .includes/.length 断言
  get CANDIDATE_SOURCES() { return getCandidateSources(); },
  splitBiliTitle,
  normalizedVersionCore,
  _resetForTest,
  _setSearchTimeoutForTest,
};
