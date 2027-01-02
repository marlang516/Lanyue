/**
 * WebDAV 快照客户端 — 云同步的传输层
 *
 * 快照 = export-all-data 同构的 JSON 文件，URL 直接指向该文件
 * （如 https://nas/dav/musicdl.json），一次同步 = GET 拉取 + PUT 回写。
 *
 * 并发控制用条件 PUT 而非 WebDAV LOCK：已有快照时带 GET 拿到的 If-Match
 * ETag；首次创建时带 If-None-Match: *，避免两个首次同步互相覆盖。
 * 412 表示远端已被其它设备写过 → 上层重拉重并再推一次；服务器不返回
 * ETag 时，更新既有快照退化为无条件 PUT（最后写入者赢）。
 *
 * transport 可注入（默认 node http/https），单测全部走假 transport。
 *
 * ── 2026-09 审计 P1 加固 ─────────────────────────────────
 *  1. 响应体上限：原先把响应整段 Buffer.concat 后才解析，恶意/异常服务
 *     只要持续吐字节就能吃光主进程内存（主进程即 UI 线程，等于整机卡死）。
 *  2. 明文凭据门禁：Basic Auth 走 http 时密码是 base64 明文（可被同网段
 *     嗅探）。现在默认拒绝在**非本机** http 上发送凭据，需用户在设置页
 *     显式勾选「允许不安全连接」才放行；本机回环地址不受限（不出本机）。
 */

const http = require('node:http');
const https = require('node:https');
const { resolveUserEndpointSafe, isForbiddenEndpointIP, isLoopbackHost, makePinnedLookup } = require('./urlGuard');

const REQUEST_TIMEOUT_MS = 15000;

/**
 * @typedef {{
 *   url: string,
 *   user?: string,
 *   pass?: string,
 *   allowInsecure?: boolean,
 * }} WebdavConfig
 * @typedef {{
 *   method: string,
 *   url: string,
 *   headers: Record<string, string>,
 *   body?: string,
 * }} TransportRequest
 * @typedef {{
 *   status: number,
 *   headers: Record<string, string | undefined>,
 *   body: string,
 * }} TransportResponse
 * @typedef {(req: TransportRequest) => Promise<TransportResponse>} Transport
 */

/**
 * 响应体上限（字节）。快照是歌单/模板/历史的 JSON，正常规模在百 KB 量级，
 * 16MB 已留两个数量级余量。超限即断流报错，不做「截断后照样解析」——
 * 半截 JSON 解析失败的错误信息会掩盖真正的病因（服务端在灌垃圾）。
 */
const MAX_RESPONSE_BYTES = 16 * 1024 * 1024;

/** 错误码：在非本机 http 上拒绝发送凭据（上层可据此提示用户去勾选授权） */
const ERR_INSECURE_CREDENTIALS = 'INSECURE_CREDENTIALS';
/** 错误码：响应体超过上限 */
const ERR_RESPONSE_TOO_LARGE = 'RESPONSE_TOO_LARGE';
/** 错误码：目标为元数据/链路本地/保留地址等端点策略禁止的地址 */
const ERR_ENDPOINT_FORBIDDEN = 'ENDPOINT_FORBIDDEN';

/**
 * 校验同步 URL。
 *
 * @param {string} url
 * @param {{credentials?: boolean, allowInsecure?: boolean}} [opts]
 *   credentials: 本次请求是否会携带 Authorization（有用户名即算）；
 *   allowInsecure: 用户在设置页显式授权「允许明文 http 发送凭据」。
 */
function _assertHttpUrl(url, opts = {}) {
  if (!url || typeof url !== 'string') {
    throw new Error('缺少同步 URL（需在设置中填写完整的 WebDAV 文件地址）');
  }
  let u;
  try {
    u = new URL(url);
  } catch (_e) {
    throw new Error(`同步 URL 不是合法地址: ${url.slice(0, 80)}`);
  }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') {
    throw new Error(`同步 URL 仅支持 http(s):// 协议: ${u.protocol}`);
  }
  // 账号密码只走加密的专用字段，不允许嵌在 URL 里（会进日志 / 错误信息 / 代理）
  if (u.username || u.password) {
    throw new Error('同步地址不能包含 user:pass@ 用户信息，请把账号/密码填到专用字段');
  }
  // 元数据 / 链路本地 / 保留段永远不是合法的用户存储服务器（即使 allowInsecure 也不放行）
  if (isForbiddenEndpointIP(u.hostname)) {
    throw Object.assign(
      new Error(`同步地址指向元数据/链路本地/保留地址，不允许作为 WebDAV 服务器: ${u.hostname}`),
      { code: ERR_ENDPOINT_FORBIDDEN },
    );
  }
  if (opts.credentials && u.protocol === 'http:' && !isLoopbackHost(u.hostname) && !opts.allowInsecure) {
    throw Object.assign(
      new Error(
        '同步地址是明文 http，密码会以可被嗅探的形式经过网络。'
        + '请改用 https，或在设置中显式允许不安全连接',
      ),
      { code: ERR_INSECURE_CREDENTIALS },
    );
  }
  return u;
}

/** 本次请求是否会带 Authorization：有用户名即会（见 _authHeaders） */
/** @param {WebdavConfig | null | undefined} cfg @returns {boolean} */
function _hasCredentials(cfg) {
  return !!(cfg && cfg.user);
}

/** @param {TransportRequest} req @returns {Promise<TransportResponse>} */
async function defaultTransport({ method, url, headers, body }) {
  // 语法 / 协议 / userinfo / 字面量元数据 IP 快检（明文凭据闸在 fetch/push 入口带 opts 跑）
  _assertHttpUrl(url);
  // SSRF / DNS rebinding 闸：WebDAV 允许局域网 NAS 与回环，但云元数据 / 链路本地 /
  // 保留段不是合法同步服务器；解析出的 IP 钉进 lookup，校验与连接用同一批地址。
  const guard = await resolveUserEndpointSafe(url);
  if (!guard.ok) {
    throw Object.assign(new Error(guard.reason || '同步地址被安全策略拒绝'), {
      code: ERR_ENDPOINT_FORBIDDEN,
      ssrfBlocked: true,
    });
  }
  const u = guard.url;
  if (!u) throw new Error('同步地址无法解析');
  const pinnedIps = guard.ips;
  return new Promise((resolve, reject) => {
    const mod = u.protocol === 'https:' ? https : http;
    /** @type {Record<string, string>} */
    const finalHeaders = { ...headers };
    if (body != null && finalHeaders['Content-Length'] == null) {
      finalHeaders['Content-Length'] = String(Buffer.byteLength(body));
    }
    /** @type {import('http').RequestOptions & { lookup?: unknown }} */
    const reqOptions = {
      hostname: u.hostname,
      port: u.port || (u.protocol === 'https:' ? 443 : 80),
      path: u.pathname + u.search,
      method,
      headers: finalHeaders,
    };
    // 闭合「校验 → 连接」之间的 DNS rebinding：连接固定用闸口解析出的 IP，Host/SNI 仍是原域名
    if (pinnedIps && pinnedIps.length) reqOptions.lookup = makePinnedLookup(pinnedIps);
    const req = mod.request(reqOptions, (res) => {
      // 声明长度就已超限 → 连字节都不收
      const declared = Number(res.headers['content-length']);
      if (Number.isFinite(declared) && declared > MAX_RESPONSE_BYTES) {
        res.destroy();
        reject(Object.assign(
          new Error(`WebDAV 响应过大（声明 ${declared} 字节，上限 ${MAX_RESPONSE_BYTES}）`),
          { code: ERR_RESPONSE_TOO_LARGE },
        ));
        return;
      }
      /** @type {Buffer[]} */
      const chunks = [];
      let total = 0;
      let aborted = false;
      res.on('data', (c) => {
        if (aborted) return;
        total += c.length;
        if (total > MAX_RESPONSE_BYTES) {
          // 未声明长度 / 声明长度说谎 → 边收边数，超限立刻断流
          aborted = true;
          res.destroy();
          reject(Object.assign(
            new Error(`WebDAV 响应超过上限 ${MAX_RESPONSE_BYTES} 字节，已中止`),
            { code: ERR_RESPONSE_TOO_LARGE },
          ));
          return;
        }
        chunks.push(c);
      });
      res.on('end', () => {
        if (aborted) return;
        resolve({
          status: res.statusCode || 0,
          headers: /** @type {Record<string, string | undefined>} */ (res.headers),
          body: Buffer.concat(chunks).toString('utf8'),
        });
      });
      res.on('error', (e) => { if (!aborted) reject(e); });
    });
    req.setTimeout(REQUEST_TIMEOUT_MS, () => req.destroy(new Error('WebDAV 请求超时')));
    req.on('error', reject);
    if (body != null) req.write(body);
    req.end();
  });
}

/** @param {WebdavConfig | null | undefined} cfg @returns {Record<string, string>} */
function _authHeaders(cfg) {
  /** @type {Record<string, string>} */
  const headers = { Accept: 'application/json' };
  if (cfg && cfg.user) {
    const raw = `${cfg.user}:${cfg.pass || ''}`;
    headers.Authorization = `Basic ${Buffer.from(raw, 'utf8').toString('base64')}`;
  }
  return headers;
}

/**
 * 拉取远端快照
 * @param {WebdavConfig | null | undefined} cfg
 * @param {{ transport?: Transport }} [opts]
 * @returns {Promise<{exists:false} | {exists:true, etag:string|null, snapshot:Record<string, unknown>}>}
 */
async function fetchSnapshot(cfg, opts = {}) {
  const transport = opts.transport || defaultTransport;
  if (!cfg || !cfg.url) throw new Error('缺少同步 URL（需在设置中填写完整的 WebDAV 文件地址）');
  _assertHttpUrl(cfg.url, {
    credentials: _hasCredentials(cfg),
    allowInsecure: !!(cfg && cfg.allowInsecure),
  });
  const res = await transport({
    method: 'GET', url: cfg.url, headers: _authHeaders(cfg),
  });
  if (res.status === 404) return { exists: false };
  if (res.status < 200 || res.status > 299) {
    throw Object.assign(new Error(`WebDAV 读取失败（HTTP ${res.status}）`), { status: res.status });
  }
  // 注入型 transport（单测）也要受同一上限约束，别让上限只活在默认实现里
  if (typeof res.body === 'string' && Buffer.byteLength(res.body, 'utf8') > MAX_RESPONSE_BYTES) {
    throw Object.assign(
      new Error(`WebDAV 响应超过上限 ${MAX_RESPONSE_BYTES} 字节，已拒绝解析`),
      { code: ERR_RESPONSE_TOO_LARGE },
    );
  }
  let snapshot;
  try {
    snapshot = JSON.parse(res.body);
  } catch (_e) {
    throw new Error('远端快照 JSON 解析失败：文件可能不是本应用的备份');
  }
  return { exists: true, etag: res.headers.etag || null, snapshot };
}

/**
 * 回写远端快照
 * @param {WebdavConfig | null | undefined} cfg
 * @param {unknown} snapshot
 * @param {{ transport?: Transport, etag?: string|null, ifNoneMatch?: string|boolean }} [opts]
 * @returns {Promise<{ok:true} | {ok:false, conflict:true}>}
 */
async function pushSnapshot(cfg, snapshot, opts = {}) {
  const transport = opts.transport || defaultTransport;
  if (!cfg || !cfg.url) throw new Error('缺少同步 URL（需在设置中填写完整的 WebDAV 文件地址）');
  _assertHttpUrl(cfg.url, {
    credentials: _hasCredentials(cfg),
    allowInsecure: !!(cfg && cfg.allowInsecure),
  });
  /** @type {Record<string, string>} */
  const headers = { ..._authHeaders(cfg), 'Content-Type': 'application/json' };
  if (opts.etag) headers['If-Match'] = opts.etag;
  else if (opts.ifNoneMatch) headers['If-None-Match'] = '*';
  const res = await transport({
    method: 'PUT', url: cfg.url, headers, body: JSON.stringify(snapshot),
  });
  if (res.status >= 200 && res.status <= 299) return { ok: true };
  if (res.status === 412) return { ok: false, conflict: true };
  throw Object.assign(new Error(`WebDAV 写入失败（HTTP ${res.status}）`), { status: res.status });
}

module.exports = {
  fetchSnapshot,
  pushSnapshot,
  defaultTransport,
  MAX_RESPONSE_BYTES,
  ERR_INSECURE_CREDENTIALS,
  ERR_RESPONSE_TOO_LARGE,
  ERR_ENDPOINT_FORBIDDEN,
};
