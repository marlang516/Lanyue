/**
 * 已启用的 LX 音源注册表 + 同平台取流兜底
 *
 * LX 音源只提供「某个平台歌曲 → 直链」的解析能力（musicUrl），没有搜索能力。
 * 它因此不注册进 pluginRegistry（那是搜索/换源候选的源清单），而是作为
 * 内置平台取流的同平台兜底：内置平台（netease/qq/kuwo/kugou/migu）取流失败时，
 * 并发请求所有声明支持该平台/音质的 LX 音源，第一个返回合法直链者胜出。
 */

'use strict';

const logger = require('../../utils/logger');
const { buildLxMusicInfo, pickLxQuality } = require('./lxCompat');

const RESOLVE_DEADLINE_MS = 15000;

/**
 * @typedef {Object} LxRuntime
 * @property {string} id
 * @property {string} name
 * @property {Record<string, {qualitys?: string[]}>} [platforms]
 * @property {(platform: string, quality: string, info: unknown) => Promise<string>} resolveUrl
 * @property {() => void} [destroy]
 */

/** @type {Map<string, LxRuntime>} runtime id → lx runtime */
const _providers = new Map();

/**
 * 注册一个已启用的 LX 音源运行时。
 * @param {LxRuntime} runtime buildLxRuntime 返回的 runtime
 */
function registerLxProvider(runtime) {
  if (!runtime || typeof runtime.resolveUrl !== 'function') return false;
  _providers.set(runtime.id, runtime);
  return true;
}

/**
 * 注销 LX 音源（停用/删除/重载）。
 * @param {string} id
 */
function unregisterLxProvider(id) {
  const rt = _providers.get(id);
  if (!rt) return false;
  try { if (typeof rt.destroy === 'function') rt.destroy(); } catch (_e) { /* 忽略 */ }
  _providers.delete(id);
  return true;
}

/** 清空（测试/管理器重建用） */
function clearLxProviders() {
  for (const rt of _providers.values()) {
    try { if (typeof rt.destroy === 'function') rt.destroy(); } catch (_e) { /* 忽略 */ }
  }
  _providers.clear();
}

function listLxProviderIds() {
  return [..._providers.keys()];
}

function lxProviderCount() {
  return _providers.size;
}

/**
 * 从直链猜扩展名（无命中按 mp3，与其它兜底路径口径一致）
 * @param {unknown} url
 * @returns {string}
 */
function extFromLxUrl(url) {
  const s = String(url || '');
  const m = /\.(mp3|flac|m4a|aac|ogg|wav)(?:$|[?#])/i.exec(s);
  if (m) return m[1].toLowerCase();
  if (/[?&](?:type|format|ext)=flac/i.test(s)) return 'flac';
  if (/[?&](?:type|format|ext)=m4a/i.test(s)) return 'm4a';
  return 'mp3';
}

/**
 * @template T
 * @param {Promise<T>} promise
 * @param {number} ms
 * @returns {Promise<T|null>}
 */
function withDeadline(promise, ms) {
  /** @type {ReturnType<typeof setTimeout>|null} */
  let timer = null;
  /** @type {Promise<null>} */
  const timeout = new Promise((resolve) => {
    timer = setTimeout(() => resolve(null), ms);
  });
  return Promise.race([promise, timeout]).finally(() => { if (timer) clearTimeout(timer); });
}

/**
 * 为歌曲调用已启用 LX 音源取流（并发，先到先得）。
 *
 * @param {Object} song lanyue 歌曲对象（需 id/source/title/artist/album/duration 等）
 * @param {string|undefined} quality standard | hq | lossless
 * @returns {Promise<{url:string, ext:string, lxSource:string, lxId:string}|null>}
 */
async function resolveLxUrl(song, quality) {
  if (!_providers.size) return null;
  const info = buildLxMusicInfo(song);
  if (!info) return null;
  const attempts = [];
  for (const rt of _providers.values()) {
    const decl = rt.platforms && rt.platforms[info.lxPlatform];
    if (!decl) continue;
    const lxQuality = pickLxQuality(/** @type {string[]} */ (decl.qualitys), /** @type {string} */ (quality));
    if (!lxQuality) continue;
    const attempt = Promise.resolve()
      .then(() => rt.resolveUrl(info.lxPlatform, lxQuality, info.musicInfo))
      .then((url) => ({ url, ext: extFromLxUrl(url), lxSource: rt.name, lxId: rt.id }));
    attempts.push(attempt);
  }
  if (!attempts.length) return null;

  const wrapped = attempts.map((p) => p.catch((e) => {
    try { logger.warn('[lx-source] 取流失败:', (e && e.message) || e); } catch (_e) { /* 忽略 */ }
    throw e;
  }));
  const any = Promise.any(wrapped).catch(() => null);
  return withDeadline(any, RESOLVE_DEADLINE_MS);
}

module.exports = {
  registerLxProvider,
  unregisterLxProvider,
  clearLxProviders,
  listLxProviderIds,
  lxProviderCount,
  resolveLxUrl,
  extFromLxUrl,
  RESOLVE_DEADLINE_MS,
};
