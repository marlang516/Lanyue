/**
 * MusicDL 统一错误码系统
 *
 * 所有 API 层返回的错误都使用这些标准错误码。
 * 渲染层根据 code 展示不同的用户提示。
 *
 * 使用方式：
 *   const { AppError, ERROR_CODES } = require('../shared/errors');
 *   throw AppError.vipRequired('QQ音乐');
 *   return AppError.networkError('网易云');
 */

// ── 错误码定义（唯一源码在 errorCodes.mjs，渲染层共用同一份）────

const { ERROR_CODES } = require('./errorCodes.mjs');

// ── 用户友好消息映射 ──────────────────────────────────────

/**
 * 错误码 → 用户友好文案生成器（参数为平台名，可缺省）。
 * @type {Record<string, (platform?: string) => string>}
 */
const ERROR_MESSAGES = {
  [ERROR_CODES.VIP_REQUIRED]:         (/** @type {string|undefined} */ p) => `该歌曲需要 ${p || ''}VIP 会员，请在设置中填入已登录的 Cookie`,
  [ERROR_CODES.AUTH_EXPIRED]:         (/** @type {string|undefined} */ p) => `${p || ''}鉴权已过期，请重新登录获取 Cookie`,
  [ERROR_CODES.LOGIN_REQUIRED]:       (/** @type {string|undefined} */ p) => `${p || ''}需要登录才能获取，请在设置中登录`,
  [ERROR_CODES.COOKIE_INVALID]:       (/** @type {string|undefined} */ p) => `${p || ''}Cookie 无效或已过期，请重新获取`,

  [ERROR_CODES.COPYRIGHT_RESTRICTED]: (/** @type {string|undefined} */ p) => `该歌曲受版权限制，${p || ''}无法下载`,
  [ERROR_CODES.UNAVAILABLE]:          (/** @type {string|undefined} */ p) => `该歌曲在 ${p || ''}已下架或不可用`,
  [ERROR_CODES.NO_AUDIO_STREAM]:      (/** @type {string|undefined} */ p) => `${p || ''}无法获取音频流`,

  [ERROR_CODES.PLATFORM_CHANGED]:     (/** @type {string|undefined} */ p) => `${p || ''}接口已变更，请等待更新`,
  [ERROR_CODES.UNKNOWN_PLATFORM]:     () =>  '未知平台',
  [ERROR_CODES.CDN_EMPTY]:            (/** @type {string|undefined} */ p) => `${p || ''}CDN 地址为空`,

  [ERROR_CODES.NETWORK_TIMEOUT]:      (/** @type {string|undefined} */ p) => `${p || ''}请求超时，请检查网络后重试`,
  [ERROR_CODES.NETWORK_ERROR]:        (/** @type {string|undefined} */ p) => `${p || ''}网络错误，请检查网络连接`,

  [ERROR_CODES.SEARCH_EMPTY]:         (/** @type {string|undefined} */ p) => `在 ${p || ''}未找到相关结果`,
  [ERROR_CODES.KEYWORD_INVALID]:      () =>  '搜索关键词不能为空',
  [ERROR_CODES.INVALID_ARGS]:         () =>  '参数非法',

  [ERROR_CODES.INTERNAL_ERROR]:       (/** @type {string|undefined} */ p) => `${p || ''}内部错误，请重试`,
  [ERROR_CODES.CANCELLED]:            () => '任务已取消',
};

// ── 错误对象工厂 ──────────────────────────────────────────

/**
 * 统一错误对象形状。`extra` 中的键会被展开合并到该对象上。
 * @typedef {{ error: string, code: string, fatal: boolean, platform?: string }} AppErrorResult
 */

/**
 * 创建标准化错误对象
 * @param {string} code - 错误码
 * @param {string} [platform] - 平台名称（可选）
 * @param {Record<string, any>} [extra] - 额外信息（可选）
 * @returns {AppErrorResult}
 */
function createError(code, platform, extra = {}) {
  const msgFn = ERROR_MESSAGES[code];
  const message = msgFn ? msgFn(platform) : `${platform || ''}未知错误`;
  return {
    error: message,
    code,
    fatal: true,
    platform: platform || undefined,
    ...extra,
  };
}

/**
 * 创建可重试的错误（非 fatal）。形状与 createError 一致，仅 fatal 置为 false。
 * @param {string} code - 错误码
 * @param {string} [platform] - 平台名称（可选）
 * @param {Record<string, any>} [extra] - 额外信息（可选）
 * @returns {AppErrorResult}
 */
function createRetryableError(code, platform, extra = {}) {
  return { ...createError(code, platform, extra), fatal: false };
}

/**
 * 构造取流失败对象：全仓唯一入口，产出 `{ error, code, fatal }`。
 *
 * 为什么不直接用 createError：createError 的文案来自 ERROR_MESSAGES 模板，
 * 而平台/插件的失败文案是各自的具体原因（品牌名、上游原话），不能替换。
 * `opts` 里的额外字段（如 status）一并展开到返回值上。
 *
 * @param {string} code - ERROR_CODES 或 streamFailure.EXTRA_CODE_CATEGORY 里的码
 * @param {string} message - 面向用户的文案
 * @param {{ fatal?: boolean } & Record<string, any>} [opts] - fatal 缺省 true（重试无意义）
 * @returns {{ error: string, code: string, fatal: boolean }}
 */
function fail(code, message, opts = {}) {
  const { fatal = true, ...extra } = opts || {};
  return { error: message, code, fatal: !!fatal, ...extra };
}

/**
 * 是否统一的 IPC 失败结果（非成功载荷；带 success 字段的产品回包不算）。
 * @param {unknown} value
 * @returns {boolean}
 */
function isIpcFailure(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const o = /** @type {Record<string, unknown>} */ (value);
  if (typeof o.error !== 'string') return false;
  if (Object.prototype.hasOwnProperty.call(o, 'success')) return false;
  return typeof o.fatal === 'boolean' || typeof o.code === 'string';
}

/**
 * 主进程 handler 返回值收口：把缺字段的失败对象补齐成统一形状；
 * 其他返回值原样返回（零行为改动）。
 * @param {unknown} value
 * @returns {unknown}
 */
function normalizeIpcFailure(value) {
  if (!isIpcFailure(value)) return value;
  const o = /** @type {Record<string, any>} */ (value);
  return {
    ...o,
    code: typeof o.code === 'string' && o.code ? o.code : ERROR_CODES.INTERNAL_ERROR,
    fatal: typeof o.fatal === 'boolean' ? o.fatal : true,
  };
}

// ── 快捷工厂方法 ──────────────────────────────────────────

const AppError = {
  /** @param {string} [p] */ vipRequired:    (p) => createError(ERROR_CODES.VIP_REQUIRED, p),
  /** @param {string} [p] */ authExpired:    (p) => createError(ERROR_CODES.AUTH_EXPIRED, p),
  /** @param {string} [p] */ loginRequired:  (p) => createError(ERROR_CODES.LOGIN_REQUIRED, p),
  /** @param {string} [p] */ cookieInvalid:  (p) => createError(ERROR_CODES.COOKIE_INVALID, p),

  /** @param {string} [p] */ copyright:      (p) => createError(ERROR_CODES.COPYRIGHT_RESTRICTED, p),
  /** @param {string} [p] */ unavailable:    (p) => createError(ERROR_CODES.UNAVAILABLE, p),
  /** @param {string} [p] */ noAudioStream:  (p) => createError(ERROR_CODES.NO_AUDIO_STREAM, p),

  /** @param {string} [p] */ platformChanged:(p) => createError(ERROR_CODES.PLATFORM_CHANGED, p),
  /** @param {string} [p] */ unknownPlatform:(p) => createError(ERROR_CODES.UNKNOWN_PLATFORM, p),
  /** @param {string} [p] */ cdnEmpty:       (p) => createError(ERROR_CODES.CDN_EMPTY, p),

  /** @param {string} [p] */ networkTimeout: (p) => createRetryableError(ERROR_CODES.NETWORK_TIMEOUT, p),
  /** @param {string} [p] */ networkError:   (p) => createRetryableError(ERROR_CODES.NETWORK_ERROR, p),

  /** @param {string} [p] */ searchEmpty:    (p) => createRetryableError(ERROR_CODES.SEARCH_EMPTY, p),
  keywordInvalid:()  => createError(ERROR_CODES.KEYWORD_INVALID),

  /** @param {string} [p] @param {Record<string,any>} [extra] */ internal:       (p, extra) => createError(ERROR_CODES.INTERNAL_ERROR, p, extra),
};

// ── 导出 ──────────────────────────────────────────────────

module.exports = {
  ERROR_CODES,
  ERROR_MESSAGES,
  createError,
  createRetryableError,
  fail,
  isIpcFailure,
  normalizeIpcFailure,
  AppError,
};
