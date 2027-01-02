/**
 * LX Music 自定义音源兼容层
 *
 * LX Music（洛雪音乐）的第三方音源脚本约定与 lanyue 自有音源插件不同：
 *   - 脚本从 `globalThis.lx` 取宿主 API（EVENT_NAMES / on / send / request / utils / env / version）
 *   - 启动后调用 `lx.send(lx.EVENT_NAMES.inited, { status, sources })` 声明能力
 *   - 宿主通过 `lx.on(lx.EVENT_NAMES.request, payload => url)` 请求取流，响应是 Promise<string>
 *
 * 本模块把这些脚本编译成「同平台取流提供者」：
 *   1. 静态分析（复用 validator 的危险原语表，但放行 `globalThis.lx`）
 *   2. vm 沙箱（codeGeneration.strings=false；不注入 require / process / fs）
 *   3. lx API 由宿主实现：request 走 src/api/request.js（SSRF 防护仍在），
 *      utils 提供 crypto / buffer / zlib（与 LX 桌面端 preload 同口径）
 *   4. 取流结果只接受 http(s) URL 字符串，长度受限
 *
 * LX 脚本没有声明域名白名单（LX 官方也不要求），因此对 LX 源不做 origin 白名单；
 * 安全边界仍是静态分析 + vm 沙箱 + SSRF 防护 + 调用超时 + 无凭据。
 */

'use strict';

const vm = require('vm');
const crypto = require('crypto');
const zlib = require('zlib');
const { BLOCKED_PATTERNS, stripComments, stripStrings } = require('./validator');

const LOAD_TIMEOUT_MS = 3000;
const CALL_SYNC_TIMEOUT_MS = 8000;
const CALL_TIMEOUT_MS = 12000;
const MAX_URL_LEN = 4000;
const MAX_REQUEST_BODY = 4 * 1024 * 1024;
const MAX_SCRIPT_BYTES = 2 * 1024 * 1024;

const LX_EVENT_NAMES = Object.freeze({
  request: 'request',
  inited: 'inited',
  updateAlert: 'updateAlert',
});

/** LX 平台代码 → lanyue 平台 id */
const LX_PLATFORM_TO_LANYUE = Object.freeze({
  wy: 'netease',
  tx: 'qq',
  kw: 'kuwo',
  kg: 'kugou',
  mg: 'migu',
});

const LANYUE_TO_LX_PLATFORM = Object.freeze(
  Object.fromEntries(Object.entries(LX_PLATFORM_TO_LANYUE).map(([lx, id]) => [id, lx])),
);

const LX_QUALITY_ORDER = Object.freeze(['128k', '320k', 'flac', 'flac24bit']);

/** lanyue 音质档位 → 候选 LX 音质（按优先顺序，取源声明支持的第一个） */
/** @type {Readonly<Record<string, readonly string[]>>} */
const LANYUE_TO_LX_QUALITIES = Object.freeze({
  standard: Object.freeze(['128k']),
  hq: Object.freeze(['320k', '128k']),
  lossless: Object.freeze(['flac', 'flac24bit', '320k', '128k']),
});

/**
 * 是否 LX 格式脚本：出现 `globalThis.lx` 或 `lx.on(`/`lx.send(` 且带 inited 事件。
 * @param {string} script
 * @returns {boolean}
 */
function isLxScript(script) {
  if (typeof script !== 'string') return false;
  return /globalThis\s*\.\s*lx\b/.test(script)
    && /(?:\.\s*on\s*\(|\bon\s*\()/.test(script)
    && /(?:\.\s*send\s*\(|\bsend\s*\()/.test(script)
    && /inited/.test(script);
}

/**
 * 解析脚本头部注释里的元数据（LX 约定与洛雪一致）。
 * @param {string} script
 * @returns {Record<string, string>}
 */
function parseLxMeta(script) {
  /** @type {Record<string, string>} */
  const out = { name: '', description: '', author: '', homepage: '', version: '' };
  const m = /^\s*\/\*!?(?:.|\r|\n)*?\*\//.exec(String(script || ''));
  if (!m) return out;
  const rxp = /^\s*\*\s*@(\w+)\s+(.+)$/;
  /** @type {Record<string, number>} */
  const allowed = { name: 60, description: 200, author: 56, homepage: 512, version: 32 };
  for (const line of m[0].split(/\r?\n/)) {
    const r = rxp.exec(line);
    if (!r) continue;
    const key = r[1].toLowerCase();
    if (!(key in allowed) || out[key]) continue;
    const val = r[2].trim();
    if (!val) continue;
    out[key] = val.length > allowed[key] ? val.slice(0, allowed[key]) : val;
  }
  return out;
}

/**
 * LX 脚本静态分析：在通用危险原语表基础上放行 `globalThis.lx`。
 * @param {string} script
 * @returns {{ok:boolean, violations:Array<{line:number,name:string,reason:string}>}}
 */
const LX_EXEMPT_RULES = new Set(['globalThis', 'process.', 'fs.', 'Buffer', 'self.', 'window.']);
const LX_PATTERNS = BLOCKED_PATTERNS.filter((p) => !LX_EXEMPT_RULES.has(p.name));

/**
 * @param {unknown} script
 * @returns {{ok: boolean, violations: Array<{line: number, name: string, reason: string}>}}
 */
function scanLxScript(script) {
  if (typeof script !== 'string' || !script.trim()) {
    return { ok: false, violations: [{ line: 0, name: 'empty', reason: '脚本为空' }] };
  }
  if (script.length > MAX_SCRIPT_BYTES) {
    return { ok: false, violations: [{ line: 0, name: 'too-large', reason: `脚本超过 ${MAX_SCRIPT_BYTES} 字节上限` }] };
  }
  const code = stripStrings(stripComments(script));
  const lines = code.split('\n');
  /** @type {Array<{line: number, name: string, reason: string}>} */
  const violations = [];
  for (let i = 0; i < lines.length; i++) {
    for (const p of LX_PATTERNS) {
      if (p.pattern.test(lines[i])) violations.push({ line: i + 1, name: p.name, reason: p.reason });
    }
  }
  return { ok: violations.length === 0, violations };
}

/**
 * 取流时从 LX 声明中选择音质档位。
 * @param {string[]} declared
 * @param {string} lanyueQuality
 * @returns {string|null}
 */
function pickLxQuality(declared, lanyueQuality) {
  const list = Array.isArray(declared) ? declared : [];
  const wanted = LANYUE_TO_LX_QUALITIES[lanyueQuality] || LANYUE_TO_LX_QUALITIES.standard;
  for (const q of wanted) {
    if (list.includes(q)) return q;
  }
  return null;
}

const MAX_SEARCH_RESULTS = 50;

/**
 * 解析时长字段（毫秒）。兼容毫秒数、秒数、"mm:ss" / "hh:mm:ss"。
 * @param {unknown} value
 * @returns {number}
 */
function parseLxDuration(value) {
  if (typeof value === 'number' && Number.isFinite(value) && value > 0) {
    return Math.floor(value >= 10000 ? value : value * 1000);
  }
  const s = String(value == null ? '' : value).trim();
  if (!s) return 0;
  if (/^\d+(?:\.\d+)?$/.test(s)) {
    const n = Number(s);
    return Math.floor(n >= 10000 ? n : n * 1000);
  }
  const parts = s.split(':').map((x) => parseInt(x, 10) || 0);
  if (parts.length === 2) return (parts[0] * 60 + parts[1]) * 1000;
  if (parts.length === 3) return (parts[0] * 3600 + parts[1] * 60 + parts[2]) * 1000;
  return 0;
}

/**
 * 把 LX 搜索动作返回的条目归一化为 lanyue 歌曲 + 可复用回 musicUrl 的 musicInfo。
 * 兼容 lanyue 字段（title/artist/album/cover/duration）与 LX musicInfo 字段
 * （name/singer/albumName/img/interval/songmid/hash/rid/copyrightId）。
 * @param {string} lxPlatform
 * @param {unknown} item
 * @param {string} lanyueId
 * @returns {{id:string, title:string, artist:string, album:string, cover:string, duration:number, musicInfo:Object}|null}
 */
function normalizeLxSearchResult(lxPlatform, item, lanyueId) {
  if (!item || typeof item !== 'object') return null;
  const src = /** @type {Record<string, unknown>} */ (item);
  const rawId = src.id != null ? src.id
    : (src.songmid != null ? src.songmid
      : (src.rid != null ? src.rid : (src.hash != null ? src.hash : src.copyrightId)));
  const id = String(rawId == null ? '' : rawId).trim();
  const title = String(src.title != null ? src.title : (src.name != null ? src.name : (src.songName || ''))).trim().slice(0, 500);
  if (!id || !title) return null;
  const rawArtist = src.artist != null ? src.artist : (src.singer != null ? src.singer : src.artists);
  const artist = Array.isArray(rawArtist)
    ? rawArtist.map((a) => (a && typeof a === 'object' ? (a.name || '') : String(a || ''))).filter(Boolean).join(' / ')
    : String(rawArtist == null ? '' : rawArtist).slice(0, 500);
  const album = String(src.album != null ? src.album : (src.albumName != null ? src.albumName : '')).slice(0, 500);
  const cover = String(src.cover != null ? src.cover : (src.img != null ? src.img : (src.pic || ''))).slice(0, 2000);
  const duration = parseLxDuration(src.duration != null ? src.duration : src.interval);

  const base = buildLxMusicInfo({
    source: lanyueId,
    id,
    title,
    artist,
    album,
    cover,
    albumMid: src.albumMid != null ? String(src.albumMid) : '',
    mid: src.mid != null ? String(src.mid) : '',
    numId: src.numId != null ? String(src.numId) : '',
    duration,
  });
  const fallbackInfo = base ? base.musicInfo : {};
  /** @type {Record<string, unknown>} */
  const musicInfo = {
    ...fallbackInfo,
    ...(src.musicInfo && typeof src.musicInfo === 'object' ? src.musicInfo : {}),
  };
  if (src.name != null) musicInfo.name = String(src.name);
  if (src.singer != null) musicInfo.singer = String(src.singer);
  if (src.albumName != null) musicInfo.albumName = String(src.albumName);
  if (src.songmid != null) musicInfo.songmid = String(src.songmid);
  if (src.hash != null) musicInfo.hash = String(src.hash);
  if (src.rid != null) musicInfo.rid = String(src.rid);
  if (src.copyrightId != null) musicInfo.copyrightId = String(src.copyrightId);
  if (src._types && typeof src._types === 'object') musicInfo._types = src._types;
  if (!musicInfo.name) musicInfo.name = title;
  if (!musicInfo.singer) musicInfo.singer = artist;
  return { id, title, artist, album, cover, duration, musicInfo };
}

/**
 * 把 lanyue 歌曲对象转换为 LX 约定的 musicInfo。
 * 各平台字段口径参照 LX 桌面端 normalizeMusicInfo（见各 provider 读取的 ids）。
 * @param {unknown} song
 * @returns {{source:string, lxPlatform:string, musicInfo:Record<string, unknown>}|null}
 */
function buildLxMusicInfo(song) {
  if (!song || typeof song !== 'object') return null;
  const s = /** @type {{source?: string, id?: unknown, title?: unknown, artist?: unknown, album?: unknown, albumMid?: unknown, duration?: unknown, cover?: unknown, mid?: unknown, numId?: unknown}} */ (song);
  const lxPlatform = LANYUE_TO_LX_PLATFORM[s.source || ''];
  if (!lxPlatform) return null;
  const id = String(s.id == null ? '' : s.id).trim();
  if (!id) return null;
  const base = {
    name: String(s.title || ''),
    singer: String(s.artist || ''),
    albumName: String(s.album || ''),
    albumId: String(s.albumMid || ''),
    interval: Math.max(0, Math.round(Number(s.duration) / 1000) || 0),
    img: String(s.cover || ''),
  };
  /** @type {Record<string, unknown>} */
  let musicInfo;
  switch (lxPlatform) {
    case 'wy':
      musicInfo = { ...base, songmid: id, songId: id, id };
      break;
    case 'tx': {
      const mid = String(s.mid || id);
      musicInfo = { ...base, songmid: mid, strMediaMid: mid, songId: String(s.numId || id), id: mid };
      break;
    }
    case 'kw':
      musicInfo = { ...base, songmid: id, rid: id.replace(/^MUSIC_/i, ''), id };
      break;
    case 'kg': {
      const parts = id.split('::');
      const fileHash = parts[0] || id;
      const sqHash = parts[1] || '';
      const hqHash = parts[2] || '';
      musicInfo = {
        ...base,
        songmid: fileHash,
        hash: fileHash,
        strMediaMid: fileHash,
        _types: {
          flac: { hash: sqHash || fileHash },
          '320k': { hash: hqHash || fileHash },
          '128k': { hash: fileHash },
        },
      };
      break;
    }
    case 'mg':
      musicInfo = { ...base, songmid: id, copyrightId: id, id };
      break;
    default:
      return null;
  }
  return { source: lxPlatform, lxPlatform, musicInfo };
}

/**
 * @param {unknown} v
 * @returns {string}
 */
function safeStringify(v) {
  try { return JSON.stringify(v); } catch (_e) { return String(v); }
}

/**
 * @param {string} id
 * @param {Record<string, unknown>|null} logger
 */
function createSafeConsole(id, logger) {
  /** @param {string} level @param {unknown[]} args */
  const write = (level, args) => {
    try {
      if (!logger || typeof logger[level] !== 'function') return;
      const fn = /** @type {Function} */ (logger[level]);
      const text = args.map((a) => (typeof a === 'string' ? a : safeStringify(a))).join(' ').slice(0, 1000);
      fn.call(logger, `[lx-source:${id}] ${text}`);
    } catch (_e) { /* 日志失败不影响脚本 */ }
  };
  return Object.freeze({
    log: (/** @type {unknown[]} */ ...a) => write('log', a),
    info: (/** @type {unknown[]} */ ...a) => write('log', a),
    warn: (/** @type {unknown[]} */ ...a) => write('warn', a),
    error: (/** @type {unknown[]} */ ...a) => write('error', a),
  });
}

/**
 * @param {unknown} value
 * @param {number} ms
 * @returns {Promise<unknown>}
 */
function raceTimeout(value, ms) {
  /** @type {ReturnType<typeof setTimeout>|null} */
  let timer = null;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error(`LX 音源调用超时（>${ms}ms）`)), ms);
  });
  return Promise.race([Promise.resolve(value), timeout]).finally(() => {
    if (timer) clearTimeout(timer);
  });
}

/**
 * @param {unknown} value
 * @returns {Buffer}
 */
function toBuffer(value) {
  if (Buffer.isBuffer(value)) return value;
  if (value instanceof Uint8Array) return Buffer.from(value);
  return Buffer.from(String(value == null ? '' : value));
}

/**
 * @param {Record<string, unknown>} headers
 * @param {string} name
 * @returns {boolean}
 */
/**
 * @param {unknown[]} args
 * @returns {Buffer}
 */
function bufferFromArgs(...args) {
  const fn = /** @type {Function} */ (Buffer.from);
  return fn(...args);
}

/**
 * @param {Record<string, unknown>} headers
 * @param {string} name
 * @returns {boolean}
 */
function hasHeader(headers, name) {
  const target = String(name).toLowerCase();
  return Object.keys(headers).some((k) => k.toLowerCase() === target);
}

/**
 * 构造 LX 兼容运行时。
 *
 * @param {Object} params
 * @param {string} params.script
 * @param {string} [params.id] 记录 id（不传则由名称派生）
 * @param {Function} params.request src/api/request.js
 * @param {Record<string, unknown>|null} [params.logger]
 * @param {{load?:number, callSync?:number, call?:number}|null} [params.timeouts]
 * @returns {{ok:boolean, runtime?:Object, meta?:Object, errors?:string[]}}
 */
function buildLxRuntime({ script, id, request, logger = null, timeouts = null }) {
  if (typeof request !== 'function') return { ok: false, errors: ['未配置出网通道'] };
  const scan = scanLxScript(script);
  if (!scan.ok) {
    return {
      ok: false,
      errors: scan.violations.map((v) => `第 ${v.line} 行 ${v.name}：${v.reason}`),
    };
  }
  const loadT = Math.max(50, Number(timeouts && timeouts.load) || LOAD_TIMEOUT_MS);
  const callSyncT = Math.max(50, Number(timeouts && timeouts.callSync) || CALL_SYNC_TIMEOUT_MS);
  const callT = Math.max(50, Number(timeouts && timeouts.call) || CALL_TIMEOUT_MS);

  const header = parseLxMeta(script);
  const name = header.name || '未命名 LX 音源';
  const runtimeId = id || `lx-${crypto.createHash('sha1').update(`${name}|${script.slice(0, 4096)}`).digest('hex').slice(0, 8)}`;

  /** @type {Record<string, unknown>|null} */
  let initInfo = null;
  /** @type {Function|null} */
  let requestHandler = null;
  let initedSent = false;
  let active = true;

  /**
   * LX 脚本的 request(url, options, callback) 实现，走宿主 request.js
   * @param {unknown} url
   * @param {unknown} options
   * @param {Function} callback
   * @returns {Function}
   */
  function lxRequest(url, options, callback) {
    if (typeof callback !== 'function') throw new Error('lx.request 需要 callback');
    let aborted = false;
    if (typeof url !== 'string' || !/^https?:\/\//i.test(url)) {
      callback(new Error('只允许 http(s) URL'), null, null);
      return () => { aborted = true; };
    }
    const opts = /** @type {Record<string, unknown>} */ (options && typeof options === 'object' ? options : {});
    const method = String(opts.method || 'GET').toUpperCase();
    /** @type {Record<string, string>} */
    const headers = {};
    if (opts.headers && typeof opts.headers === 'object' && !Array.isArray(opts.headers)) {
      for (const [k, v] of Object.entries(opts.headers)) {
        if (Object.keys(headers).length >= 32) break;
        if (!/^[A-Za-z0-9-]{1,64}$/.test(k)) continue;
        headers[k] = String(v).slice(0, 2048);
      }
    }
    /** @type {string|Buffer|undefined} */
    let body;
    try {
      if (opts.form && typeof opts.form === 'object') {
        body = new URLSearchParams(/** @type {Record<string, string>} */ (opts.form)).toString();
        if (!hasHeader(headers, 'content-type')) headers['Content-Type'] = 'application/x-www-form-urlencoded';
      } else if (opts.formData && typeof opts.formData === 'object') {
        callback(new Error('lx.request 暂不支持 formData'), null, null);
        return () => { aborted = true; };
      } else if (opts.body !== undefined && opts.body !== null) {
        if (typeof opts.body === 'string') {
          body = opts.body;
        } else if (Buffer.isBuffer(opts.body) || opts.body instanceof Uint8Array) {
          body = Buffer.from(opts.body);
        } else {
          body = JSON.stringify(opts.body);
          if (!hasHeader(headers, 'content-type')) headers['Content-Type'] = 'application/json';
        }
      }
    } catch (e) {
      callback(e, null, null);
      return () => { aborted = true; };
    }
    const timeoutRaw = Number(opts.timeout);
    const timeout = Number.isFinite(timeoutRaw) && timeoutRaw > 0 ? Math.min(timeoutRaw, 20000) : 12000;
    Promise.resolve()
      .then(() => request(url, {
        method,
        headers,
        body: method === 'GET' || method === 'HEAD' ? undefined : body,
        timeout,
        maxBytes: MAX_REQUEST_BODY,
        retries: 0,
        fullResponse: true,
      }))
      .then((r) => {
        if (aborted) return;
        const status = Number(r && r.status) || 0;
        const data = r ? r.data : undefined;
        const raw = typeof data === 'string' ? data : (safeStringify(data) == null ? '' : String(safeStringify(data)));
        const parsed = (typeof data === 'string' && data.trim() && /^[{"[]/.test(data.trim()))
          ? (() => { try { return JSON.parse(data); } catch (_e) { return data; } })()
          : data;
        const resp = {
          statusCode: status,
          statusMessage: '',
          headers: (r && r.headers) || {},
          bytes: Buffer.byteLength(raw, 'utf8'),
          raw,
          body: parsed,
        };
        callback(null, resp, parsed);
      })
      .catch((e) => {
        if (aborted) return;
        callback(e, null, null);
      });
    return () => { aborted = true; };
  }

  const utils = Object.freeze({
    crypto: Object.freeze({
      /**
       * @param {unknown} buffer
       * @param {unknown} mode
       * @param {unknown} key
       * @param {unknown} [iv]
       */
      aesEncrypt(buffer, mode, key, iv) {
        const cipher = crypto.createCipheriv(
          String(mode),
          toBuffer(key),
          (iv === undefined || iv === null || iv === '') ? null : toBuffer(iv),
        );
        return Buffer.concat([cipher.update(toBuffer(buffer)), cipher.final()]);
      },
      /**
       * @param {unknown} buffer
       * @param {unknown} key
       */
      rsaEncrypt(buffer, key) {
        let raw = toBuffer(buffer);
        if (raw.length < 128) raw = Buffer.concat([Buffer.alloc(128 - raw.length), raw]);
        return crypto.publicEncrypt({ key: String(key), padding: crypto.constants.RSA_NO_PADDING }, raw);
      },
      /**
       * @param {unknown} size
       */
      randomBytes(size) {
        const n = Math.max(1, Math.min(1024, parseInt(/** @type {string} */ (size), 10) || 16));
        return crypto.randomBytes(n);
      },
      /**
       * @param {unknown} str
       */
      md5(str) {
        return crypto.createHash('md5').update(typeof str === 'string' ? str : toBuffer(str)).digest('hex');
      },
    }),
    buffer: Object.freeze({
      from: bufferFromArgs,
      /**
       * @param {unknown} buf
       * @param {unknown} [format]
       */
      bufToString(buf, format) { return Buffer.from(/** @type {string} */ (buf), 'binary').toString(/** @type {BufferEncoding|undefined} */ (format || 'utf8')); },
    }),
    zlib: Object.freeze({
      /**
       * @param {unknown} buf
       */
      inflate(buf) {
        return new Promise((resolve, reject) => {
          zlib.inflate(toBuffer(buf), (err, data) => (err ? reject(new Error(err.message)) : resolve(data)));
        });
      },
      /**
       * @param {unknown} data
       */
      deflate(data) {
        return new Promise((resolve, reject) => {
          zlib.deflate(toBuffer(data), (err, buf) => (err ? reject(new Error(err.message)) : resolve(buf)));
        });
      },
    }),
  });

  const lxApi = Object.freeze({
    EVENT_NAMES: LX_EVENT_NAMES,
    version: '2.0.0',
    env: 'desktop',
    currentScriptInfo: Object.freeze({
      name: header.name,
      description: header.description,
      author: header.author,
      homepage: header.homepage,
      version: header.version,
      rawScript: script,
    }),
    request: lxRequest,
    utils,
    /**
     * @param {unknown} eventName
     * @param {unknown} handler
     * @returns {Promise<void>}
     */
    on(eventName, handler) {
      if (eventName !== LX_EVENT_NAMES.request) {
        return Promise.reject(new Error(`The event is not supported: ${String(eventName)}`));
      }
      if (typeof handler !== 'function') return Promise.reject(new Error('request 处理器必须是函数'));
      requestHandler = handler;
      return Promise.resolve();
    },
    /**
     * @param {unknown} eventName
     * @param {unknown} data
     * @returns {Promise<void>}
     */
    send(eventName, data) {
      return new Promise((resolve, reject) => {
        if (eventName === LX_EVENT_NAMES.inited) {
          if (initedSent) return reject(new Error('Script is inited'));
          initedSent = true;
          initInfo = /** @type {Record<string, unknown>|null} */ (data && typeof data === 'object' ? data : null);
          resolve(undefined);
          return;
        }
        if (eventName === LX_EVENT_NAMES.updateAlert) {
          resolve(undefined);
          return;
        }
        reject(new Error(`Unknown event name: ${String(eventName)}`));
      });
    },
  });

  const safeTimers = {
    /**
     * @param {Function} fn
     * @param {unknown} ms
     * @param {unknown[]} args
     */
    setTimeout: (fn, ms, ...args) => setTimeout(fn, Math.min(Math.max(0, Number(ms) || 0), 30000), ...args),
    /** @param {unknown} t */
    clearTimeout: (t) => clearTimeout(/** @type {ReturnType<typeof setTimeout>} */ (t)),
    /**
     * @param {Function} fn
     * @param {unknown} ms
     * @param {unknown[]} args
     */
    setInterval: (fn, ms, ...args) => setInterval(fn, Math.min(Math.max(16, Number(ms) || 16), 30000), ...args),
    /** @param {unknown} t */
    clearInterval: (t) => clearInterval(/** @type {ReturnType<typeof setInterval>} */ (t)),
  };

  /** @type {Record<string, unknown>} */
  const sandbox = {
    lx: lxApi,
    console: createSafeConsole(runtimeId, logger),
    module: { exports: {} },
    exports: {},
    URL,
    URLSearchParams,
    TextEncoder,
    TextDecoder,
    atob: (/** @type {unknown} */ s) => Buffer.from(String(s), 'base64').toString('binary'),
    btoa: (/** @type {unknown} */ s) => Buffer.from(String(s), 'binary').toString('base64'),
    ...safeTimers,
    __lxCall: (/** @type {unknown} */ payload) => {
      if (!requestHandler) throw new Error('LX 音源未注册 request 处理器');
      return requestHandler(payload);
    },
  };
  sandbox.globalThis = sandbox;
  sandbox.self = sandbox;

  let context;
  try {
    context = vm.createContext(sandbox, {
      name: 'lanyue-lx-source',
      codeGeneration: { strings: false, wasm: false },
    });
    // 脚本内部常把异步链（如检查更新）直接 .then(...) 而不 catch；
    // 宿主 Node 对未处理拒绝会让进程崩溃（生产有 rejectionGuard，单测没有）。
    // 在沙箱内给每个派生 promise 静默挂一个兜底拒绝处理器：原 promise 仍保持拒绝。
    vm.runInContext(
      '(function () {'
      + ' var then = Promise.prototype.then;'
      + ' Promise.prototype.then = function (a, b) {'
      + '  var d = then.call(this, a, b);'
      + '  then.call(d, undefined, function () {});'
      + '  return d;'
      + ' };'
      + '})();',
      context,
      { timeout: loadT },
    );
    vm.runInContext(script, context, { timeout: loadT });
  } catch (e) {
    return { ok: false, errors: [`脚本执行失败：${e instanceof Error ? e.message : e}`] };
  }

  if (!initInfo && !initedSent) {
    return { ok: false, errors: ['脚本未发送 inited 事件，无法识别其声明的平台'] };
  }
  const info = /** @type {Record<string, unknown>|null} */ (initInfo);
  if (info && info.status === false) {
    return { ok: false, errors: [`音源初始化失败：${String(info.message || '未知原因').slice(0, 200)}`] };
  }
  if (!requestHandler) {
    return { ok: false, errors: ['脚本未注册 lx.on(request) 处理器'] };
  }

  const rawSources = /** @type {Record<string, unknown>} */ (
    info && info.sources && typeof info.sources === 'object' ? info.sources : {}
  );
  /** @type {Record<string, {lanyueId: string, qualitys: readonly string[], canPlay: boolean, searchAction: string|null}>} */
  const platforms = {};
  for (const [lxCode, lanyueId] of Object.entries(LX_PLATFORM_TO_LANYUE)) {
    const decl = rawSources[lxCode];
    if (!decl || typeof decl !== 'object') continue;
    const d = /** @type {{type?: unknown, actions?: unknown, qualitys?: unknown}} */ (decl);
    if (d.type != null && d.type !== 'music') continue;
    const actions = Array.isArray(d.actions) ? d.actions : ['musicUrl'];
    const canPlay = actions.includes('musicUrl');
    // 搜索是社区扩展动作：部分 LX 源声明 'search'，也兼容 'musicSearch'
    const searchAction = actions.includes('search') ? 'search' : (actions.includes('musicSearch') ? 'musicSearch' : '');
    if (!canPlay && !searchAction) continue;
    const declaredQ = Array.isArray(d.qualitys) ? d.qualitys : [];
    const qualitys = LX_QUALITY_ORDER.filter((q) => declaredQ.includes(q));
    if (!qualitys.length) continue;
    platforms[lxCode] = Object.freeze({
      lanyueId,
      qualitys: Object.freeze(qualitys),
      canPlay,
      searchAction: searchAction || null,
    });
  }
  if (!Object.keys(platforms).length) {
    return { ok: false, errors: ['脚本未声明任何可用平台（wy/tx/kw/kg/mg）或音质'] };
  }

  try {
    vm.runInContext(
      'globalThis.__lxInvoke = function (json) { return __lxCall(JSON.parse(json)); };',
      context,
      { timeout: loadT },
    );
  } catch (e) {
    return { ok: false, errors: [`沙箱初始化失败：${e instanceof Error ? e.message : e}`] };
  }

  const runtime = {
    id: runtimeId,
    kind: 'lx',
    name,
    description: header.description || '',
    author: header.author || '',
    homepage: header.homepage || '',
    version: header.version || '0.0.0',
    platforms: Object.freeze(platforms),
    _isLxSource: true,
    _rawScript: script,

    /**
     * 向 LX 脚本请求歌曲直链。
     * @param {string} lxPlatform wy/tx/kw/kg/mg
     * @param {string} quality LX 音质名
     * @param {Object} musicInfo LX musicInfo
     * @returns {Promise<string>} http(s) URL
     */
    async resolveUrl(lxPlatform, quality, musicInfo) {
      if (!active) throw new Error('LX 音源已停用');
      const decl = platforms[lxPlatform];
      if (!decl) throw new Error(`LX 音源不支持平台 ${lxPlatform}`);
      if (!decl.canPlay) throw new Error(`LX 音源不支持该平台取流 ${lxPlatform}`);
      if (!decl.qualitys.includes(quality)) throw new Error(`LX 音源不支持音质 ${quality}`);
      const payload = JSON.stringify({
        source: lxPlatform,
        action: 'musicUrl',
        info: { type: quality, musicInfo },
      });
      sandbox.__lxArgsJson = payload;
      let ret;
      try {
        ret = vm.runInContext('__lxInvoke(__lxArgsJson)', context, { timeout: callSyncT });
      } catch (e) {
        throw new Error(`LX 音源执行失败: ${e instanceof Error ? e.message : e}`);
      }
      const value = await raceTimeout(ret, callT);
      if (typeof value !== 'string') throw new Error('LX 音源未返回直链字符串');
      const url = value.trim();
      if (url.length > MAX_URL_LEN || !/^https?:\/\//i.test(url)) throw new Error('LX 音源返回的地址非法');
      return url;
    },

    /**
     * 搜索（社区扩展动作 `search` / `musicSearch`）。
     * @param {string} lxPlatform
     * @param {string} keyword
     * @param {number} page 1 起始
     * @returns {Promise<Array<Object>>} 归一化后的搜索结果（含 xiMusicInfo）
     */
    async search(lxPlatform, keyword, page = 1) {
      if (!active) throw new Error('LX 音源已停用');
      const decl = platforms[lxPlatform];
      if (!decl) throw new Error(`LX 音源不支持平台 ${lxPlatform}`);
      if (!decl.searchAction) throw new Error(`LX 音源未声明搜索动作 ${lxPlatform}`);
      const payload = JSON.stringify({
        source: lxPlatform,
        action: decl.searchAction,
        info: { keyword: String(keyword || '').slice(0, 200), page: Math.max(1, parseInt(String(page), 10) || 1), limit: 20 },
      });
      sandbox.__lxArgsJson = payload;
      let ret;
      try {
        ret = vm.runInContext('__lxInvoke(__lxArgsJson)', context, { timeout: callSyncT });
      } catch (e) {
        throw new Error(`LX 音源搜索执行失败: ${e instanceof Error ? e.message : e}`);
      }
      const value = await raceTimeout(ret, callT);
      const v = /** @type {{list?: unknown, songs?: unknown}} */ (value && typeof value === 'object' ? value : {});
      const list = Array.isArray(value)
        ? value
        : (Array.isArray(v.list) ? v.list : (Array.isArray(v.songs) ? v.songs : []));
      const out = [];
      for (const item of list.slice(0, MAX_SEARCH_RESULTS)) {
        const norm = normalizeLxSearchResult(lxPlatform, item, decl.lanyueId);
        if (norm) out.push(norm);
      }
      return out;
    },

    destroy() {
      active = false;
      requestHandler = null;
    },
  };

  return {
    ok: true,
    runtime,
    meta: {
      id: runtimeId,
      name,
      version: runtime.version,
      description: runtime.description,
      author: runtime.author,
      homepage: runtime.homepage,
      platforms: Object.keys(platforms),
      kind: 'lx',
    },
  };
}

module.exports = {
  LX_EVENT_NAMES,
  LX_PLATFORM_TO_LANYUE,
  LANYUE_TO_LX_PLATFORM,
  LX_QUALITY_ORDER,
  LANYUE_TO_LX_QUALITIES,
  isLxScript,
  parseLxMeta,
  scanLxScript,
  pickLxQuality,
  parseLxDuration,
  normalizeLxSearchResult,
  buildLxMusicInfo,
  buildLxRuntime,
  LOAD_TIMEOUT_MS,
  CALL_SYNC_TIMEOUT_MS,
  CALL_TIMEOUT_MS,
  MAX_URL_LEN,
  MAX_SCRIPT_BYTES,
  MAX_SEARCH_RESULTS,
};
