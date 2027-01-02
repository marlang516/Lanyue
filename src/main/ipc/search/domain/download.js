/**
 * 搜索域 domain —— 下载 URL / 源探测业务编排
 * 纯业务逻辑，不依赖 electron、context.getCtx()、safeSend。
 */

/**
 * 获取歌曲下载 URL。
 * @param {{ api: { getDownloadUrl: Function }, id: string, source: string, quality?: string }} deps
 *   id 歌曲 id；source 平台来源；quality 音质
 * @returns {Promise<{url: string|null, ext: string|null, error: string|null}>}
 */
async function getDownloadUrl({ api, id, source, quality }) {
  if (!id || !source) {
    return { url: null, ext: null, error: '歌曲 id 和平台不能为空' };
  }
  try {
    const result = await api.getDownloadUrl(id, source, quality);
    return { url: result.url || null, ext: result.ext || null, error: null };
  } catch (e) {
    return { url: null, ext: null, error: (e instanceof Error && e.message) || '获取下载 URL 失败' };
  }
}

const { createLimiter } = require('../../../../utils/concurrencyGate');

const PROBE_KEYWORD = '周杰伦 晴天';
const PROBE_TIMEOUT_MS = 8000;
const PROBE_CONCURRENCY = 4;

/**
 * 单次探测调用加超时与取消竞速：超时/取消都解析成 { error }，
 * 让探测循环能在取消时立刻收尾（注入的 api 不接受 AbortSignal）。
 */
/**
 * @typedef {{songs?: Array<{id: string}>, url?: string|null, error?: unknown, code?: unknown}} RaceResult
 */

/**
 * @param {Promise<RaceResult>} promise
 * @param {{ timeoutMs: number, signal?: AbortSignal }} opts
 * @returns {Promise<RaceResult>}
 */
function raceProbe(promise, { timeoutMs, signal }) {
  return new Promise((resolve, reject) => {
    let settled = false;
    /** @param {(value: RaceResult) => void} settle @param {RaceResult} value */
    const finish = (settle, value) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (signal) signal.removeEventListener('abort', onAbort);
      settle(value);
    };
    const onAbort = () => finish(resolve, { error: 'cancelled' });
    const timer = setTimeout(() => finish(resolve, { error: 'timeout' }), timeoutMs);
    if (signal) {
      if (signal.aborted) onAbort();
      else signal.addEventListener('abort', onAbort, { once: true });
    }
    Promise.resolve(promise).then(
      (v) => finish(resolve, v),
      (e) => finish(reject, e),
    );
  });
}

/**
 * 主动探测各源可用性：各源搜一首公共曲并尝试取流。
 * 搜索通=源可达；取流通=源健康。结果记入 sourceHealth 滑动窗口。
 * 返回形状与旧 IPC handler 完全一致：{ probes, health }，probes 顺序与源清单一致。
 * 并行探测受 concurrency 上限约束；signal 取消后不再启动新源，也不再记录未完成源。
 *
 * @param {{ api: { getProbeSources?: Function, searchMusic: Function, getDownloadUrl: Function, recordProbeResult: Function, getSourceHealthMap: Function }, logger?: { warn?: Function, log?: Function }, signal?: AbortSignal, report?: (update: { done?: number, total?: number }) => void, concurrency?: number, timeoutMs?: number }} deps
 * @returns {Promise<{probes: Array<Record<string, unknown>>, health: Record<string, unknown>}>}
 */
async function probeSources({ api, signal, report, concurrency = PROBE_CONCURRENCY, timeoutMs = PROBE_TIMEOUT_MS }) {
  const PROBE_SOURCES = api.getProbeSources ? api.getProbeSources() : [];
  const limiter = createLimiter(concurrency);
  const results = new Array(PROBE_SOURCES.length);
  let done = 0;
  if (typeof report === 'function') report({ done: 0, total: PROBE_SOURCES.length });

  /**
   * @param {string} src
   * @param {number} index
   */
  const probeOne = async (src, index) => {
    let ok = false;
    let stage = 'search';
    let error = null;
    try {
      const r = await raceProbe(api.searchMusic(PROBE_KEYWORD, src, 1), { timeoutMs, signal });
      if (signal && signal.aborted) return null;
      const songs = (r && r.songs) || [];
      if (songs.length > 0) {
        stage = 'getUrl';
        const u = await raceProbe(api.getDownloadUrl(songs[0].id, src, 'standard'), { timeoutMs, signal });
        if (signal && signal.aborted) return null;
        ok = !!(u && u.url);
        if (!ok) error = (u && (u.error || u.code)) || 'no-url';
      } else {
        error = (r && r.error) || 'empty-result';
      }
    } catch (e) {
      if (signal && signal.aborted) return null;
      error = (e instanceof Error && e.message) || 'probe-error';
    }
    try {
      api.recordProbeResult(src, ok);
    } catch (_e) {
      // 记录失败不影响探测结果
    }
    results[index] = { source: src, ok, stage, error, latency: null };
    done += 1;
    if (typeof report === 'function') report({ done, total: PROBE_SOURCES.length });
    return results[index];
  };

  await Promise.all(PROBE_SOURCES.map((/** @type {string} */ src, /** @type {number} */ index) => limiter.run(async () => {
    if (signal && signal.aborted) return null;
    return probeOne(src, index);
  })));

  const probes = results.filter(Boolean);
  /** @type {Record<string, unknown>} */
  let health = {};
  try {
    health = /** @type {Record<string, unknown>} */ (api.getSourceHealthMap(PROBE_SOURCES));
  } catch (_e) {
    health = {};
  }
  return { probes, health };
}

module.exports = {
  getDownloadUrl,
  probeSources,
};
