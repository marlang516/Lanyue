/**
 * Scrobble 服务：Last.fm + ListenBrainz 的账号连接与上报。
 *
 * 所有出网都在主进程完成：
 *   - 渲染层只发「当前曲目事件」，永远看不到 API Secret / Session Key / Token；
 *   - 凭证经 prefs 的 SECRET_KEYS 通道走 safeStorage 加密落盘；
 *   - 未启用 / 未连接的提供方直接跳过，不产生网络请求。
 *
 * 依赖全部可注入（prefs / logger / fetchImpl），纯 Node 可测。
 */
'use strict';

const protocol = require('./protocol');

const PREF = {
  lastfmEnabled: 'lastfmEnabled',
  lastfmApiKey: 'lastfmApiKey',
  lastfmApiSecret: 'lastfmApiSecret',
  lastfmSessionKey: 'lastfmSessionKey',
  lastfmUsername: 'lastfmUsername',
  lastfmPendingToken: 'lastfmPendingToken',
  listenbrainzEnabled: 'listenbrainzEnabled',
  listenbrainzToken: 'listenbrainzToken',
  listenbrainzUsername: 'listenbrainzUsername',
  queue: 'scrobbleQueue',
};

/** 这些键不随备份导出（凭证 + 仅本机有意义的连接状态 + 离线重试队列） */
const NONPORTABLE_KEYS = Object.freeze(Object.values(PREF));

const HTTP_TIMEOUT_MS = 12000;
const QUEUE_MAX = 200;
const MAX_QUEUE_ATTEMPTS = 10;
const RETRY_BASE_MS = 60 * 1000;
const RETRY_MAX_MS = 6 * 60 * 60 * 1000;

/**
 * @typedef {Object} ScrobbleEvent
 * @property {string} type
 * @property {string} title
 * @property {string} artist
 * @property {string} album
 * @property {string} albumArtist
 * @property {number} duration
 * @property {number} timestamp
 */

/**
 * @typedef {Object} QueueItem
 * @property {string} id
 * @property {string} provider
 * @property {ScrobbleEvent} event
 * @property {number} attempts
 * @property {number} retryAt
 * @property {number} addedAt
 */

/** @param {string} code @param {unknown} [detail] */
function scrobbleError(code, detail) {
  /** @type {Error & { code?: string, detail?: unknown }} */
  const e = new Error(code);
  e.code = code;
  e.detail = detail === undefined ? null : detail;
  return e;
}

/**
 * @param {unknown} e
 * @returns {Record<string, unknown>}
 */
function errorReply(e) {
  const err = /** @type {{code?: string, detail?: unknown}} */ (e || {});
  const code = err.code ? String(err.code) : 'ERROR';
  const detail = err.detail ? err.detail : null;
  /** @type {Record<string, unknown>} */
  const out = { ok: false, error: code };
  if (detail) out.detail = detail;
  return out;
}

/**
 * @param {unknown} e
 * @returns {string|undefined}
 */
function codeOrMessage(e) {
  const err = /** @type {{code?: string, message?: string}} */ (e || {});
  return err.code || err.message;
}

/**
 * @param {{ prefs: import('../../utils/prefs'), logger?: { warn: Function }, fetchImpl?: Function, version?: string, now?: () => number }} deps
 */
function createScrobbleService(deps) {
  const { prefs, logger, version } = deps;
  const log = logger || { warn: () => {} };
  const fetchImpl = deps.fetchImpl || (typeof fetch === 'function' ? fetch : null);
  const userAgent = version ? `Lanyue/${version}` : 'Lanyue';
  const nowFn = typeof deps.now === 'function' ? deps.now : () => Date.now();
  const nowMs = () => Number(nowFn());
  let queueSeq = 0;
  /** @type {Promise<{sent: number, remaining: number}>|null} */
  let flushPromise = null;

  /** @param {number} attempts */
  function retryDelay(attempts) {
    return Math.min(RETRY_MAX_MS, RETRY_BASE_MS * Math.pow(2, Math.max(0, attempts - 1)));
  }

  /** @returns {QueueItem[]} */
  function readQueue() {
    const raw = prefs.get(PREF.queue);
    if (!Array.isArray(raw)) return [];
    return /** @type {QueueItem[]} */ (raw.filter((item) => item && typeof item === 'object'
      && (item.provider === 'lastfm' || item.provider === 'listenbrainz')
      && item.event && typeof item.event === 'object'));
  }

  /** @param {QueueItem[]} list */
  function writeQueue(list) {
    prefs.set(PREF.queue, list.slice(-QUEUE_MAX));
  }

  /** @param {string} provider */
  function providerActive(provider) {
    if (provider === 'lastfm') {
      return prefs.get(PREF.lastfmEnabled) === true && prefs.hasSecret(PREF.lastfmSessionKey);
    }
    return prefs.get(PREF.listenbrainzEnabled) === true && prefs.hasSecret(PREF.listenbrainzToken);
  }

  /**
   * @param {string} provider
   * @param {ScrobbleEvent} event
   */
  function enqueueScrobble(provider, event) {
    const list = readQueue();
    const dup = list.some((i) => i.provider === provider
      && i.event.timestamp === event.timestamp
      && i.event.title === event.title
      && i.event.artist === event.artist);
    if (dup) return;
    const attempts = 1;
    list.push({
      id: `${nowMs()}-${++queueSeq}`,
      provider,
      event: { ...event, type: 'scrobble' },
      attempts,
      retryAt: nowMs() + retryDelay(attempts),
      addedAt: nowMs(),
    });
    while (list.length > QUEUE_MAX) list.shift();
    writeQueue(list);
  }

  /** @param {string} provider */
  function dropQueued(provider) {
    const list = readQueue();
    const next = provider ? list.filter((i) => i.provider !== provider) : [];
    if (next.length !== list.length) writeQueue(next);
  }

  /**
   * @param {string} url
   * @param {RequestInit} init
   * @returns {Promise<{ok: boolean, status: number, data: unknown}>}
   */
  async function requestJson(url, init) {
    const f = deps.fetchImpl || fetchImpl;
    if (typeof f !== 'function') throw scrobbleError('HTTP_ERROR', 'fetch unavailable');
    /** @type {RequestInit & { signal?: unknown }} */
    const opts = { ...init, headers: { 'User-Agent': userAgent, ...(init.headers || {}) } };
    if (typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function') {
      opts.signal = AbortSignal.timeout(HTTP_TIMEOUT_MS);
    }
    let res;
    try {
      res = await f(url, opts);
    } catch (e) {
      throw scrobbleError('HTTP_ERROR', e instanceof Error && e.message ? String(e.message) : 'network');
    }
    let data = null;
    try { data = await res.json(); } catch (_e) { data = null; }
    return { ok: !!res.ok, status: Number(res.status) || 0, data };
  }

  /** @param {string} key */
  function readPlain(key) {
    const v = prefs.get(key);
    return typeof v === 'string' ? v : '';
  }

  function readLastfmCredentials() {
    return {
      apiKey: readPlain(PREF.lastfmApiKey).trim(),
      apiSecret: readPlain(PREF.lastfmApiSecret),
    };
  }

  function readLastfmSessionKey() {
    return readPlain(PREF.lastfmSessionKey);
  }

  function readListenbrainzToken() {
    return readPlain(PREF.listenbrainzToken).trim();
  }

  /**
   * 调用 Last.fm Web API（POST 表单 + api_sig）。
   * @param {string} method
   * @param {Record<string, string|number>} params
   * @param {{needsSession?: boolean}} [opts]
   * @returns {Promise<Record<string, unknown>>}
   */
  async function lastfmCall(method, params, { needsSession = false } = {}) {
    const { apiKey, apiSecret } = readLastfmCredentials();
    if (!apiKey || !apiSecret) throw scrobbleError('LASTFM_NOT_CONFIGURED');
    const sessionKey = needsSession ? readLastfmSessionKey() : '';
    if (needsSession && !sessionKey) throw scrobbleError('LASTFM_NOT_CONNECTED');
    const signed = protocol.lastfmSignedParams(method, params, { apiKey, apiSecret, sessionKey });
    const body = new URLSearchParams(signed);
    const res = await requestJson(protocol.LASTFM_ENDPOINT, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: body.toString(),
    });
    const data = /** @type {Record<string, unknown>} */ (res.data && typeof res.data === 'object' ? res.data : {});
    // Last.fm 错误体：{ error: 6, message: '...' }；HTTP 状态码不总是可靠
    if (data.error !== undefined) {
      throw scrobbleError('LASTFM_API_ERROR', {
        apiError: Number(data.error) || 0,
        message: typeof data.message === 'string' ? data.message : '',
      });
    }
    if (!res.ok) throw scrobbleError('HTTP_ERROR', res.status);
    return data;
  }

  /**
   * 调用 ListenBrainz API（Authorization: Token）。
   * @param {string} url
   * @param {RequestInit} init
   * @param {string} token
   */
  async function listenbrainzCall(url, init, token) {
    if (!token) throw scrobbleError('LISTENBRAINZ_NOT_CONNECTED');
    const res = await requestJson(url, {
      ...init,
      headers: {
        Authorization: `Token ${token}`,
        ...(init && init.headers ? init.headers : {}),
      },
    });
    return res;
  }

  function status() {
    return {
      queuePending: readQueue().length,
      lastfm: {
        enabled: prefs.get(PREF.lastfmEnabled) === true,
        apiKeySet: !!readLastfmCredentials().apiKey,
        apiSecretSet: prefs.hasSecret(PREF.lastfmApiSecret),
        connected: prefs.hasSecret(PREF.lastfmSessionKey),
        username: readPlain(PREF.lastfmUsername),
        pendingAuth: !!readPlain(PREF.lastfmPendingToken),
      },
      listenbrainz: {
        enabled: prefs.get(PREF.listenbrainzEnabled) === true,
        connected: prefs.hasSecret(PREF.listenbrainzToken),
        username: readPlain(PREF.listenbrainzUsername),
      },
    };
  }

  /**
   * 保存开关与非敏感凭据。空字符串表示「保持已保存的值不变」。
   * @param {Record<string, unknown>} cfg
   */
  function saveConfig(cfg) {
    const raw = cfg && typeof cfg === 'object' ? cfg : {};
    if (typeof raw.lastfmEnabled === 'boolean') {
      prefs.set(PREF.lastfmEnabled, raw.lastfmEnabled);
      if (!raw.lastfmEnabled) dropQueued('lastfm');
    }
    if (typeof raw.listenbrainzEnabled === 'boolean') {
      prefs.set(PREF.listenbrainzEnabled, raw.listenbrainzEnabled);
      if (!raw.listenbrainzEnabled) dropQueued('listenbrainz');
    }

    const newKey = typeof raw.lastfmApiKey === 'string' ? raw.lastfmApiKey.trim() : '';
    if (newKey && newKey !== readPlain(PREF.lastfmApiKey).trim()) {
      prefs.set(PREF.lastfmApiKey, newKey);
      // 换了 API 应用等于换了客户端凭据，旧会话/待确认授权一律作废
      prefs.set(PREF.lastfmSessionKey, null);
      prefs.set(PREF.lastfmUsername, null);
      prefs.set(PREF.lastfmPendingToken, null);
    }

    const newSecret = typeof raw.lastfmApiSecret === 'string' ? raw.lastfmApiSecret.trim() : '';
    if (newSecret && newSecret !== readPlain(PREF.lastfmApiSecret)) {
      const saved = prefs.set(PREF.lastfmApiSecret, newSecret);
      if (saved === false) {
        return { ok: false, error: 'SECRET_STORAGE_UNAVAILABLE', status: status() };
      }
      prefs.set(PREF.lastfmSessionKey, null);
      prefs.set(PREF.lastfmUsername, null);
      prefs.set(PREF.lastfmPendingToken, null);
    }

    return { ok: true, status: status() };
  }

  async function lastfmAuthStart() {
    try {
      const { apiKey, apiSecret } = readLastfmCredentials();
      if (!apiKey || !apiSecret) throw scrobbleError('LASTFM_NOT_CONFIGURED');
      const data = await lastfmCall('auth.getToken', {});
      const token = typeof data.token === 'string' ? data.token.trim() : '';
      if (!token) throw scrobbleError('LASTFM_API_ERROR', { message: 'missing token' });
      prefs.set(PREF.lastfmPendingToken, token);
      return { ok: true, url: protocol.buildLastfmAuthUrl(apiKey, token) };
    } catch (e) {
      log.warn('[scrobble] Last.fm 授权发起失败:', codeOrMessage(e));
      return errorReply(e);
    }
  }

  async function lastfmAuthFinish() {
    try {
      const token = readPlain(PREF.lastfmPendingToken).trim();
      if (!token) throw scrobbleError('NO_PENDING_AUTH');
      const data = await lastfmCall('auth.getSession', { token });
      const session = /** @type {{key?: unknown, name?: unknown}} */ (data && data.session && typeof data.session === 'object' ? data.session : {});
      const sessionKey = typeof session.key === 'string' ? session.key.trim() : '';
      if (!sessionKey) throw scrobbleError('LASTFM_API_ERROR', { message: 'missing session' });
      if (prefs.set(PREF.lastfmSessionKey, sessionKey) === false) {
        throw scrobbleError('SECRET_STORAGE_UNAVAILABLE');
      }
      prefs.set(PREF.lastfmUsername, typeof session.name === 'string' ? session.name : '');
      prefs.set(PREF.lastfmPendingToken, null);
      return { ok: true, username: typeof session.name === 'string' ? session.name : '', status: status() };
    } catch (e) {
      log.warn('[scrobble] Last.fm 授权完成失败:', codeOrMessage(e));
      return errorReply(e);
    }
  }

  function lastfmDisconnect() {
    prefs.set(PREF.lastfmSessionKey, null);
    prefs.set(PREF.lastfmUsername, null);
    prefs.set(PREF.lastfmPendingToken, null);
    dropQueued('lastfm');
    return { ok: true, status: status() };
  }

  /** @param {unknown} rawToken */
  async function listenbrainzConnect(rawToken) {
    try {
      const token = typeof rawToken === 'string' ? rawToken.trim() : '';
      if (!token) throw scrobbleError('LISTENBRAINZ_INVALID_TOKEN');
      const res = await listenbrainzCall(`${protocol.LISTENBRAINZ_BASE}/1/validate-token`, { method: 'GET' }, token);
      const data = /** @type {{valid?: unknown, user_name?: unknown}} */ (res.data && typeof res.data === 'object' ? res.data : {});
      if (!res.ok || data.valid !== true) throw scrobbleError('LISTENBRAINZ_INVALID_TOKEN');
      if (prefs.set(PREF.listenbrainzToken, token) === false) {
        throw scrobbleError('SECRET_STORAGE_UNAVAILABLE');
      }
      const username = typeof data.user_name === 'string' ? data.user_name : '';
      prefs.set(PREF.listenbrainzUsername, username);
      return { ok: true, username, status: status() };
    } catch (e) {
      log.warn('[scrobble] ListenBrainz 连接失败:', codeOrMessage(e));
      return errorReply(e);
    }
  }

  function listenbrainzDisconnect() {
    prefs.set(PREF.listenbrainzToken, null);
    prefs.set(PREF.listenbrainzUsername, null);
    dropQueued('listenbrainz');
    return { ok: true, status: status() };
  }

  /** @param {ScrobbleEvent} event */
  async function lastfmReport(event) {
    const method = event.type === 'scrobble' ? 'track.scrobble' : 'track.updateNowPlaying';
    await lastfmCall(method, protocol.lastfmTrackParams(event), { needsSession: true });
  }

  /** @param {ScrobbleEvent} event */
  async function listenbrainzReport(event) {
    const token = readListenbrainzToken();
    const body = JSON.stringify(protocol.listenbrainzPayload(event, { version }));
    const res = await listenbrainzCall(
      `${protocol.LISTENBRAINZ_BASE}/1/submit-listens`,
      { method: 'POST', headers: { 'Content-Type': 'application/json' }, body },
      token,
    );
    if (!res.ok) throw scrobbleError('HTTP_ERROR', res.status);
  }

  /**
   * @param {string} provider
   * @param {ScrobbleEvent} event
   */
  function reportFor(provider, event) {
    return provider === 'lastfm' ? lastfmReport(event) : listenbrainzReport(event);
  }

  /**
   * @param {string} provider
   * @param {ScrobbleEvent} event
   * @param {{queueOnFail: boolean}} opts
   */
  async function sendScrobble(provider, event, { queueOnFail }) {
    try {
      await reportFor(provider, event);
      return { provider, ok: true };
    } catch (e) {
      log.warn(`[scrobble] ${provider} 上报失败:`, codeOrMessage(e));
      if (queueOnFail && providerActive(provider)) enqueueScrobble(provider, event);
      const err = /** @type {{code?: string, detail?: unknown}} */ (e || {});
      return { provider, ok: false, error: err.code || 'ERROR', detail: err.detail || null };
    }
  }

  /**
   * 重放持久化的离线队列。默认只发到期的条目；force=true 时忽略退避时间。
   * 每条独立成功/失败：成功即删，失败指数退避，超过上限放弃。
   */
  /** @param {{force?: boolean}} [opts] */
  async function flushQueue({ force = false } = {}) {
    if (flushPromise) return flushPromise;
    flushPromise = (async () => {
      const snapshot = readQueue();
      let sent = 0;
      for (const item of snapshot) {
        if (!providerActive(item.provider)) {
          writeQueue(readQueue().filter((i) => i.id !== item.id));
          continue;
        }
        if (!force && Number(item.retryAt) > nowMs()) continue;
        try {
          await reportFor(item.provider, item.event);
          sent++;
          writeQueue(readQueue().filter((i) => i.id !== item.id));
        } catch (e) {
          log.warn(`[scrobble] 离线重试失败 (${item.provider}):`, codeOrMessage(e));
          const latest = readQueue();
          const idx = latest.findIndex((i) => i.id === item.id);
          if (idx >= 0) {
            const attempts = (Number(latest[idx].attempts) || 0) + 1;
            if (attempts >= MAX_QUEUE_ATTEMPTS) {
              log.warn('[scrobble] 离线队列重试次数耗尽，放弃一条记录:', item.provider);
              latest.splice(idx, 1);
            } else {
              latest[idx] = { ...latest[idx], attempts, retryAt: nowMs() + retryDelay(attempts) };
            }
            writeQueue(latest);
          }
        }
      }
      return { sent, remaining: readQueue().length };
    })().finally(() => { flushPromise = null; });
    return flushPromise;
  }

  /**
   * 上报一个曲目事件到所有已启用且已连接的提供方。
   * @param {unknown} raw
   */
  async function track(raw) {
    const event = protocol.normalizeTrackEvent(raw);
    if (!event) return { ok: false, error: 'INVALID_TRACK' };

    const isScrobble = event.type === 'scrobble';
    /** @type {Array<Promise<{ provider: string, ok: boolean, error?: string, detail?: unknown }>>} */
    const jobs = [];
    for (const provider of ['lastfm', 'listenbrainz']) {
      if (!providerActive(provider)) continue;
      jobs.push(sendScrobble(provider, event, { queueOnFail: isScrobble }));
    }

    const results = await Promise.all(jobs);
    if (isScrobble) void flushQueue().catch(() => {});
    return { ok: results.every((r) => r.ok), results, pending: readQueue().length };
  }

  return {
    status,
    saveConfig,
    lastfmAuthStart,
    lastfmAuthFinish,
    lastfmDisconnect,
    listenbrainzConnect,
    listenbrainzDisconnect,
    flushQueue,
    track,
  };
}

module.exports = { createScrobbleService, PREF, NONPORTABLE_KEYS, scrobbleError, errorReply };
