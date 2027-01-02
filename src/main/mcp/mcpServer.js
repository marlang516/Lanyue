/**
 * MCP HTTP 传输层（P1）—— Streamable HTTP 最小实现
 *
 * 安全边界（全部在测试里钉死）：
 *   - 只绑 127.0.0.1：工具面能触发下载/改库，绝不暴露到局域网；
 *   - Bearer token：timingSafe 比较，防本地恶意页面时序猜解；
 *   - Origin 白名单只放行回环主机：浏览器里任意网站打本地端口（DNS
 *     rebinding 之外的一般跨站 POST）直接被这一刀挡掉；
 *   - 请求体上限 1 MiB：桌面进程不能因一个坏客户端 OOM；
 *   - 请求频率：令牌桶，默认 `capacity=120 / refillPerSec=30`；超限 429 + Retry-After。
 *
 * 协议分发在 mcpCore.js，本文件只管 HTTP 壳；transport 与 core 分开，
 * 单测用假 handleMessage 即可隔离鉴权/限流路径。
 */

'use strict';

const http = require('http');
const crypto = require('crypto');

const MCP_PATH = '/mcp';
const MAX_BODY_BYTES = 1024 * 1024;
const LOCAL_ORIGIN_RE = /^https?:\/\/(127\.0\.0\.1|localhost|\[::1\])(:\d+)?$/i;
const DEFAULT_RATE_LIMIT = { capacity: 120, refillPerSec: 30 };
const MAX_BATCH = 20;

/**
 * 令牌桶：容量 = 突发上限，refill = 稳态配额。时钟注入以便测试。
 * @param {{ capacity: number, refillPerSec: number, now: () => number }} opts
 * @returns {{ tryTake: (cost?: number) => ({ ok: boolean, retryAfterSec?: number }) }}
 */
function createTokenBucket({ capacity, refillPerSec, now }) {
  let tokens = capacity;
  let last = now();
  return {
    tryTake(cost = 1) {
      const t = now();
      const gained = ((t - last) / 1000) * refillPerSec;
      last = t;
      tokens = Math.min(capacity, tokens + gained);
      if (tokens < cost) {
        return { ok: false, retryAfterSec: Math.max(1, Math.ceil((cost - tokens) / refillPerSec)) };
      }
      tokens -= cost;
      return { ok: true };
    },
  };
}

/** @param {unknown} a @param {unknown} b @returns {boolean} */
function safeEqual(a, b) {
  const ba = Buffer.from(String(a));
  const bb = Buffer.from(String(b));
  if (ba.length !== bb.length) return false;
  return crypto.timingSafeEqual(ba, bb);
}

/** @param {import('http').ServerResponse} res @param {number} status @param {unknown} payload */
function json(res, status, payload) {
  const body = JSON.stringify(payload);
  res.writeHead(status, { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body) });
  res.end(body);
}

/**
 * @param {Object} deps
 * @param {string} deps.token Bearer 令牌
 * @param {(msg:unknown)=>Promise<unknown|null>} deps.handleMessage 单条 JSON-RPC 分发
 * @param {{capacity?:number,refillPerSec?:number}} [deps.rateLimit] 令牌桶参数
 * @param {() => number} [deps.now] 时钟注入（测试用固定时钟，不靠 sleep）
 * @param {((info:{retryAfterSec:number}) => void)|null} [deps.onRejected] 限流计数回调
 * @returns {{start:(port:number)=>Promise<{port:number}>, stop:()=>Promise<void>, listening:boolean, port:number}}
 */
function createMcpServer({ token, handleMessage, rateLimit = DEFAULT_RATE_LIMIT, now = Date.now, onRejected = null }) {
  const bucket = createTokenBucket({ ...DEFAULT_RATE_LIMIT, ...rateLimit, now });
  /** @type {import('http').Server|null} */
  let server = null;
  let boundPort = 0;

  /**
   * @param {import('http').IncomingMessage} req
   * @returns {Promise<string>}
   */
  async function readBody(req) {
    let size = 0;
    /** @type {Buffer[]} */
    const chunks = [];
    for await (const chunk of req) {
      const c = /** @type {Buffer} */ (chunk);
      size += c.length;
      if (size > MAX_BODY_BYTES) {
        // 超限：耗尽流再回 413，避免客户端收到 ECONNRESET 以外的困惑行为
        req.on('error', () => {});
        req.resume();
        throw Object.assign(new Error('PAYLOAD_TOO_LARGE'), { code: 'EBODYTOOLARGE' });
      }
      chunks.push(c);
    }
    return Buffer.concat(chunks).toString('utf8');
  }

  /**
   * @param {import('http').IncomingMessage} req
   * @param {import('http').ServerResponse} res
   */
  async function route(req, res) {
    const url = new URL(req.url || '/', 'http://127.0.0.1');
    if (url.pathname !== MCP_PATH) return json(res, 404, { error: 'not found' });
    if (req.method !== 'POST') {
      res.setHeader('Allow', 'POST');
      return json(res, 405, { error: 'method not allowed' });
    }

    const authz = req.headers['authorization'] || '';
    const m = authz.match(/^Bearer\s+(.+)$/i);
    if (!m || !token || !safeEqual(m[1], token)) {
      return json(res, 401, { error: 'unauthorized' });
    }

    const origin = req.headers.origin;
    if (origin && !LOCAL_ORIGIN_RE.test(origin)) {
      return json(res, 403, { error: 'forbidden origin' });
    }

    // 速率限制放在鉴权之后、正文解析之后：未过鉴权的请求一律 401/403 且不消耗令牌，
    // 批量请求按数组长度扣（见下方）。这里不再预扣 1，否则一批 N 条只花 1 个令牌。

    let raw;
    try {
      raw = await readBody(req);
    } catch (e) {
      const code = e && typeof e === 'object' ? /** @type {{ code?: string }} */ (e).code : undefined;
      if (code === 'EBODYTOOLARGE') return json(res, 413, { error: 'payload too large' });
      return json(res, 400, { jsonrpc: '2.0', id: null, error: { code: -32700, message: 'parse error' } });
    }

    /** @type {unknown} */
    let msg;
    try {
      msg = JSON.parse(raw);
    } catch (_e) {
      const take = bucket.tryTake(1);
      if (!take.ok) {
        const retryAfterSec = take.retryAfterSec || 1;
        if (onRejected) onRejected({ retryAfterSec });
        res.setHeader('Retry-After', String(retryAfterSec));
        return json(res, 429, { error: 'rate_limited' });
      }
      return json(res, 400, { jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } });
    }

    if (Array.isArray(msg) && msg.length > MAX_BATCH) {
      return json(res, 200, {
        jsonrpc: '2.0',
        id: null,
        error: { code: -32600, message: `batch exceeds ${MAX_BATCH}` },
      });
    }

    // 批量按条数扣令牌；不够则整批 429，不执行其中任何一条。
    const cost = Array.isArray(msg) ? Math.max(1, msg.length) : 1;
    const take = bucket.tryTake(cost);
    if (!take.ok) {
      const retryAfterSec = take.retryAfterSec || 1;
      if (onRejected) onRejected({ retryAfterSec });
      res.setHeader('Retry-After', String(retryAfterSec));
      return json(res, 429, { error: 'rate_limited' });
    }

    try {
      if (Array.isArray(msg)) {
        const responses = (await Promise.all(msg.map(handleMessage))).filter(r => r !== null);
        if (!responses.length) { res.writeHead(202); return res.end(); }
        return json(res, 200, responses);
      }
      const r = await handleMessage(msg);
      if (r === null) { res.writeHead(202); return res.end(); }
      return json(res, 200, r);
    } catch (e) {
      return json(res, 500, { jsonrpc: '2.0', id: null, error: { code: -32603, message: e instanceof Error ? e.message : 'internal error' } });
    }
  }

  return {
    start(port) {
      if (server) return Promise.resolve({ port: boundPort });
      return new Promise((resolve, reject) => {
        server = http.createServer((req, res) => {
          route(req, res).catch(e => {
            try { json(res, 500, { error: String((e instanceof Error && e.message) || e) }); } catch (_e) { /* 已应答 */ }
          });
        });
        server.on('error', reject);
        server.listen(port, '127.0.0.1', () => {
          const addr = server && server.address();
          boundPort = addr && typeof addr === 'object' ? addr.port : 0;
          resolve({ port: boundPort });
        });
      });
    },
    stop() {
      if (!server) return Promise.resolve();
      const s = server;
      server = null;
      boundPort = 0;
      return new Promise((resolve) => {
        if (s.closeAllConnections) s.closeAllConnections(); // keep-alive 连接不等自然超时
        s.close(() => resolve());
      });
    },
    get listening() { return !!server; },
    get port() { return boundPort; },
  };
}

module.exports = { createMcpServer, MCP_PATH, MAX_BODY_BYTES, LOCAL_ORIGIN_RE, DEFAULT_RATE_LIMIT, MAX_BATCH, createTokenBucket };
