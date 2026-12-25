/**
 * WebDAV 非回环明文 http 凭据的主进程原生授权（P0-1）。
 *
 * 背景：cloud-sync-config-set 的 allowInsecure 是渲染层布尔，被 XSS 的渲染层可
 * 自批并触发 cloud-sync-now，把 Basic 凭据经明文 http 发往任意非回环主机。真正的
 * 授权必须来自渲染层无法伪造 / 自动接受的 OS 原生确认框，以及主进程独占的授权登记表。
 *
 * 本模块刻意不 import electron / prefs：授权决策与登记表都是纯逻辑，可在
 * node:test 下离线单测。原生对话框（_ports.confirmInsecureHttp）与持久化
 * （prefs，键 GRANT_PREF_KEY 不进 set-pref 白名单）由 ipc/cloudSync.js 装配。
 */
const { isLoopbackHost } = require('../utils/urlGuard');

// 主进程独占的授权登记键：不登记进 ipc/prefs.js 的 ALLOWED_PREF_KEYS，
// 因此渲染层 set-pref 无法读写；只有原生确认通过后的主进程代码能写入。
const GRANT_PREF_KEY = 'webdavInsecureGrants';

/**
 * 判定本次同步的明文 http 凭据授权形态。
 * @param {{url?:string, user?:string}} config 同步配置（user 非空表示会带 Basic 凭据）
 * @param {string[]} [grantedOrigins] 已原生授权的 origin（host[:port]）列表
 * @returns {{action:'skip'|'use-grant'|'prompt', origin:string|null, loopback:boolean}}
 *   skip      —— 不触发明文 http 凭据闸（https / 回环 / 无凭据 / 非法 URL），沿用原流程
 *   use-grant —— 非回环 http 带凭据且该 origin 已授权：本次放行，不再弹框
 *   prompt    —— 非回环 http 带凭据且未授权：必须弹原生确认，批准后才放行
 */
function evaluateHttpAuthz(config, grantedOrigins) {
  const url = config && typeof config.url === 'string' ? config.url : '';
  const hasCreds = !!(config && config.user);
  let u = null;
  try { u = new URL(url); } catch (_e) { u = null; }
  if (!u || u.protocol !== 'http:') {
    return { action: 'skip', origin: u ? u.host : null, loopback: false };
  }
  const origin = u.host;
  const loopback = isLoopbackHost(u.hostname);
  // 回环凭据不出本机（与 webdav 明文凭据闸的回环豁免一致）；无用户名则无凭据可泄漏。
  if (loopback || !hasCreds) return { action: 'skip', origin, loopback };
  const granted = Array.isArray(grantedOrigins) && grantedOrigins.includes(origin);
  return { action: granted ? 'use-grant' : 'prompt', origin, loopback: false };
}

/**
 * 内存登记表；持久化由 cloudSync 经 prefs（GRANT_PREF_KEY）负责
 * @param {unknown} initial
 * @returns {{has:(origin: string|null|undefined)=>boolean, add:(origin: string|null|undefined)=>boolean, list:()=>string[]}}
 */
function createGrantRegistry(initial) {
  /** @type {string[]} */
  let origins = Array.isArray(initial) ? initial.filter((x) => typeof x === 'string') : [];
  return {
    /** @param {string|null|undefined} origin */
    has(origin) { return !!origin && origins.includes(origin); },
    /** @param {string|null|undefined} origin */
    add(origin) {
      if (!origin || origins.includes(origin)) return false;
      origins = origins.concat(origin);
      return true;
    },
    list() { return origins.slice(); },
  };
}

module.exports = { GRANT_PREF_KEY, evaluateHttpAuthz, createGrantRegistry };
