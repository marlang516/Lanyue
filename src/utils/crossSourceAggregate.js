/**
 * 跨源聚合去重层（3-B）
 *
 * 解决的问题
 * ----------
 * 8 个平台各自有歌单与收藏，用户想看「我所有收藏」得切 8 次。
 * 本模块把多份来源的曲目聚合成一份，并**标出**跨源同曲的重复项。
 *
 * 关键取舍：只标记，不删除
 * ----------------------
 * 跨源「同一首歌」有两种，混淆会造成严重误伤：
 *   · 同曲不同源   —— 该标记（网易云和 QQ 都有《晴天》）
 *   · 同名不同曲   —— **绝不能**标记（某翻唱版也叫《晴天》）
 * 二者只有时长与完整歌手可比，所以判定刻意收得很紧。
 *
 * 为什么不能直接拿 matchScore 当门槛（实测踩过的坑）
 * --------------------------------------------------
 * matchScore 的分档里有两支都返回 2，语义完全不同：
 *   (a) 歌名+歌手中、**时长不符**  → 伴奏 / 现场 / 变速，不是同一首
 *   (b) 一侧缺歌手、**时长符合**  → 判据不全，也不足以断言
 * 只看「score >= 2」会把上面两种都当成同曲，于是
 * 「晴天(伴奏 140s)」与「晴天(269s)」被并成一条——用户点下载拿到的是伴奏。
 * 因此本模块**不复用裸 matchScore 作门槛**，而是自己判：
 *   跨源同曲 ⇔ 歌名命中 且 歌手归一后相等 且 时长已知且在 5s 容差内
 * 三者缺一不可。这也顺带避免了 score 1（仅歌名命中）被误当成同曲。
 *
 * 「判不了」与「判出不同曲」是两回事
 * ---------------------------------
 * 判据不全时（fivesing / migu 搜索接口不返回时长，duration 恒 0；部分平台条目
 * 缺歌手），本模块**不标记也不静默**：命中这类情况的条目会带上 _undecidable，
 * 由聚合页显式告诉用户"这个源没提供时长，无法判断是否同一首"。
 * 静默不标的代价是用户以为该平台没有这首歌，而事实是该平台的歌一条不少。
 *
 * 与换源机制的关系
 * ----------------
 * 归一化（normalizeName / normalizeArtists）仍复用 matchMusic —— 那是仓库里
 * 唯一被 8 个平台单测钉过的名称归一实现。
 * 但**不**复用 findMatchedCandidates：它会发起网络搜索去别的源找这首歌，
 * 而聚合是对**已有数据**分组，不该在渲染过程中打网络。
 *
 * 纯函数：不碰 fs / IPC / prefs / 网络（与 qualityPolicy 同一纪律）。
 */

/**
 * @typedef {Object} AggSong
 * @property {string|number} [id]
 * @property {string} [source]
 * @property {string} [title]
 * @property {string} [artist]
 * @property {number} [duration]
 * @property {string[]} [_dupOf]
 * @property {number} [_dupCount]
 * @property {boolean} [_crossSource]
 * @property {'duration'|'artist'} [_undecidable]
 * @property {boolean} [_primary]
 * @property {boolean} [_variant]
 * @property {boolean} [_hasLocal]
 */

const { normalizeName, normalizeArtists, normalizedVersionCore } = require('./matchMusic');

/**
 * 时长容差：5 秒（毫秒）
 *
 * 全仓 duration 一律**毫秒**（qq/kugou 平台插件显式 * 1000，
 * netease 的 dt 原生即毫秒，fmtDuration(ms) 也除以 1000 展示）。
 * matchScore 里的 `Math.abs(a - b) <= 5000` 正是这个 5s 容差。
 */
const DURATION_TOLERANCE_MS = 5000;

/**
 * 跨源同曲判定
 *
 * 三个条件全部成立才算同曲（缺一即否）：
 *   1. 歌名归一后互相命中（含版本词剥离，如「七里香」vs「七里香 (Live)」）
 *   2. 两侧歌手都存在，且归一后完全相等（顺序无关，「周杰伦/费玉清」≡「费玉清/周杰伦」）
 *   3. 两侧时长都存在，且差值 ≤ 5s
 *
 * 条件 3 是与裸 matchScore 的关键差异：它让「同名同歌手但时长对不上」
 * （伴奏 / 现场 / 变速）落在判定之外。
 *
 * @param {AggSong|null|undefined} a
 * @param {AggSong|null|undefined} b
 * @returns {boolean}
 */
function isCrossSourceSameSong(a, b) {
  if (!a || !b) return false;
  if (!sameTitle(a.title, b.title)) return false;
  if (!sameArtist(a.artist, b.artist)) return false;
  return durationCompatible(a.duration, b.duration);
}

/**
 * 时长是否可比且在容差内（缺任一侧 ⇒ 不可判，不算同曲）
 * @param {unknown} x
 * @param {unknown} y
 * @returns {boolean}
 */
function durationCompatible(x, y) {
  const a = Number(x);
  const b = Number(y);
  if (!Number.isFinite(a) || !Number.isFinite(b) || a <= 0 || b <= 0) return false;
  return Math.abs(a - b) <= DURATION_TOLERANCE_MS;
}

/**
 * 时长是否已知（fivesing / migu 的搜索接口不返回时长，恒为 0）
 * @param {AggSong|null|undefined} song
 * @returns {boolean}
 */
function hasKnownDuration(song) {
  const d = Number(song && song.duration);
  return Number.isFinite(d) && d > 0;
}

/**
 * 「无法判定是否同一首」的原因
 *
 * 与「判定为不同曲」必须分开：
 *   · 伴奏 / 现场版 —— 判据齐全，**判出来**不是同一首（时长差超容差）；
 *   · 缺时长 / 缺歌手 —— 判据不全，根本**判不了**。
 * 后者静默不标重复，用户看到的是「这平台没有这首歌」，与事实相反。
 * 所以聚合要把它显式回报给界面，而不是当作"没有重复"。
 *
 * @param {AggSong|null|undefined} song
 * @returns {'duration'|'artist'|null} null 表示判据齐全
 */
function undecidableReason(song) {
  if (!song) return null;
  if (!hasKnownDuration(song)) return 'duration';
  if (!normalizeArtists(song.artist)) return 'artist';
  return null;
}

/**
 * 歌手：两侧都存在且归一后相等（多人歌手顺序无关）
 * @param {unknown} x
 * @param {unknown} y
 * @returns {boolean}
 */
function sameArtist(x, y) {
  if (!x || !y) return false;
  const na = normalizeArtists(x);
  const nb = normalizeArtists(y);
  return !!na && na === nb;
}

/** 版本装饰词（Live / DJ / 伴奏 / 纯音乐 …）——歌名差异不算换曲 */
const VERSION_TAILS = [
  'live', 'dj', 'djversion', 'remix', 'cover', '伴奏', '纯音乐', 'instrumental',
  'acoustic', 'karaoke', '现场', '录音室', 'version', '伴奏版', '现场版', '完整版',
  '高音质', '无损', 'official', 'officialvideo', 'explicit',
];

/**
 * 版本词剥完后可能还剩「版 / 版本」这类纯修饰字（normalizeName 已吃掉括号，
 * 「七里香（现场版）」→「七里香现场版」→ 剥掉「现场」还剩「版」）。
 * 这些字必须放在版本词**之后**剥，且只剥尾部，否则会把歌名里的字当装饰剥掉。
 */
const VERSION_MODIFIERS = ['版', '版本', 'mv', 'officialvideo'];

/**
 * 版本标记只剥分隔符或括号之后的那一段（「(Live)」「- 伴奏」「[DJ版]」）。
 * 不能在 normalizeName 之后按后缀硬剥：Alive → a，Discover → dis。
 * 剥完不足 2 个字符则不采纳，退回原串（见 matchMusic.normalizedVersionCore）。
 */
/**
 * @param {unknown} raw
 * @returns {string}
 */
function versionCore(raw) {
  return normalizedVersionCore(raw, VERSION_TAILS, VERSION_MODIFIERS);
}

/**
 * 歌名：归一后相等，或剥掉尾部版本词后相等（(Live) 不算换曲）
 * @param {unknown} x
 * @param {unknown} y
 * @returns {boolean}
 */
function sameTitle(x, y) {
  const a = normalizeName(x);
  const b = normalizeName(y);
  if (!a || !b) return false;
  if (a === b) return true;
  return versionCore(x) === versionCore(y);
}

/**
 * 聚类键：归一**并剥掉版本词**后的歌名 + 歌手
 *
 * 关键：桶键必须与判定口径一致。若这里用未剥版本词的 normalizeName，
 * 「七里香」与「七里香 (Live)」会分进不同桶，两两比较永不发生，
 * 判定函数返回 true 也没用——**粗筛比判定更严会把真同曲筛掉**。
 * 所以这里复用 versionCore，与 isCrossSourceSameSong 走同一套口径。
 */
/**
 * @param {AggSong|null|undefined} song
 * @returns {string}
 */
function clusterKey(song) {
  const t = versionCore(song && song.title);
  if (!t) return '';
  return t + '␟' + normalizeArtists(song && song.artist);
}

/**
 * 单源拉取上限（首）
 *
 * 各平台收藏接口的分页语义差异很大（有的没有 offset，有的游标不透明），
 * 本版不做跨平台分页，统一按这个上限取。超出部分**不会**静默丢弃：
 * 见 markTruncation —— 触达上限时显式回报 truncated，界面据此告知用户。
 */
const SOURCE_FETCH_LIMIT = 2000;

/**
 * 某来源的取数是否触达上限（⇒ 该源展示的是子集）
 *
 * 判据三条同时成立才算截断，缺一条都不能报：
 *   1. 该来源确实走的是**有上限的拉取**（opts.fetched 登记了 limit）；
 *   2. 落进结果的去重条目数 >= limit；
 *   3. limit 是有效正整数。
 *
 * 第 1 条最要紧：本地红心不受这个上限约束，它恰好 2000 首时**没有**任何东西
 * 被截掉。若把判据简化成「结果里有 2000 首 ⇒ 报截断」，红心满 2000 的用户
 * 会被永久告知「此处仅显示前 2000 首」——一条假话，比不说更糟。
 * 这也是把上限挂在本函数参数上（调用方声明事实）而不是猜数字的原因。
 *
 * @param {string} source
 * @param {AggSong[]|null|undefined} songs 去重后结果
 * @param {{fetched?: Record<string, number>}} [opts]
 * @returns {boolean}
 */
function isSourceTruncated(source, songs, opts) {
  const limits = (opts && opts.fetched) || null;
  if (!limits) return false;
  const limit = Number(limits[source]);
  if (!Number.isFinite(limit) || limit <= 0) return false;
  let n = 0;
  for (const s of songs || []) if (s && s.source === source) n += 1;
  return n >= limit;
}

/**
 * 给触达上限的来源打 truncated 标记
 *
 * 与另外两个"数据不完整"信号是同族，必须分开，粒度错一次提示就废了：
 *   failed       —— 源级，这次**没拿到**数据（该源按空列表计入）
 *   truncated    —— 源级，**拿到了但不全**（有数据，是前 N 首）
 *   _undecidable —— 条目级，数据全但判据不齐（无法判断是否跨源同曲）
 *
 * 三者混排会互相掩护：把 truncated 塞进 failed，用户看到的是"该源不可用"，
 * 事实是它返回了 2000 首。
 *
 * @param {AggSong[]|null|undefined} songs
 * @param {{fetched?: Record<string, number>}} [opts]
 * @returns {{truncated: Record<string, number>}} source -> 实际取到的条数
 */
function markTruncation(songs, opts) {
  /** @type {Record<string, number>} */
  const truncated = {};
  const sourceList = /** @type {string[]} */ ((songs || []).map((x) => x && x.source).filter(Boolean));
  for (const s of new Set(sourceList)) {
    if (!isSourceTruncated(s, songs, opts)) continue;
    let n = 0;
    for (const x of songs || []) if (x && x.source === s) n += 1;
    truncated[s] = n;
  }
  return { truncated };
}

/**
 * 跨源标识：同一首歌在同一平台内可能有多个条目（不同专辑的同一首）
 * @param {AggSong|null|undefined} song
 * @returns {string}
 */
function songKey(song) {
  if (!song || song.id == null || song.id === '') return '';
  return String(song.source || '') + '␟' + String(song.id);
}

/**
 * 有效曲目：有 id 与 source 才能下载/去重；垃圾项静默丢弃
 * @param {AggSong|null|undefined} song
 * @returns {boolean}
 */
function isUsableSong(song) {
  return !!(song && song.id != null && song.id !== '' && song.source);
}

/**
 * 聚合 + 跨源去重标记（纯函数，不修改传入的分组结构）
 *
 * @param {Array<{source?: string, songs?: AggSong[]}>|null|undefined} groups 按来源分组的曲目
 * @param {{markDuplicates?: boolean, fetched?: Record<string, number>}} [opts]
 * @returns {{songs: AggSong[], stats: {total: number, sources: number, duplicates: number, groups: number, undecidable: number}}}
 *   命中标记的曲目会多出：
 *     _dupOf: string[]     同曲的其他条目 key（跨源重复时才有）
 *     _dupCount: number    同曲条目总数（含自己）
 *     _crossSource: boolean 该曲在多个平台上都有
 *   判据不全但存在跨源同名候选的曲目会多出：
 *     _undecidable: 'duration'|'artist'  判不了的原因（界面据此说明）
 */
function aggregateAcrossSources(groups, opts = {}) {
  /** @type {AggSong[]} */
  const out = [];
  const seenKeys = new Set(); // 同平台同 id 只收一次（歌单之间天然重叠）

  for (const g of (Array.isArray(groups) ? groups : [])) {
    if (!g || !Array.isArray(g.songs)) continue;
    for (const s of /** @type {AggSong[]} */ (g.songs)) {
      if (!isUsableSong(s)) continue;
      const k = songKey(s);
      if (seenKeys.has(k)) continue;
      seenKeys.add(k);
      out.push(s);
    }
  }

  const stats = {
    total: out.length,
    sources: new Set(out.map((s) => s.source)).size,
    duplicates: 0,
    groups: 0,
    undecidable: 0,
  };
  if (!out.length || opts.markDuplicates === false) {
    return { songs: out, stats, ...markTruncation(out, opts) };
  }

  // 粗分组：归一后歌名+歌手相同的一批（把 O(n²) 的比较压到 O(n·k)）
  /** @type {Map<string, AggSong[]>} */
  const buckets = new Map();
  for (const s of out) {
    const k = clusterKey(s);
    if (!k) continue;
    let arr = buckets.get(k);
    if (!arr) { arr = []; buckets.set(k, arr); }
    arr.push(s);
  }

  for (const bucket of buckets.values()) {
    if (bucket.length < 2) continue;

    // 并查集：把判定为同曲的条目并到一簇
    const parent = bucket.map((_, i) => i);
    /** @param {number} i */
    const find = (i) => { while (parent[i] !== i) { parent[i] = parent[parent[i]]; i = parent[i]; } return i; };
    /**
     * @param {number} a
     * @param {number} b
     */
    const union = (a, b) => { const ra = find(a); const rb = find(b); if (ra !== rb) parent[rb] = ra; };

    for (let i = 0; i < bucket.length; i++) {
      for (let j = i + 1; j < bucket.length; j++) {
        if (isCrossSourceSameSong(bucket[i], bucket[j])) union(i, j);
      }
    }

    /** @type {Map<number, AggSong[]>} */
    const clusters = new Map();
    bucket.forEach((s, i) => {
      const r = find(i);
      let arr = clusters.get(r);
      if (!arr) { arr = []; clusters.set(r, arr); }
      arr.push(s);
    });

    for (const members of clusters.values()) {
      if (members.length < 2) continue;
      // 同源多副本（同歌不同专辑）不算「跨源重复」
      if (new Set(members.map((s) => s.source)).size < 2) continue;

      const keys = members.map((s) => songKey(s));
      for (const m of members) {
        m._dupOf = keys.filter((k) => k !== songKey(m));
        m._dupCount = members.length;
        m._crossSource = true;
      }
      stats.duplicates += members.length;
      stats.groups += 1;
    }
  }

  // ── 判据不全的条目：显式回报，不静默 ────────────────
  // 为什么不复用上面的桶：clusterKey 含歌手，缺歌手的条目键尾是空的，
  // 与任何正常条目都不同桶，从头到尾进不了比较循环 —— 而它恰恰最需要被告知。
  // 所以这里单独按「剥版本词后的歌名」建候选索引，只用它判断
  // 「别的平台上是否存在同名的潜在重复」，不去改判定本身。
  /** @type {Map<string, AggSong[]>} */
  const titleBuckets = new Map();
  for (const s of out) {
    const t = versionCore(s.title);
    if (!t) continue;
    let arr = titleBuckets.get(t);
    if (!arr) { arr = []; titleBuckets.set(t, arr); }
    arr.push(s);
  }
  for (const arr of titleBuckets.values()) {
    if (arr.length < 2) continue;
    if (new Set(arr.map((s) => s.source)).size < 2) continue; // 同源多条不算跨源候选
    for (const s of arr) {
      if (s._crossSource || s._undecidable) continue;
      const reason = undecidableReason(s);
      if (!reason) continue;
      s._undecidable = reason;
      stats.undecidable += 1;
    }
  }

  return { songs: out, stats, ...markTruncation(out, opts) };
}

/**
 * 挑一个「代表条目」：同曲多源时，下载优先选它
 *
 * 排序依据（依次）：
 *   0. preferSources 命中的源优先 —— 「我的歌」（005）传 ['local']：
 *      本地副本永远可播（离线也行），统一曲库场景它是最高优先级；
 *      不传则该级不存在，行为与原版完全一致（向后兼容）
 *   1. 已登录的平台优先 —— 未登录时会员资源取不到流
 *   2. 时长已知且非零的优先 —— 时长是同曲判定的必要条件之一
 *   3. 其余保持原顺序（Array#sort 在 V8 上稳定）
 *
 * @param {unknown} members 同一簇的曲目
 * @param {Set<string>|string[]} [loggedIn] 已登录平台集合
 * @param {Set<string>|string[]|null} [preferSources] 无条件最优先的源（如 'local'）
 * @returns {AggSong|null} 代表条目（members 为空则 null）
 */
function pickRepresentative(members, loggedIn, preferSources) {
  /** @type {AggSong[]} */
  const list = (Array.isArray(members) ? members : []).filter(Boolean);
  if (!list.length) return null;
  if (list.length === 1) return list[0];

  const auth = loggedIn instanceof Set ? loggedIn : new Set(loggedIn || []);
  const prefer = preferSources instanceof Set ? preferSources : new Set(preferSources || []);
  /** @param {AggSong} s */
  const hasDur = (s) => Number.isFinite(Number(s && s.duration)) && Number(s.duration) > 0;

  const ranked = list.map((s, i) => ({
    s, i,
    pref: s.source !== undefined && prefer.has(s.source) ? 1 : 0,
    auth: s.source !== undefined && auth.has(s.source) ? 1 : 0,
    dur: hasDur(s) ? 1 : 0,
  }));
  ranked.sort((a, b) => (b.pref - a.pref) || (b.auth - a.auth) || (b.dur - a.dur) || (a.i - b.i));
  return ranked[0].s;
}

/**
 * 合并结果排序（006 跨源搜索合并）
 *
 * 聚合标记（_crossSource/_dupOf）只说明"这几条是同曲"，不改变顺序——
 * 搜索结果里同曲多源仍按各源返回顺序散落。本函数把每个跨源簇重排成
 * 「代表优先、其余成员紧随」的一块，并打 _primary 标记：
 *   代表 = pickRepresentative（已登录源 > 时长已知 > 原序）
 * 非代表成员**保留在列表里**（降透明度由界面处理），与"只标记不删除"同一纪律：
 * 同名不同曲的误判代价是用户找不到想要的版本，删错一条比多看一条糟。
 *
 * 纯函数：会原地给成员补 _primary 布尔（代表 true / 非代表 false），返回新数组。
 *
 * @param {unknown} songs 已跑过 aggregateAcrossSources 的列表
 * @param {Set<string>|string[]} [loggedIn] 已登录平台集合
 * @param {Set<string>|string[]|null} [preferSources] 无条件最优先的源（如 'local'，005）
 * @returns {AggSong[]} 重排后的新数组（成员对象为原引用）
 */
function orderMergedResults(songs, loggedIn, preferSources) {
  /** @type {AggSong[]} */
  const list = (Array.isArray(songs) ? songs : []).filter(Boolean);

  // 由 _dupOf 邻接重建簇（aggregateAcrossSources 已保证簇内成员互指）
  /** @type {Map<string, AggSong>} */
  const byKey = new Map();
  for (const s of list) {
    const k = songKey(s);
    if (k && !byKey.has(k)) byKey.set(k, s);
  }
  /** @type {Map<string, string>} */
  const clusterFirstKey = new Map(); // 成员 key -> 簇首 key（首见即建，簇内共享）
  for (const s of list) {
    if (!s._crossSource) continue;
    const keys = [songKey(s), ...(Array.isArray(s._dupOf) ? s._dupOf : [])];
    for (const k of keys) if (!clusterFirstKey.has(k)) clusterFirstKey.set(k, keys[0]);
  }

  // 簇成员表（簇首 key -> 按原序的成员对象），避免代表处再扫全表
  /** @type {Map<string, AggSong[]>} */
  const membersByFirst = new Map();
  for (const s of list) {
    const first = clusterFirstKey.get(songKey(s));
    if (first == null) continue;
    let arr = membersByFirst.get(first);
    if (!arr) { arr = []; membersByFirst.set(first, arr); }
    arr.push(s);
  }

  // 每簇选代表并打 _primary（preferSources 级最优先，见 pickRepresentative）
  /** @type {Map<string, AggSong|null>} */
  const repByFirst = new Map(); // 簇首 key -> 代表对象
  for (const [first, members] of membersByFirst) {
    if (members.length < 2) continue;
    const rep = pickRepresentative(members, loggedIn, preferSources);
    for (const m of members) m._primary = m === rep;
    repByFirst.set(first, rep);
  }

  // 按原顺序输出；非簇成员原位，簇在代表首次出现处整块输出（代表最前）
  /** @type {AggSong[]} */
  const out = [];
  const emittedClusters = new Set();
  for (const s of list) {
    const first = clusterFirstKey.get(songKey(s));
    if (first == null) { out.push(s); continue; }         // 非簇成员
    if (emittedClusters.has(first)) continue;             // 已随本簇代表块输出
    emittedClusters.add(first);
    const members = membersByFirst.get(first) || [];
    const rep = repByFirst.get(first);
    if (rep) out.push(rep);                                // 代表置首
    for (const m of members) if (m !== rep) out.push(m);   // 其余保持原相对序
  }
  return out;
}

/**
 * 版别变体标记（006 判据③）
 *
 * 「版别」= 归一歌名（剥版本词）与歌手都相同、但没并进同曲簇的条目——
 * 按同曲判定口径，只剩一种可能：时长对不上（live / 伴奏 / 变速），或两侧
 * 判据齐全却各自成簇。家族里只要存在并簇的"正主"，其余已知时长的成员
 * 就是它的版别变体；家族无正主但多条已知时长互不并簇时，互为版别。
 *
 * 判据不全（缺时长/缺歌手）的条目不标版别：它们已有 _undecidable 通道，
 * 再叠一层「版别」会把「不知道」伪装成「另一种版本」。
 *
 * 纯函数：原地补 _variant 布尔。
 *
 * @param {unknown} songs 已跑过 aggregateAcrossSources 的列表
 */
function markVariants(songs) {
  /** @type {AggSong[]} */
  const list = (Array.isArray(songs) ? songs : []).filter(Boolean);
  /** @type {Map<string, AggSong[]>} */
  const families = new Map(); // clusterKey -> 成员数组
  for (const s of list) {
    const k = clusterKey(s);
    if (!k) continue;
    let arr = families.get(k);
    if (!arr) { arr = []; families.set(k, arr); }
    arr.push(s);
  }
  for (const arr of families.values()) {
    if (arr.length < 2) continue;
    const clustered = arr.filter((s) => s._crossSource);
    const rest = arr.filter((s) => !s._crossSource);
    if (clustered.length) {
      for (const s of rest) if (hasKnownDuration(s)) s._variant = true;
      continue;
    }
    // 无正主：已知时长的成员 ≥2 时互为版别（缺时长的不掺和，理由见上）
    const known = rest.filter(hasKnownDuration);
    if (known.length >= 2) for (const s of known) s._variant = true;
  }
}

module.exports = {
  DURATION_TOLERANCE_MS,
  SOURCE_FETCH_LIMIT,
  isSourceTruncated,
  markTruncation,
  VERSION_TAILS,
  VERSION_MODIFIERS,
  aggregateAcrossSources,
  pickRepresentative,
  orderMergedResults,
  markVariants,
  isCrossSourceSameSong,
  sameTitle,
  sameArtist,
  durationCompatible,
  hasKnownDuration,
  undecidableReason,
  clusterKey,
  songKey,
  isUsableSong,
};
