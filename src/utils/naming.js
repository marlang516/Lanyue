/**
 * 下载文件命名模板
 *
 * 变量分两类：
 *   基础五项  {title} {artist} {album} {source} {id}
 *     —— 历史行为，缺值回退「未知」
 *   扩展变量  {quality} {bitrate} {year} {trackNo}(别名 {track}) {playlist} {date}
 *     —— 缺值时占位符连同相邻的空括号 / 一侧分隔符一起消掉，避免出现
 *        「周杰伦 - 晴天 []」或「周杰伦 -  - 晴天」这类噪音文件名
 *
 * 模板只产出扁平文件名：模板字面量里的 / 和 \ 会被换成下划线，
 * 防止模板逃逸到下载目录之外。需要按目录组织走「下载路径模板」功能
 * —— 那是下面的 renderPathSegments，两套模板共用本文件的同一张变量表。
 *
 * 示例：
 *   {artist} - {title}                → 周杰伦 - 晴天.mp3
 *   {artist} - {title} [{bitrate}]    → 周杰伦 - 晴天 [320k].mp3
 *   {trackNo}.{title}                 → 03.晴天.mp3（非歌单入队时为 晴天.mp3）
 *
 * 默认模板：{artist} - {title}
 */

/**
 * @typedef {Object} NamingSong
 * @property {unknown} [title]
 * @property {unknown} [artist]
 * @property {unknown} [album]
 * @property {unknown} [source]
 * @property {unknown} [id]
 * @property {string} [quality]
 * @property {number|string} [bitrate]
 * @property {number|string} [trackNo]
 * @property {number|string} [trackTotal]
 * @property {string} [playlistName]
 * @property {number|string} [year]
 * @property {number|string} [pubdate]
 */

/**
 * @typedef {{parts: Array<string|{key: string}>, needed: string[], literalHasSep: boolean}} FilePlan
 * @typedef {{pieces: Array<{raw: string, parts: Array<string|{key: string}>, alwaysDrop: boolean}>, needed: string[]}} PathPlan
 */

const DEFAULT_TEMPLATE = '{artist} - {title}';

// 平台 quality 档位 → 用户可读的码率/格式名（与搜索页音质下拉文案保持一致）
const QUALITY_LABELS = { standard: '128k', hq: '320k', lossless: 'FLAC' };

// 文件名非法字符（Windows 保留字符）
const ILLEGAL_RE = /[<>:"\u002f\u005c|?*]/g;
// 值里可能带的控制字符（部分平台歌名带换行），Windows 文件名不允许
const CONTROL_RE = /[^\u0020-\u007E\u0080-\uFFFF]/g;

// Windows 设备名。主干命中即加下划线：CON、con.mp3、nul.txt 都不能当文件名或目录段。
const WIN_RESERVED_RE = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\.|$)/i;

/**
 * @param {unknown} name
 * @returns {string}
 */
function avoidReservedName(name) {
  const s = String(name || '');
  // 保留名只以 c/p/a/n/l 开头，先按首字母短路，避免每次渲染都跑正则
  const first = s.length ? (s.charCodeAt(0) | 32) : 0;
  if (first !== 99 && first !== 112 && first !== 97 && first !== 110 && first !== 108) return s;
  const m = WIN_RESERVED_RE.exec(s);
  if (!m) return s;
  return m[1] + '_' + s.slice(m[1].length);
}
const HOLE = String.fromCharCode(2) + 'HOLE' + String.fromCharCode(2);
// 模板字面量里的路径分隔符（/ 或 \）先换成这个哨兵，再决定怎么收
const SEP = String.fromCharCode(3) + 'SEP' + String.fromCharCode(3);

// 占位符解析：变量名前后允许空格；别名在 ALIASES 收敛到规范名
const PLACEHOLDER_RE = /{\s*([a-zA-Z][a-zA-Z0-9]*)\s*}/g;
/** @type {Record<string, string>} */
const ALIASES = { track: 'trackNo' };

// 供设置页生成「可用变量」提示，避免 UI 文案与实现各写一份
const TEMPLATE_VARS = [
  { key: 'title', desc: '歌曲标题' },
  { key: 'artist', desc: '艺术家' },
  { key: 'album', desc: '专辑名' },
  { key: 'source', desc: '平台来源' },
  { key: 'id', desc: '歌曲 ID' },
  { key: 'quality', desc: '音质档位 standard/hq/lossless' },
  { key: 'bitrate', desc: '码率 128k/320k/FLAC' },
  { key: 'trackNo', desc: '歌单序号（别名 {track}）' },
  { key: 'playlist', desc: '歌单名' },
  { key: 'year', desc: '发行年份' },
  { key: 'date', desc: '下载日期 YYYYMMDD' },
];

const KNOWN_FIELDS = new Set(TEMPLATE_VARS.map((v) => v.key));

// 模板编译缓存：同一模板（默认模板几乎永远是同一个串）只解析一次。
// 编译产物把模板切成「字面量 / 字段引用」两种片段，并记录需要计算哪些字段，
// 渲染时不再为没用到的变量（bitrate/year/date…）做清洗与日期构造。
const TEMPLATE_CACHE_MAX = 64;
/** @type {Map<string, FilePlan>} */
const FILE_TEMPLATE_CACHE = new Map();
/** @type {Map<string, PathPlan>} */
const PATH_TEMPLATE_CACHE = new Map();
const TEMPLATE_SEP_RE = /[\u002f\u005c]+/g;
const SPACES_RE = /[\t ]{2,}/g;
const EMPTY_BRACKET_RE = /(\[\s*\]|\(\s*\)|（\s*）|【\s*】)/g;

// 哨兵正则只编译一次（旧实现每次渲染 new RegExp 两次）
const HOLE_DASH_RE = new RegExp(
  '([\\t ]*[\\u002D\\u2013\\u2014\\u00B7]+[\\t ]*)' + HOLE +
  '([\\t ]*[\\u002D\\u2013\\u2014\\u00B7]+[\\t ]*)',
  'g',
);
const HOLE_SEP_RE = new RegExp('(' + HOLE + '(SEP)+|(SEP)+HOLE)', 'g');

/**
 * @template T
 * @param {Map<string, T>} cache
 * @param {string} key
 * @param {T} value
 */
function cachePut(cache, key, value) {
  if (cache.size >= TEMPLATE_CACHE_MAX) cache.clear();
  cache.set(key, value);
}

/**
 * 编译文件名模板：把占位符替换成字段引用，字面量原样保留
 * @param {string|null|undefined} rawTemplate
 * @returns {FilePlan}
 */
function compileFileTemplate(rawTemplate) {
  const template = rawTemplate || DEFAULT_TEMPLATE;
  const cached = FILE_TEMPLATE_CACHE.get(template);
  if (cached) return cached;

  /** @type {Array<string|{key: string}>} */
  const parts = [];
  const needed = new Set();
  let literalHasSep = false;
  let cursor = 0;
  let m;
  PLACEHOLDER_RE.lastIndex = 0;
  while ((m = PLACEHOLDER_RE.exec(template)) !== null) {
    if (m.index > cursor) {
      const lit = template.slice(cursor, m.index);
      if (lit.indexOf('/') !== -1 || lit.indexOf('\\') !== -1) literalHasSep = true;
      parts.push(lit);
    }
    const name = m[1];
    const key = ALIASES[name] || name;
    if (KNOWN_FIELDS.has(key)) {
      parts.push({ key });
      needed.add(key);
    } else {
      // 未知变量原样保留，方便用户看出拼错
      parts.push('{' + name + '}');
    }
    cursor = PLACEHOLDER_RE.lastIndex;
  }
  if (cursor < template.length) {
    const lit = template.slice(cursor);
    if (lit.indexOf('/') !== -1 || lit.indexOf('\\') !== -1) literalHasSep = true;
    parts.push(lit);
  }

  const plan = { parts, needed: Array.from(needed), literalHasSep };
  cachePut(FILE_TEMPLATE_CACHE, template, plan);
  return plan;
}

/**
 * 只计算模板真正引用到的字段
 * @param {string} key
 * @param {NamingSong} s
 * @param {Date} now
 * @param {string} baseMissing
 * @returns {string}
 */
function computeField(key, s, now, baseMissing) {
  switch (key) {
    case 'title': return fieldValue(s.title, baseMissing);
    case 'artist': return fieldValue(s.artist, baseMissing);
    case 'album': return fieldValue(s.album, baseMissing);
    case 'source': return fieldValue(s.source, baseMissing);
    case 'id': return fieldValue(s.id, baseMissing);
    case 'quality': return optional(s.quality);
    case 'bitrate': return bitrateField(s);
    case 'trackNo': return trackNoField(s);
    case 'playlist': return optional(s.playlistName);
    case 'year': return yearField(s);
    case 'date': return dateField(now);
    default: return baseMissing;
  }
}

/**
 * @param {string} s
 * @returns {boolean}
 */
function needsClean(s) {
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    if (c < 0x20 || c === 0x7f) return true;
    if (c === 60 || c === 62 || c === 58 || c === 34 || c === 47
      || c === 92 || c === 124 || c === 63 || c === 42) return true;
  }
  return false;
}

/**
 * 单个变量值：清洗 + 缺值回退
 * @param {unknown} v
 * @param {string} missingAs 缺值时填的东西（文件名用「未知」，目录段用空洞哨兵）
 * @returns {string}
 */
function fieldValue(v, missingAs) {
  if (v == null || v === '') return missingAs;
  const raw = typeof v === 'string' ? v : String(v);
  // 常见歌名/歌手不含控制字符与非法字符：直接 trim，跳过两次全串替换
  if (!needsClean(raw)) {
    return raw.trim() || missingAs;
  }
  const s = raw.replace(CONTROL_RE, ' ').replace(ILLEGAL_RE, '_').trim();
  return s || missingAs;
}

/**
 * 扩展变量：缺值回退空洞哨兵
 * @param {unknown} v
 * @returns {string}
 */
function optional(v) {
  return fieldValue(v, HOLE);
}

/**
 * 码率：优先 quality 档位名，其次平台直接给的 bitrate（bps 按十进制折算，与音乐软件标注一致）
 * @param {NamingSong} song
 * @returns {string}
 */
function bitrateField(song) {
  const label = /** @type {Record<string, string>} */ (QUALITY_LABELS)[song.quality || ''];
  if (label) return label;
  if (label) return label;
  const raw = song.bitrate;
  if (raw == null || raw === '') return HOLE;
  const n = Number(raw);
  if (!Number.isFinite(n) || n <= 0) return HOLE;
  const kbps = n > 1024 ? Math.round(n / 1000) : Math.round(n);
  return kbps + 'k';
}

/**
 * 年份：接受年份数字或日期字符串，范围外一律当无值
 * @param {NamingSong} song
 * @returns {string}
 */
function yearField(song) {
  for (const raw of [song.year, song.pubdate]) {
    if (raw == null || raw === '') continue;
    const y = parseInt(String(raw), 10);
    if (Number.isFinite(y) && y >= 1900 && y <= 2100) return String(y);
  }
  return HOLE;
}

/**
 * 歌单序号：按歌单总数补零，保证按文件名排序也能排对
 * @param {NamingSong} song
 * @returns {string}
 */
function trackNoField(song) {
  const n = song.trackNo == null || song.trackNo === '' ? NaN : parseInt(String(song.trackNo), 10);
  if (!Number.isFinite(n) || n < 1) return HOLE;
  const total = song.trackTotal == null || song.trackTotal === '' ? NaN : parseInt(String(song.trackTotal), 10);
  const width = (Number.isFinite(total) && total >= 1)
    ? Math.max(2, String(total).length)
    : 2;
  return String(n).padStart(width, '0');
}

/**
 * 下载日期 YYYYMMDD
 * @param {Date} now
 * @returns {string}
 */
function dateField(now) {
  /** @param {number} n */
  const pad2 = (n) => String(n).padStart(2, '0');
  return '' + now.getFullYear() + pad2(now.getMonth() + 1) + pad2(now.getDate());
}

/** @type {Map<string, string>} */
const _extCache = new Map();
/**
 * @param {unknown} ext
 * @returns {string}
 */
function cleanExt(ext) {
  const key = String(ext || 'mp3');
  const cached = _extCache.get(key);
  if (cached !== undefined) return cached;
  const out = key.replace(/[^a-zA-Z0-9]/g, '').substring(0, 10) || 'mp3';
  if (_extCache.size >= 32) _extCache.clear();
  _extCache.set(key, out);
  return out;
}

/**
 * 根据模板生成文件名
 * @param {string|null|undefined} template - 模板字符串
 * @param {NamingSong|null|undefined} song - 歌曲信息（title/artist/album/source/id + quality/
 *                        bitrate/trackNo/trackTotal/playlistName/year/pubdate）
 * @param {unknown} ext - 文件扩展名（不含点）
 * @param {{now?: Date|null}} [opts] - { now: Date } 固定渲染时间，供测试用
 * @returns {string} 完整文件名（含扩展名，不含目录）
 */
function renderFileName(template, song, ext, opts) {
  const s = song || {};
  const plan = compileFileTemplate(template);

  const fields = Object.create(null);
  let now = (opts && opts.now instanceof Date) ? opts.now : null;
  for (const key of plan.needed) {
    if (key === 'date' && now === null) now = new Date();
    fields[key] = computeField(key, s, /** @type {Date} */ (now), '未知');
  }

  let result = '';
  for (let i = 0; i < plan.parts.length; i++) {
    const p = plan.parts[i];
    result += typeof p === 'string' ? p : fields[p.key];
  }

  // ① 模板字面量里的路径分隔符先换成哨兵（值已在上面被清洗，此时剩下的都是模板写的）
  if (plan.literalHasSep) result = result.replace(TEMPLATE_SEP_RE, SEP);
  if (result.indexOf(HOLE) !== -1) {
    // ② 洞两侧都有破折号时保留一个，否则连同破折号整段吃掉
    result = result.replace(
      HOLE_DASH_RE,
      (m, left, right) => (left.trim() && right.trim()) ? ' - ' : ''
    );
    // ③ 洞与路径分隔符相邻：两侧都丢（否则留下「- _」或结尾的 _）
    result = result.replace(HOLE_SEP_RE, '');
    // ④ 抹掉剩下的洞
    result = result.split(HOLE).join('');
  }
  // 把分隔符哨兵变成下划线、合并多余空白、清掉变空的括号壳
  if (result.indexOf(SEP) !== -1) result = result.split(SEP).join('_');
  result = result.replace(SPACES_RE, ' ').replace(EMPTY_BRACKET_RE, '');

  // 清理可能残留的路径痕迹（.. 是穿越，首尾残留的分隔符没有意义）
  const base = avoidReservedName(result
    .replace(/[\u002e]{2,}/g, '_')
    .replace(/^[_\u002e\u002f\u005c\u002D\u2013\u2014\u00B7\s]+/, '')
    .replace(/[\s.\u002e\u002f\u005c_\u002D\u2013\u2014\u00B7]+$/, '')
    .trim() || '未知');

  // 确保有扩展名：cleanExt 清洗为空（如 '<'）时回落 mp3，不能产出以点结尾的文件名
  return (base || '未知') + '.' + cleanExt(ext);
}

/**
 * 另一首不同的歌已经占用这个文件名时，在扩展名前插入稳定后缀。
 *
 * 默认模板是 `{artist} - {title}`。两首在途任务算出同一个名字就会共用
 * `savePath + '.tmp'`，后完成的 rename 覆盖另一首。后缀用 source-id：
 * 两边各自计算、结果不同，也不随谁先 stat 到文件而变。
 * 强制重下自己的那份文件（fileExists 且 replacingOwnFile）保持原名。
 *
 * @param {string} fileName 已经清洗过的文件名（含扩展名）
 * @param {{source?: string, id?: string|number}} song
 * @param {{sameName?: boolean, fileExists?: boolean, replacingOwnFile?: boolean}} [claim]
 * @returns {string}
 */
function allocateDownloadFileName(fileName, song, claim = {}) {
  const c = claim || {};
  const blockedFile = !!c.fileExists && !c.replacingOwnFile;
  if (!c.sameName && !blockedFile) return fileName;
  const tag = String(`${song && song.source ? song.source : 'src'}-${song && song.id != null ? song.id : 'x'}`)
    .replace(/[\\/:*?"<>|]/g, '_')
    .slice(0, 60);
  const name = String(fileName || '未知.mp3');
  const dot = name.lastIndexOf('.');
  if (dot <= 0) return `${name} (${tag})`;
  return `${name.slice(0, dot)} (${tag})${name.slice(dot)}`;
}

// 目录段边界：两种分隔符都算（模板可能是 Windows 写法也可能是 POSIX 写法）
const DIR_SEP_RE = /[\u002f\u005c]+/;
// Windows 目录名不许以点或空格收尾；「以点结尾」顺带把 '.' 与 '..' 变成空段
const TRAILING_JUNK_RE = /[. ]+$/;
const DIR_SEG_MAX = 100;

/**
 * 按目录模板渲染出「相对下载根目录」的层级
 *
 * 与文件名模板同一张变量表（computeField），但对「没有值」的处置正好相反：
 * 文件名缺值补「未知」（总得有个名字），目录缺值整段丢掉 —— 一首没有专辑的
 * 歌不该凭空多出一层 未知/，拼错的变量名（{fo}）更不配生成一个叫 {fo} 的目录。
 *
 * 只负责“段”的干净，不负责“落在哪”：根目录与越界回落归 utils/downloadPath。
 *
 * @param {string} pattern 相对片段模板，如 '{artist}/{album}'
 * @param {object} song 歌曲信息（字段同 renderFileName）
 * @param {object} [opts] { now: Date } 固定渲染时间，供测试用
 * @returns {string[]} 可直接 path.join 的目录段（可能为空数组）
 */
function renderPathSegments(pattern, song, opts) {
  return renderPathDetailed(pattern, song, opts).segments;
}

/**
 * 编译目录模板：按分隔符切段，每段拆成字面量与字段引用；未知变量整段作废
 * @param {string} raw
 * @returns {PathPlan}
 */
function compilePathTemplate(raw) {
  const cached = PATH_TEMPLATE_CACHE.get(raw);
  if (cached) return cached;
  const pieces = [];
  const needed = new Set();
  for (const piece of raw.split(DIR_SEP_RE)) {
    const parts = [];
    let alwaysDrop = false;
    let cursor = 0;
    let m;
    PLACEHOLDER_RE.lastIndex = 0;
    while ((m = PLACEHOLDER_RE.exec(piece)) !== null) {
      if (m.index > cursor) parts.push(piece.slice(cursor, m.index));
      const name = m[1];
      const key = ALIASES[name] || name;
      if (KNOWN_FIELDS.has(key)) {
        parts.push({ key });
        needed.add(key);
      } else {
        // 未知变量：整段作废（与缺值同样处理）
        alwaysDrop = true;
      }
      cursor = PLACEHOLDER_RE.lastIndex;
    }
    if (cursor < piece.length) parts.push(piece.slice(cursor));
    pieces.push({ raw: piece, parts, alwaysDrop });
  }
  const plan = { pieces, needed: Array.from(needed) };
  cachePut(PATH_TEMPLATE_CACHE, raw, plan);
  return plan;
}

/**
 * renderPathSegments 的带真相版本：除了留下的段，还回哪些原文段被丢弃
 *
 * 「为什么我写的这段没建目录」是设置页要回答的问题，而答案只有这段代码知道。
 * 丢段规则若在这里之外再算一遍（比如渲染层自己 split 数个数），两份口径迟早分叉。
 *
 * @param {unknown} pattern
 * @param {NamingSong|null|undefined} song
 * @param {{now?: Date|null}} [opts]
 * @returns {{ segments: string[], dropped: string[] }} dropped 是丢弃前的原始段文本
 */
function renderPathDetailed(pattern, song, opts) {
  const raw = (pattern == null ? '' : String(pattern)).trim();
  /** @type {{ segments: string[], dropped: string[] }} */
  const result = { segments: [], dropped: [] };
  if (!raw) return result;
  const s = song || {};
  const plan = compilePathTemplate(raw);
  const fields = Object.create(null);
  let now = (opts && opts.now instanceof Date) ? opts.now : null;
  for (const key of plan.needed) {
    if (key === 'date' && now === null) now = new Date();
    fields[key] = computeField(key, s, /** @type {Date} */ (now), HOLE);
  }

  for (const piece of plan.pieces) {
    if (piece.alwaysDrop) {
      result.dropped.push(piece.raw);
      continue;
    }
    let rendered = '';
    let drop = false;
    for (let i = 0; i < piece.parts.length; i++) {
      const p = piece.parts[i];
      if (typeof p === 'string') {
        rendered += p;
      } else {
        const v = fields[p.key];
        if (v === HOLE) { drop = true; break; } // 缺值：整段作废
        rendered += v;
      }
    }
    if (drop) {
      result.dropped.push(piece.raw);
      continue;
    }
    const seg = avoidReservedName(rendered
      .replace(CONTROL_RE, ' ')
      .replace(ILLEGAL_RE, '_')
      .replace(TRAILING_JUNK_RE, '')
      .trim()
      .slice(0, DIR_SEG_MAX)
      .replace(TRAILING_JUNK_RE, ''));
    if (seg) result.segments.push(seg);
  }
  return result;
}

// 预览用的样例歌曲：文件名预览与路径预览共用这一份。两份 fixture 必然漂移
// （改了一处忘另一处，用户看到的「示例」就对不上真实落点），所以只许有一个家，
// 且有测试按字面量数出现次数钉住这件事（注意：那条钉也数注释里的引号串）。
const PREVIEW_SONG = {
  title: '晴天',
  artist: '周杰伦',
  album: '叶惠美',
  source: 'netease',
  id: '12345',
  quality: 'hq',
  trackNo: '3',
  trackTotal: '12',
  playlistName: '周杰伦精选',
  year: '2003',
};
// 固定渲染时间：{date} 若跟系统时钟走，今天的预览就和昨天的不一样
const PREVIEW_NOW = new Date('2026-01-15T12:00:00');

/**
 * 预览文件名模板效果（固定样例，含扩展字段）
 * @param {string} template
 * @returns {string} 示例文件名
 */
function previewTemplate(template) {
  return renderFileName(template, PREVIEW_SONG, 'mp3', { now: PREVIEW_NOW });
}

/**
 * 预览目录模板效果：同一份样例歌曲，回「会建哪几层」+「哪几段被丢弃」
 * @param {string} pattern 相对片段模板，如 '{artist}/{album}'
 * @returns {{ segments: string[], dropped: string[] }}
 */
function previewPathPattern(pattern) {
  return renderPathDetailed(pattern, PREVIEW_SONG, { now: PREVIEW_NOW });
}

/**
 * 模板里写了但模板不支持的变量名（设置页用来提示）
 * @param {unknown} template
 * @returns {string[]}
 */
function unknownPlaceholders(template) {
  const known = new Set(TEMPLATE_VARS.map(v => v.key));
  const unknown = new Set();
  for (const m of String(template || '').matchAll(PLACEHOLDER_RE)) {
    if (!known.has(ALIASES[m[1]] || m[1])) unknown.add(m[1]);
  }
  return Array.from(unknown).sort();
}

module.exports = {
  renderFileName,
  allocateDownloadFileName,
  renderPathSegments,
  previewTemplate,
  previewPathPattern,
  unknownPlaceholders,
  TEMPLATE_VARS,
  QUALITY_LABELS,
  DEFAULT_TEMPLATE,
};
