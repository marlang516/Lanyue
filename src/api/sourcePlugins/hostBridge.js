/**
 * 用户音源插件 · 宿主 API（脚本唯一能触网的通道）
 *
 * 用户脚本在 vm 沙箱里运行：没有 require / process / fetch / fs。
 * 它拿到的 host 对象只暴露三个方法，且每个请求都必须命中 manifest 声明的 hosts：
 *   host.get(url, options)              → GET
 *   host.post(url, body, options)       → POST
 *   host.request(url, options)          → 通用（GET / POST / HEAD）
 *
 * 出网仍走 src/api/request.js：SSRF 防护（内网/元数据地址拒绝）、逐跳重定向校验、
 * 体积/超时上限、重试与脱敏都是既有实现，脚本绕不过去。
 *
 * 脚本永远拿不到 Cookie：request.js 不会自动附加任何 Cookie 头；
 * 即便脚本自己写 Cookie 头，也只能写它自己的值，不会泄露用户凭据。
 */

'use strict';

const DEFAULT_TIMEOUT_MS = 8000;
const DEFAULT_MAX_BYTES = 2 * 1024 * 1024;
const ALLOWED_METHODS = new Set(['GET', 'POST', 'HEAD']);
const MAX_HEADERS = 24;
const MAX_HEADER_LEN = 1024;
const MAX_BODY_BYTES = 256 * 1024;

/**
 * @typedef {Object} HostRequestOptions
 * @property {string} [method]
 * @property {unknown} [headers]
 * @property {unknown} [body]
 * @property {number|string} [timeout]
 * @property {number|string} [maxBytes]
 */

/**
 * @typedef {Object} HostApi
 * @property {(url: string, options?: HostRequestOptions) => Promise<unknown>} get
 * @property {(url: string, body?: unknown, options?: HostRequestOptions) => Promise<unknown>} post
 * @property {(url: string, options?: HostRequestOptions) => Promise<unknown>} request
 */

/**
 * @param {{sourceId: string, origins: string[], request: (url: string, options: object) => Promise<unknown>, logger?: {warn?: (msg: string) => void}|null}} deps
 * @returns {Readonly<HostApi>}
 */
function createHostApi({ sourceId, origins, request, logger = null }) {
  if (!Array.isArray(origins)) throw new Error('[hostApi] origins 必须是数组');
  if (typeof request !== 'function') throw new Error('[hostApi] 必须注入 request');
  const allowed = new Set(origins.map((o) => String(o).toLowerCase()));
  /** @param {string} msg */
  const logWarn = (msg) => { try { if (logger && logger.warn) logger.warn(msg); } catch (_e) { /* 日志失败不影响调用 */ } };

  /**
   * 校验 URL：协议 + 无凭据 + origin 在 manifest 声明内
   * @param {unknown} rawUrl
   * @returns {string}
   */
  function assertAllowed(rawUrl) {
    if (typeof rawUrl !== 'string' || !rawUrl.trim()) throw new Error('URL 不能为空');
    if (rawUrl.length > 4000) throw new Error('URL 过长');
    /** @type {URL} */
    let u;
    try { u = new URL(rawUrl); } catch (_e) { throw new Error('URL 格式非法'); }
    if (u.protocol !== 'http:' && u.protocol !== 'https:') throw new Error('只允许 http(s) URL');
    if (u.username || u.password) throw new Error('URL 不能包含账号密码');
    if (!allowed.has(u.origin.toLowerCase())) {
      throw new Error(`域名未在 hosts 中声明: ${u.origin}`);
    }
    return u.toString();
  }

  /**
   * @param {unknown} headers
   * @returns {Record<string, string>}
   */
  function sanitizeHeaders(headers) {
    if (headers == null) return {};
    if (typeof headers !== 'object' || Array.isArray(headers)) throw new Error('headers 必须是对象');
    /** @type {Record<string, string>} */
    const out = {};
    let n = 0;
    for (const [k, v] of Object.entries(headers)) {
      if (n >= MAX_HEADERS) break;
      if (!/^[A-Za-z0-9-]{1,64}$/.test(k)) throw new Error(`非法 header 名: ${k}`);
      const s = String(v);
      if (s.length > MAX_HEADER_LEN) throw new Error(`header 值过长: ${k}`);
      out[k] = s;
      n++;
    }
    return out;
  }

  /**
   * @param {string} url
   * @param {HostRequestOptions} [options] { method, headers, body, timeout, maxBytes }
   * @returns {Promise<unknown>}
   */
  async function doRequest(url, options = {}) {
    const safeUrl = assertAllowed(url);
    const opts = options && typeof options === 'object' ? options : {};
    const method = String(opts.method || 'GET').toUpperCase();
    if (!ALLOWED_METHODS.has(method)) throw new Error(`不支持的 HTTP 方法: ${method}`);
    const headers = sanitizeHeaders(opts.headers);
    let body;
    if (opts.body !== undefined && opts.body !== null) {
      if (method !== 'POST') throw new Error('只有 POST 支持 body');
      body = typeof opts.body === 'string' ? opts.body : JSON.stringify(opts.body);
      if (Buffer.byteLength(body, 'utf8') > MAX_BODY_BYTES) throw new Error('请求体过大');
    }
    const timeoutRaw = Number(opts.timeout);
    const timeout = Number.isFinite(timeoutRaw) && timeoutRaw > 0 ? Math.min(timeoutRaw, 15000) : DEFAULT_TIMEOUT_MS;
    const maxBytesRaw = Number(opts.maxBytes);
    const maxBytes = Number.isFinite(maxBytesRaw) && maxBytesRaw > 0
      ? Math.min(maxBytesRaw, 8 * 1024 * 1024)
      : DEFAULT_MAX_BYTES;
    try {
      return await request(safeUrl, { method, headers, body, timeout, maxBytes, retries: 0 });
    } catch (e) {
      logWarn(`[user-source:${sourceId}] host 请求失败: ${e instanceof Error ? e.message : e}`);
      throw e;
    }
  }

  /** @type {HostApi} */
  const api = {
    request: (url, options) => doRequest(url, options),
    get: (url, options) => doRequest(url, { ...(options && typeof options === 'object' ? options : {}), method: 'GET' }),
    post: (url, body, options) => doRequest(url, {
      ...(options && typeof options === 'object' ? options : {}),
      method: 'POST',
      body,
    }),
  };

  return Object.freeze(api);
}

module.exports = {
  createHostApi,
  DEFAULT_TIMEOUT_MS,
  DEFAULT_MAX_BYTES,
  ALLOWED_METHODS,
};
