/**
 * 通用 HTTP 请求函数（带重试 + 指数退避）
 *
 * 设计要点：
 *   - 统一超时（默认 8s，可按场景覆盖）
 *   - 自动跟随重定向（最多 5 次）
 *   - GET / POST 都支持
 *   - 默认对网络错误 / 5xx / 429 重试 1 次（重试延迟从 200ms 起按 ×3 指数增长）
 *   - 4xx 客户端错误不重试（重试也白搭，3xx 已经在内部重定向处理）
 *
 * 不引入 axios/undici —— 项目里没有原生模块依赖，少装一个包就少一个供应链面。
 *
 * @typedef {Object} RequestOptions
 * @property {string} [method]   - 默认 GET
 * @property {Object} [headers]
 * @property {string|Buffer} [body]
 * @property {number} [timeout]  - 单次请求超时 ms，默认 8000
 * @property {number} [deadline] - 整个重定向链的绝对总截止 ms
 * @property {number} [maxBytes] - 响应体上限字节数，默认 2 MiB
 * @property {number} [retries]  - 重试次数，默认 1
 * @property {number} [retryDelay] - 第一次重试延迟 ms，默认 200（之后 ×3 指数）
 * @property {boolean} [fullResponse] - 为 true 时返回 { status, headers, data, bytes } 而非 data
 */

const https = require('https');
const http = require('http');
const logger = require('../utils/logger');
const { USER_AGENT } = require('../utils/userAgent');
const { assertPublicHttpUrl, makePinnedLookup } = require('../utils/urlGuard');

/**
 * 日志脱敏统一走 src/utils/redact.js（2026-10-13 起）。
 *
 * 此前这里是本文件内自带的第二份实现，参数表比统一模块窄（漏了 uid/guid/
 * sessionid/musicid 等），而 downloader / soda / migu / kuwo / resolveTrack
 * 打印 URL 时根本没有脱敏。删掉这份实现后，「日志里不该出现签名参数」才有
 * 系统级保证（logger 落盘前还会再兜一层）。
 */
const { redactUrl } = require('../utils/redact');

/** 跨 host 重定向时必须剥掉的凭证头（C2：防止 302 把登录态带往任意域） */
const CREDENTIAL_HEADERS = ['cookie', 'authorization', 'proxy-authorization'];
/**
 * @param {Object} headers
 * @returns {Object}
 */
function stripCredentials(headers) {
  const out = /** @type {Record<string, unknown>} */ ({ ...headers });
  for (const k of Object.keys(out)) {
    if (CREDENTIAL_HEADERS.includes(k.toLowerCase())) delete out[k];
  }
  return out;
}

/**
 * 网络层错误 / 超时 → 值得重试
 * @param {{ssrfBlocked?: boolean, code?: string, message?: string}|null|undefined} err
 * @returns {boolean}
 */
function isRetriableError(err) {
  if (!err) return false;
  // SSRF 拦截不是网络故障：重试只会把同一个内网地址再打一遍，还正好给
  // DNS rebinding 送出时间窗。唯一正确的处置是让调用方看见并改 URL。
  if (err.ssrfBlocked) return false;
  if (err.code === 'ETIMEDOUT' || err.code === 'ECONNRESET' || err.code === 'EAI_AGAIN' || err.code === 'ECONNREFUSED') return true;
  if (err.message && /timeout|ECONNREFUSED|ECONNRESET|socket hang up|aborted/i.test(err.message)) return true;
  return false;
}

/**
 * HTTP 5xx / 429 → 值得重试
 * @param {number|null|undefined} status
 * @returns {boolean}
 */
function isRetriableStatus(status) {
  if (status == null) return false;
  return status === 429 || (status >= 500 && status < 600);
}

// ── 最近一次 HTTP 状态的旁路记录（2026-10-13）──────────────────────────
//
// **为什么需要它**：request() 向后兼容地 `return result.data`，把 `{status, data}`
// 里的 status 丢了；而 403 又不在 reject 名单里（只有 5xx/429 才 reject），于是
// 「这条链是不是签名过期（403）」这个最该触发跨源换源的信息，在**插件层的
// catch 里永远拿不到** —— 平台既没有 status、也往往只返回一句笼统文案，
// 导致 resolveTrackService 里那条专门为 403/404/410 准备的换源出口形同虚设。
//
// **为什么不动返回值**：把 `{data, status}` 返回给 8 个平台是破坏性改动
// （它们全都按 body 取字段），风险与收益完全不成比例。而 403 在语义上根本不是
// 异常（body 照样是合法 JSON），把它升级成 reject 更会打断降级链。
//
// 所以走旁路：用一个异步上下文记住「本次取流链路里最后一次响应的状态码」，
// 由 gateway 在出口处读取。8 个平台**零改动**就都获得了这个信号。
//
// 这里的 lastStatus 取「最后一次」而非「最严重」：平台常有降级链（如 kuwo 的
// 双端点、soda 的多个候选直链），链路末尾那次响应的状态最接近「最终为什么失败」。

const { AsyncLocalStorage } = require('node:async_hooks');
const _httpStatusCtx = /** @type {AsyncLocalStorage<{lastStatus: number|null}>} */ (new AsyncLocalStorage());

/**
 * 在取流上下文里执行 fn，并返回该上下文内最后一次见到的 HTTP 状态
 * @template T
 * @param {() => T|Promise<T>} fn
 * @returns {Promise<{result: T|undefined, lastStatus: number|null, error?: unknown}>}
 */
async function runWithHttpStatusContext(fn) {
  const ctx = { lastStatus: /** @type {number|null} */ (null) };
  try {
    const result = await _httpStatusCtx.run(ctx, fn);
    return { result, lastStatus: ctx.lastStatus };
  } catch (err) {
    return { result: undefined, lastStatus: ctx.lastStatus, error: err };
  }
}

/**
 * @param {unknown} status
 */
function _noteHttpStatus(status) {
  const ctx = _httpStatusCtx.getStore();
  if (!ctx) return;                                   // 不在上下文里：无人关心
  const n = Number(status);
  if (Number.isFinite(n) && n >= 100 && n <= 599) ctx.lastStatus = n;
}

/** 当前取流上下文里最后一次 HTTP 状态（不在上下文内时为 null） */
function getLastHttpStatus() {
  const ctx = _httpStatusCtx.getStore();
  return ctx ? ctx.lastStatus : null;
}

/** 跟着 3xx 重定向（最多 5 次，防止无限递归） */
const MAX_REDIRECTS = 5;
/** 请求超时默认值（ms）：普通 API 请求 / 音频链路探测 */
const DEFAULT_TIMEOUT_MS = 8000;
const PROBE_TIMEOUT_MS = 5000;
/** API 响应体上限。音频不走 request()；分享页 HTML 等大响应由调用方显式加大 maxBytes。 */
const DEFAULT_MAX_BODY_BYTES = 2 * 1024 * 1024;

function makeDeadlineError() {
  return Object.assign(new Error('请求超时'), { code: 'ETIMEDOUT' });
}

/**
 * 绝对总截止：默认覆盖全部重定向跳，且不低于本次 socket 空闲超时。
 * @param {RequestOptions} options
 * @returns {number}
 */
function deadlineBudget(options) {
  const idle = options.timeout || DEFAULT_TIMEOUT_MS;
  const deadline = options.deadline;
  if (deadline != null && Number.isFinite(deadline) && deadline > 0) return deadline;
  return Math.max(idle, idle * (MAX_REDIRECTS + 1));
}

/**
 * @param {RequestOptions} options
 * @returns {number}
 */
function bodyBudget(options) {
  const maxBytes = options.maxBytes;
  return maxBytes != null && Number.isFinite(maxBytes) && maxBytes > 0
    ? maxBytes
    : DEFAULT_MAX_BODY_BYTES;
}

/**
 * SSRF 拦截的唯一错误出口。
 *
 * 为什么单独造一个：这条错误绝不能落进重试通道（见 isRetriableError）。
 * 消息前缀沿用既有的 `ssrf-blocked`，日志正则与上层判定不用跟着改。
 * 只放 origin 不放完整 URL —— 平台 API 常把鉴权态（data/sign/key）塞查询串里。
 */
/**
 * @param {string} stage
 * @param {string} origin
 * @param {string|undefined} reason
 * @returns {Error}
 */
function _ssrfBlocked(stage, origin, reason) {
  return Object.assign(
    new Error(`ssrf-blocked ${stage}: ${origin} (${reason})`),
    { ssrfBlocked: true },
  );
}

/**
 * 每一跳的 SSRF 闸口 —— 首跳与重定向跳共用这一处，判据同 _probeAudio。
 *
 * 过去只有 3xx 分支调它：第 0 跳（redirectCount === 0）整个裸奔，
 * 「每一跳都过 urlGuard」那句注释对首跳是假的。当时没出事，只因为全仓
 * 13 个调用点的 URL 都是硬编码平台域名；任何新增适配器（拼 HLS 分片 URL、
 * 封面代理 URL）都会原样继承这个缺口，所以把闸口下沉到每一跳的必经之路。
 *
 * @param {string} url
 * @param {RequestOptions & {skipSsrf?: boolean}} options
 * @param {string} stage 'entry' | 'redirect'，只用于让日志一眼看出是哪一跳被拦
 * @param {string} origin
 * @returns {Promise<{ips: string[]|null|undefined}>} ips 交给 makePinnedLookup 固定连接，
 *   闭合「校验 → 连接」之间的 rebinding 窗口；skipSsrf 时为 null（不钉）。
 */
function _guardHop(url, options, stage, origin) {
  // skipSsrf 仅供本机测试服务器（与 downloader 的 skipSsrfCheck 同约定）
  if (options.skipSsrf) return Promise.resolve({ ips: null });
  // DNS 上限跟这次请求的空闲超时走，不能比它更短
  const idle = options.timeout || DEFAULT_TIMEOUT_MS;
  return assertPublicHttpUrl(url, { dnsTimeoutMs: idle }).then((g) => {
    if (!g.ok) throw _ssrfBlocked(stage, origin, g.reason);
    return { ips: g.ips };
  });
}

/**
 * @typedef {Object} RequestCtx
 * @property {number} deadlineAt
 * @property {import('http').ClientRequest|null} currentReq
 * @property {boolean} expired
 */

/**
 * 真正发一跳（首跳与重定向跳共用）；pinnedIps 是本跳刚跑过闸口拿到的 IP
 * @param {string} url
 * @param {RequestOptions & {skipSsrf?: boolean}} options
 * @param {number} redirectCount
 * @param {URL} parsedUrl
 * @param {string[]|null|undefined} pinnedIps
 * @param {RequestCtx} [ctx]
 * @returns {Promise<unknown>}
 */
function _sendHop(url, options, redirectCount, parsedUrl, pinnedIps, ctx) {
  return new Promise((resolve, reject) => {
    const isHttps = parsedUrl.protocol === 'https:';
    const lib = isHttps ? https : http;
    const maxBytes = bodyBudget(options);
    let settled = false;
    /** @param {unknown} err */
    const bad = (err) => {
      if (settled) return;
      settled = true;
      if (ctx && ctx.currentReq === req) ctx.currentReq = null;
      reject(err);
    };
    /** @param {unknown} val */
    const ok = (val) => {
      if (settled) return;
      settled = true;
      if (ctx && ctx.currentReq === req) ctx.currentReq = null;
      resolve(val);
    };

    /** @type {import('http').RequestOptions} */
    const reqOptions = {
      hostname: parsedUrl.hostname,
      port: parsedUrl.port || (isHttps ? 443 : 80),
      path: parsedUrl.pathname + parsedUrl.search,
      method: options.method || 'GET',
      headers: {
        'User-Agent': USER_AGENT,
        'Accept': 'application/json, text/plain, */*',
        'Accept-Language': 'zh-CN,zh;q=0.9',
        .../** @type {Record<string, string>} */ (options.headers || {}),
      },
      timeout: options.timeout || DEFAULT_TIMEOUT_MS,
    };
    // DNS rebinding 闭合：本跳的 guard 校验过这个域名，连接就固定用校验时的
    // IP（Host/SNI 仍是原域名），杜绝"校验→连接"之间 DNS 调包
    if (pinnedIps && pinnedIps.length) {
      reqOptions.lookup = makePinnedLookup(pinnedIps);
    }

    const req = lib.request(reqOptions, (res) => {
      // 跟随重定向（递归时也走 _followRedirects，外层 retry 不重做这次内部重定向）
      if ((res.statusCode || 0) >= 300 && (res.statusCode || 0) < 400 && res.headers.location) {
        res.resume();
        let nextUrl;
        try { nextUrl = new URL(res.headers.location, url); }
        catch { return bad(new Error('非法重定向目标')); }
        // C2: 禁止 https→http 协议降级（明文链路会把凭证送出体外）
        if (parsedUrl.protocol === 'https:' && nextUrl.protocol === 'http:') {
          return bad(new Error(`拒绝协议降级重定向: ${nextUrl.origin}`));
        }
        // C2: 跨 host 重定向剥离 Cookie/Authorization —— 登录态不随 302 扩散
        let nextOptions = options;
        if (nextUrl.hostname !== parsedUrl.hostname) {
          nextOptions = { ...options, headers: stripCredentials(options.headers || {}) };
        }
        // M8: 下一跳从 _followRedirects 起步，闸口在那一跳的入口跑 ——
        // 平台直链 302 即可把请求送进内网，入口校验拦不住后续跳。这里不
        // 再单独校验一次：同一条链路上判据只有 _guardHop 一处，首跳/后续跳
        // 不可能走出两套口径（这正是审计 P1-6 指出的缺口）。
        if (ctx) ctx.currentReq = null;
        return _followRedirects(nextUrl.toString(), nextOptions, redirectCount + 1, ctx)
          .then(ok).catch(bad);
      }
      // 收齐字节再整体解码：逐块 chunk.toString() 会把跨分块的多字节 UTF-8
      // 字符（中文歌名/歌手名）拆成 U+FFFD。超过上限直接毁掉连接，避免把
      // 大包（或慢速灌水）一直堆在内存里。
      /** @type {Buffer[]} */
      const chunks = [];
      let received = 0;
      res.on('data', (chunk) => {
        if (settled) return;
        received += chunk.length;
        if (received > maxBytes) {
          res.destroy();
          req.destroy();
          bad(Object.assign(new Error(`响应体超过上限 ${maxBytes} 字节`), { code: 'EBODYLIMIT' }));
          return;
        }
        chunks.push(chunk);
      });
      res.on('error', (err) => bad(err));
      res.on('end', () => {
        if (settled) return;
        const data = Buffer.concat(chunks).toString('utf8');
        if (isRetriableStatus(res.statusCode)) {
          // 5xx / 429 → 伪装成错误让外层 retry 捕获
          return bad(Object.assign(
            new Error(`HTTP ${res.statusCode}: ${data.slice(0, 200)}`),
            { statusCode: res.statusCode, responseBody: data },
          ));
        }
        // 4xx / 3xx（已重定向完）/ 2xx → resolve，调用方按业务判断
        const meta = { headers: res.headers, bytes: received };
        try { ok({ status: res.statusCode, data: JSON.parse(data), ...meta }); }
        catch { ok({ status: res.statusCode, data, ...meta }); }
      });
    });

    if (ctx) ctx.currentReq = req;
    req.on('error', (err) => bad(err));
    // code=ETIMEDOUT 让 isRetriableError 识别：socket 空闲超时值得重试（M4）
    req.on('timeout', () => { req.destroy(); bad(Object.assign(new Error('请求超时'), { code: 'ETIMEDOUT' })); });

    if (options.body) req.write(options.body);
    req.end();
  });
}

/**
 * 发一跳：先过 SSRF 闸口，再连接。
 *
 * 校验与连接同源：拿闸口解析出的 IP 钉进 lookup，Host/SNI 仍用原域名。
 * @param {string} url
 * @param {RequestOptions & {skipSsrf?: boolean}} options
 * @param {number} [redirectCount]
 * @param {RequestCtx} [ctx]
 * @returns {Promise<unknown>}
 */
function _followRedirects(url, options, redirectCount = 0, ctx) {
  if (redirectCount > MAX_REDIRECTS) {
    return Promise.reject(new Error(`重定向次数超过上限 ${MAX_REDIRECTS}`));
  }
  let parsedUrl;
  try { parsedUrl = new URL(url); } catch (e) { return Promise.reject(new Error('invalid url: ' + url)); }
  if (ctx && (ctx.expired || Date.now() >= ctx.deadlineAt)) {
    return Promise.reject(makeDeadlineError());
  }
  return _guardHop(url, options, redirectCount === 0 ? 'entry' : 'redirect', parsedUrl.origin)
    .then(({ ips }) => {
      if (ctx && (ctx.expired || Date.now() >= ctx.deadlineAt)) {
        return Promise.reject(makeDeadlineError());
      }
      return _sendHop(url, options, redirectCount, parsedUrl, ips, ctx);
    });
}

/**
 * 公开 API：带重试的请求
 *
 * SSRF：入口 URL 与之后每一跳重定向都过 urlGuard（_guardHop 是唯一闸口），
 * 被拦下时抛 ssrf-blocked 错误且**不进重试通道** —— 换个 URL 重试才有意义。
 * options.skipSsrf 仅供本机测试服务器（与 downloader 的 skipSsrfCheck 同约定）。
 *
 * @param {string} url
 * @param {RequestOptions} options
 * @returns {Promise<{status, data}|string|object>} 默认返回 {status, data} 对象
 *                                            （保持向后兼容，原代码按 JSON 解析结果取用）
 */
async function request(url, options = {}) {
  const maxRetries = options.retries ?? 1;
  const baseDelay  = options.retryDelay ?? 200;
  const budget = deadlineBudget(options);
  const deadlineAt = Date.now() + budget;
  /** @type {RequestCtx} */
  const ctx = { deadlineAt, currentReq: null, expired: false };
  let timer = null;
  let raceSettled = false;
  const gate = new Promise((_, reject) => {
    timer = setTimeout(() => {
      ctx.expired = true;
      const req = ctx.currentReq;
      ctx.currentReq = null;
      if (req && typeof req.destroy === 'function') req.destroy();
      reject(makeDeadlineError());
    }, budget);
  });

  const attemptLoop = async () => {
    let lastErr = null;
    for (let attempt = 0; attempt <= maxRetries; attempt++) {
      if (ctx.expired || Date.now() >= deadlineAt) throw makeDeadlineError();
      try {
        const result = await _followRedirects(url, options, 0, ctx);
        // 向后兼容：原 request() 直接返回解析后的 JSON/字符串
        if (result && typeof result === 'object' && 'data' in result && 'status' in result) {
          _noteHttpStatus(result.status);
          // fullResponse：LX 兼容层需要 status/headers/raw 镜像（默认行为逐字节不变）
          return options.fullResponse === true ? result : result.data;
        }
        return result;
      } catch (err) {
        lastErr = err;
        const e = /** @type {{statusCode?: number, message?: string, code?: string, ssrfBlocked?: boolean}} */ (
          err && typeof err === 'object' ? err : {}
        );
        _noteHttpStatus(e.statusCode);
        if (ctx.expired || Date.now() >= deadlineAt) throw err;
        const isRetriable = isRetriableError(e) || isRetriableStatus(e.statusCode);
        if (!isRetriable || attempt === maxRetries) {
          throw err;
        }
        // 指数退避：200ms → 600ms → 1800ms
        const delay = baseDelay * Math.pow(3, attempt);
        const reason = e.statusCode ? `HTTP ${e.statusCode}` : e.message;
        logger.warn(`[request] ${redactUrl(url)} 失败 (尝试 ${attempt + 1}/${maxRetries + 1})，${delay}ms 后重试: ${reason}`);
        await new Promise(r => setTimeout(r, delay));
      }
    }
    // 不会到这里
    throw lastErr;
  };

  const loopPromise = attemptLoop().then(
    (value) => value,
    (err) => {
      // race 已经因总截止失败时，迟到的 reject 不能再变成未处理拒绝
      if (raceSettled) return new Promise(() => {});
      throw err;
    },
  );

  try {
    return await Promise.race([
      loopPromise,
      gate.then((value) => value, (err) => {
        if (raceSettled) return new Promise(() => {});
        throw err;
      }),
    ]);
  } finally {
    raceSettled = true;
    if (timer) clearTimeout(timer);
    ctx.currentReq = null;
  }
}

/**
 * 搜索专用：状态 >= 400，或 body 不是对象（JSON 解析失败落成字符串）都抛错。
 * 不改 request() 的 resolve 语义——4xx 对取流/歌词仍是「把 body 交还给调用方」。
 * 平台桩测试会把整个 request 换成函数，那时没有这个方法，平台侧要自己再挡一层非对象。
 * @param {string} url
 * @param {RequestOptions} [options]
 * @returns {Promise<Object>}
 */
async function consumeSearchBody(url, options = {}) {
  const { result, lastStatus, error } = await runWithHttpStatusContext(() => request(url, options));
  if (error) throw error;
  const st = Number(lastStatus);
  const badStatus = Number.isFinite(st) && st >= 400;
  const badBody = result == null || typeof result !== 'object';
  if (badStatus || badBody) {
    const empty = typeof result === 'string' && result.trim() === '';
    throw Object.assign(
      new Error(`搜索失败: HTTP ${Number.isFinite(st) ? st : 'n/a'}${empty ? '（响应为空）' : ''}`),
      { code: 'BAD_SEARCH_PAYLOAD' },
      Number.isFinite(st) ? { statusCode: st } : {},
    );
  }
  return result;
}

// ── 音频直链预检 ────────────────────────────────────────────
// 用途：平台给出直链后先探一次，坏链可及早触发换源（getDownloadUrlSmart），
// 而不是把坏链交给下载器/播放器才失败。
//
// 关键约束：绝不在内存里累积音频体。
//   - 先 HEAD；CDN 不支持 HEAD（403/405/501）时退化为 GET + Range: bytes=0-1
//   - 收到响应头立即 destroy()，最多只读 1 字节（服务器忽略 Range 返回整体也安全）
const MAX_PROBE_REDIRECTS = 5;

/**
 * 从响应头取音频体积：优先 content-range 的总长（Range 请求），否则 content-length
 * @param {import('http').IncomingHttpHeaders} h
 * @returns {number|null}
 */
function _sizeFromHeaders(h) {
  const cr = h['content-range'];
  if (cr) {
    const m = /\/(\d+)\s*$/.exec(String(cr));
    if (m) return parseInt(m[1], 10);
  }
  const cl = h['content-length'];
  return cl ? parseInt(cl, 10) : null;
}

/**
 * 由 content-type 推断扩展名，缺失时回落到 URL 后缀，默认 mp3（酷我主路径即 mp3）
 * @param {unknown} contentType
 * @param {string} url
 * @returns {string}
 */
function _extFromMeta(contentType, url) {
  const c = String(contentType || '').toLowerCase();
  if (/flac/.test(c)) return 'flac';
  if (/mp4|m4a|aac/.test(c)) return 'm4a';
  if (/ogg|opus/.test(c)) return 'ogg';
  if (/wav|wave/.test(c)) return 'wav';
  if (/mpeg|mp3/.test(c)) return 'mp3';
  const m = /\.(mp3|flac|m4a|aac|ogg|wav)(?:$|[?#])/i.exec(String(url));
  return m ? m[1].toLowerCase() : 'mp3';
}

/**
 * 单次探测（never reject，失败也 resolve 成 { ok:false } 形态给上层判断）
 * 每一跳都过 urlGuard（M8：直链可能来自远端响应/中转站，不能默认可信）；
 * skipSsrf 仅供本机测试服务器场景（与 downloader 的 skipSsrfCheck 同约定）。
 * @param {string} url
 * @param {string} method
 * @param {import('http').OutgoingHttpHeaders} headers
 * @param {number} timeout
 * @param {number} redirectLeft
 * @param {boolean} skipSsrf
 * @returns {Promise<{status:number|null, contentType?:string, sizeBytes?:number|null, reason?:string}>}
 */
async function _probeAudio(url, method, headers, timeout, redirectLeft, skipSsrf) {
  let parsed;
  try { parsed = new URL(url); }
  catch { return { status: null, reason: 'invalid-url' }; }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    return { status: null, reason: 'unsupported-protocol' };
  }
  let guardIps = null;
  if (!skipSsrf) {
    const guard = await assertPublicHttpUrl(url);
    if (!guard.ok) return { status: null, reason: `ssrf-blocked: ${guard.reason}` };
    guardIps = guard.ips; // 校验与连接同源：钉住本次解析出的 IP（rebinding 闭合）
  }

  return await new Promise((resolve) => {
    const isHttps = parsed.protocol === 'https:';
    const lib = isHttps ? https : http;

    /** @type {import('http').RequestOptions} */
    const reqOptions = {
      hostname: parsed.hostname,
      port: parsed.port || (isHttps ? 443 : 80),
      path: parsed.pathname + parsed.search,
      method,
      headers,
      timeout,
    };
    if (guardIps && guardIps.length) reqOptions.lookup = makePinnedLookup(guardIps);

    const req = lib.request(reqOptions, (res) => {
      const status = res.statusCode || 0;

      // 直链常 302 到 CDN，跟到底（手动跟，避免 request() 的 body 累积）
      if (status >= 300 && status < 400 && res.headers.location && redirectLeft > 0) {
        res.resume();
        let nextUrl;
        try { nextUrl = new URL(res.headers.location, url); }
        catch { return resolve({ status, reason: 'invalid-redirect' }); }
        if (isHttps && nextUrl.protocol === 'http:') {
          return resolve({ status, reason: 'downgrade-blocked' });
        }
        return _probeAudio(nextUrl.toString(), method, headers, timeout, redirectLeft - 1, skipSsrf).then(resolve);
      }

      const out = {
        status,
        contentType: res.headers['content-type'] || '',
        sizeBytes: _sizeFromHeaders(res.headers),
      };
      res.destroy(); // 只要头，不读 body
      resolve(out);
    });

    req.on('error', (e) => resolve({ status: null, reason: e.message || 'error' }));
    req.on('timeout', () => { req.destroy(); resolve({ status: null, reason: 'timeout' }); });
    req.end();
  });
}

/**
 * 音频直链可用性预检
 *
 * @param {string} url
 * @param {string} url
 * @param {{headers?: Record<string, string>, timeout?: number, skipSsrfCheck?: boolean}} [opts]
 * @returns {Promise<{ok:boolean, status?:number|null, contentType?:string, sizeBytes?:number|null, ext?:string, reason?:string}>}
 */
async function testAudioLink(url, opts = {}) {
  if (!url || typeof url !== 'string') return { ok: false, status: null, reason: 'empty-url' };

  const headers = {
    'User-Agent': USER_AGENT,
    'Accept': '*/*',
    ...(opts.headers || {}),
  };
  const timeout = opts.timeout || PROBE_TIMEOUT_MS;
  const skipSsrf = opts.skipSsrfCheck === true;

  let r = await _probeAudio(url, 'HEAD', headers, timeout, MAX_PROBE_REDIRECTS, skipSsrf);
  if (!r.status || r.status === 403 || r.status === 405 || r.status === 501) {
    r = await _probeAudio(url, 'GET', { ...headers, Range: 'bytes=0-1' }, timeout, MAX_PROBE_REDIRECTS, skipSsrf);
  }

  const status = r.status;
  if (status !== 200 && status !== 206) {
    return { ok: false, status: status || null, reason: r.reason || `HTTP ${status}` };
  }

  const ct = String(r.contentType || '').toLowerCase();
  // 无版权曲常返回 text/plain 的 "refuse request!"（酷我 antiserver 即如此）
  if (/^text\//.test(ct)) {
    return { ok: false, status, contentType: ct, reason: 'not-audio' };
  }

  return {
    ok: true,
    status,
    contentType: ct,
    sizeBytes: r.sizeBytes,
    ext: _extFromMeta(ct, url),
  };
}

module.exports = request;
// 挂在 request 函数上（module.exports 保持函数本身，不破坏既有 `request(...)` 调用）
module.exports.testAudioLink = testAudioLink;
module.exports.consumeSearchBody = consumeSearchBody;
module.exports.DEFAULT_MAX_BODY_BYTES = DEFAULT_MAX_BODY_BYTES;
module.exports.DEFAULT_TIMEOUT_MS = DEFAULT_TIMEOUT_MS;
// 取流上下文的旁路状态读取（见文件内「最近一次 HTTP 状态的旁路记录」注释）
module.exports.runWithHttpStatusContext = runWithHttpStatusContext;
module.exports.getLastHttpStatus = getLastHttpStatus;
