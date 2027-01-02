/**
 * 错误码枚举的唯一声明（纯 ESM，主进程与渲染层共用）
 *
 * 之前渲染层在 core/playerSourceBadge.ts 里把错误码又手写了一遍；
 * errors.js 是 CJS，渲染层（Vite/ESM）无法直接 import。现在码表在这里，
 * errors.js require 它并补充用户文案，渲染层 import 同一份常量。
 */

/** @type {Record<string, string>} */
export const ERROR_CODES = Object.freeze({
  // 认证相关
  VIP_REQUIRED:         'VIP_REQUIRED',
  AUTH_EXPIRED:         'AUTH_EXPIRED',
  LOGIN_REQUIRED:       'LOGIN_REQUIRED',
  COOKIE_INVALID:       'COOKIE_INVALID',

  // 版权/可用性
  COPYRIGHT_RESTRICTED: 'COPYRIGHT_RESTRICTED',
  UNAVAILABLE:          'UNAVAILABLE',
  NO_AUDIO_STREAM:      'NO_AUDIO_STREAM',

  // 平台相关
  PLATFORM_CHANGED:     'PLATFORM_CHANGED',
  UNKNOWN_PLATFORM:     'UNKNOWN_PLATFORM',
  CDN_EMPTY:            'CDN_EMPTY',

  // 网络相关
  NETWORK_TIMEOUT:      'NETWORK_TIMEOUT',
  NETWORK_ERROR:        'NETWORK_ERROR',

  // 参数 / 内部错误
  INVALID_ARGS:         'INVALID_ARGS',
  KEYWORD_INVALID:      'KEYWORD_INVALID',
  SEARCH_EMPTY:         'SEARCH_EMPTY',
  INTERNAL_ERROR:       'INTERNAL_ERROR',
  CANCELLED:            'CANCELLED',
});
