/**
 * 用户音源插件 · 沙箱运行时
 *
 * 把一段用户脚本编译成与内置平台同构的 manifest 插件：
 *   - 静态扫描（validator.js）先过一遍，危险原语直接拒绝
 *   - vm 沙箱执行，codeGeneration.strings = false（脚本里 eval/new Function 直接抛错）
 *   - 不注入 require / process / fs / fetch 等任何 Node 或浏览器能力
 *   - 每次调用有同步超时（vm timeout）+ 实际耗时上限（Promise.race）
 *   - 返回值统一 JSON 往返 + 字段白名单 + 长度/条数上限
 *
 * 安全边界说明：vm 不是硬隔离（与子进程相比），因此危险原语由静态扫描与
 * 运行期 codeGeneration 收紧；真正的出网闸口是 hostApi 的 origin 白名单与
 * request.js 的 SSRF 防护，凭据不进沙箱。
 */

'use strict';

const vm = require('vm');
const { scanScript, validateManifest } = require('./validator');
const { createHostApi } = require('./hostBridge');
const { asSong } = require('../songShape');
const { fail } = require('../../shared/errors');

const LOAD_TIMEOUT_MS = 2000;
const CALL_SYNC_TIMEOUT_MS = 8000;
const CALL_TIMEOUT_MS = 12000;
const MAX_RESULTS = 50;
const MAX_LRC_LEN = 200000;

/** 用户源默认徽标配色（与内置 8 色可区分） */
const USER_BADGE = Object.freeze({
  bg: 'rgba(148,163,184,.16)',
  fg: '#94a3b8',
  border: 'rgba(148,163,184,.28)',
});

/**
 * @param {unknown} v
 * @param {number} max
 * @returns {string}
 */
function capStr(v, max) {
  if (v == null) return '';
  return String(v).slice(0, max);
}

/**
 * JSON 往返：跨 realm 归一 + 剔除函数/循环 + 强制可序列化。
 * @param {unknown} v
 * @returns {any}
 */
function cloneJson(v) {
  if (v === undefined) return undefined;
  return JSON.parse(JSON.stringify(v));
}

/**
 * @param {Promise<any>|any} value
 * @param {number} ms
 * @returns {Promise<any>}
 */
function raceTimeout(value, ms) {
  /** @type {ReturnType<typeof setTimeout>|null} */
  let timer = null;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error(`用户音源调用超时（>${ms}ms）`)), ms);
  });
  return Promise.race([Promise.resolve(value), timeout]).finally(() => {
    if (timer) clearTimeout(timer);
  });
}

/**
 * @param {unknown} v
 * @returns {string}
 */
function safeStringify(v) {
  try { return JSON.stringify(v); } catch (_e) { return String(v); }
}

/**
 * 安全 console：脚本的 console.* 写日志，不暴露格式串能力
 * @param {string} sourceId
 * @param {{log?: (msg: string) => void, warn?: (msg: string) => void, error?: (msg: string) => void}|null} logger
 * @returns {Readonly<{log: (...a: unknown[]) => void, info: (...a: unknown[]) => void, warn: (...a: unknown[]) => void, error: (...a: unknown[]) => void}>}
 */
function createSafeConsole(sourceId, logger) {
  /**
   * @param {'log'|'warn'|'error'} level
   * @param {unknown[]} args
   */
  const write = (level, args) => {
    try {
      const fn = logger && logger[level];
      if (typeof fn !== 'function') return;
      const text = args.map((a) => (typeof a === 'string' ? a : safeStringify(a))).join(' ').slice(0, 1000);
      fn(`[user-source:${sourceId}] ${text}`);
    } catch (_e) { /* 日志失败不影响脚本 */ }
  };
  return Object.freeze({
    log: (...a) => write('log', a),
    info: (...a) => write('log', a),
    warn: (...a) => write('warn', a),
    error: (...a) => write('error', a),
  });
}

/**
 * @typedef {Object} RuntimePlugin
 * @property {string} id
 * @property {string} name
 * @property {string} nameEn
 * @property {string} icon
 * @property {{bg: string, fg: string, border: string}} badge
 * @property {{origins: string[]}} hosts
 * @property {Record<string, unknown>} policies
 * @property {boolean} _isUserSource
 * @property {string} _userSourceVersion
 * @property {string[]} _userSourceOrigins
 * @property {(keyword: unknown, page?: number) => Promise<unknown[]>} search
 * @property {(id: unknown, quality?: unknown) => Promise<unknown>} getUrl
 * @property {(id: unknown) => Promise<{lrc: string}>} [getLyrics]
 * @property {(title: unknown, artist: unknown) => Promise<{lrc: string}>} [getLyricsByTitle]
 */

/**
 * 构造一个可注册到 pluginRegistry 的用户音源插件。
 *
 * @param {{script: string, request: (url: string, options: object) => Promise<unknown>, hostVersion?: string, logger?: {log?: (msg: string) => void, warn?: (msg: string) => void, error?: (msg: string) => void}|null, timeouts?: {load?: number, callSync?: number, call?: number}|null}} params
 * @returns {{ok: boolean, plugin?: RuntimePlugin, meta?: {id: string, name: string, nameEn: string, origins: string[], policies: Record<string, unknown>, version: string}, errors: string[]}}
 */
function buildRuntimePlugin({ script, request, hostVersion = '0.0.0', logger = null, timeouts = null }) {
  const loadT = Math.max(50, Number(timeouts && timeouts.load) || LOAD_TIMEOUT_MS);
  const callSyncT = Math.max(50, Number(timeouts && timeouts.callSync) || CALL_SYNC_TIMEOUT_MS);
  const callT = Math.max(50, Number(timeouts && timeouts.call) || CALL_TIMEOUT_MS);
  const scan = scanScript(script);
  if (!scan.ok) {
    return {
      ok: false,
      errors: scan.violations.map((v) => `第 ${v.line} 行 ${v.name}：${v.reason}`),
    };
  }

  const mod = { exports: {} };
  /** @type {ReturnType<typeof createHostApi>|null} */
  let activeHost = null;
  const requireHost = () => {
    if (!activeHost) throw new Error('音源尚未就绪');
    return activeHost;
  };
  /** @type {import('./hostBridge').HostApi} */
  const hostFacade = Object.freeze({
    get: (url, options) => requireHost().get(url, options),
    post: (url, body, options) => requireHost().post(url, body, options),
    request: (url, options) => requireHost().request(url, options),
  });

  const sandbox = {
    module: mod,
    exports: mod.exports,
    host: hostFacade,
    console: createSafeConsole('draft', logger),
    __us: { fn: null, host: hostFacade, args: [] },
  };
  sandbox.exports = mod.exports;

  /** @type {import('vm').Context} */
  let context;
  try {
    context = vm.createContext(sandbox, {
      name: 'lanyue-user-source',
      codeGeneration: { strings: false, wasm: false },
    });
    vm.runInContext(`"use strict";\n${script}`, context, { timeout: loadT });
  } catch (e) {
    return { ok: false, errors: [`脚本执行失败：${e instanceof Error ? e.message : e}`] };
  }

  /** @type {any} */
  const exported = mod.exports;
  if (!exported || typeof exported !== 'object' || Array.isArray(exported)) {
    return { ok: false, errors: ['脚本必须通过 module.exports 导出一个对象'] };
  }
  const checked = validateManifest(exported, { hostVersion });
  if (!checked.ok) return { ok: false, errors: checked.errors };
  const meta = /** @type {{id: string, name: string, nameEn: string, origins: string[], policies: Record<string, unknown>, version: string}} */ (checked.meta);
  const pluginId = `user:${meta.id}`;

  activeHost = createHostApi({
    sourceId: meta.id,
    origins: meta.origins,
    request,
    logger,
  });

  try {
    vm.runInContext(
      'globalThis.__usCall = function (name, a0, a1) {'
      + ' var f = __us.fn ? __us.fn[name] : null;'
      + ' if (typeof f !== "function") throw new Error("缺少方法 " + name);'
      + ' return f.call(__us.fn, a0, a1, __us.host);'
      + ' };',
      context,
      { timeout: loadT },
    );
  } catch (e) {
    return { ok: false, errors: [`沙箱初始化失败：${e instanceof Error ? e.message : e}`] };
  }
  sandbox.__us.fn = exported;
  sandbox.console = createSafeConsole(meta.id, logger);

  /**
   * 调用脚本方法：同步段走 vm timeout，整体走 wall-clock 超时。
   * @param {string} name
   * @param {any} a0
   * @param {any} a1
   */
  async function callScript(name, a0, a1) {
    context.__usArgs = [a0, a1];
    let ret;
    try {
      ret = vm.runInContext(`__usCall(${JSON.stringify(name)}, __usArgs[0], __usArgs[1])`, context, {
        timeout: callSyncT,
      });
    } catch (e) {
      throw new Error(`用户音源 ${name} 执行失败: ${e instanceof Error ? e.message : e}`);
    }
    return raceTimeout(ret, callT);
  }

  /** @type {RuntimePlugin} */
  const plugin = {
    id: pluginId,
    name: meta.name,
    nameEn: meta.nameEn,
    icon: '🧩',
    badge: { ...USER_BADGE },
    hosts: { origins: [...meta.origins] },
    policies: { ...meta.policies, supportsQuality: ['128k', '320k'] },
    _isUserSource: true,
    _userSourceVersion: meta.version,
    _userSourceOrigins: [...meta.origins],

    async search(keyword, page = 1) {
      const kw = capStr(keyword, 200);
      const pg = Math.max(1, Math.min(99, parseInt(String(page), 10) || 1));
      const raw = cloneJson(await callScript('search', kw, pg));
      const list = Array.isArray(raw) ? raw : (raw && Array.isArray(raw.songs) ? raw.songs : []);
      const out = [];
      for (const item of list.slice(0, MAX_RESULTS)) {
        if (!item || typeof item !== 'object') continue;
        const id = capStr(item.id, 200).trim();
        const title = capStr(item.title, 500).trim();
        if (!id || !title) continue;
        const duration = Number(item.duration);
        out.push(asSong({
          id,
          title,
          artist: capStr(item.artist, 500),
          album: capStr(item.album, 500),
          cover: capStr(item.cover, 2000),
          duration: Number.isFinite(duration) && duration > 0 ? Math.floor(duration) : 0,
          source: pluginId,
        }));
      }
      return out;
    },

    async getUrl(id, quality) {
      const sid = capStr(id, 200);
      const q = capStr(quality || 'standard', 16);
      const raw = cloneJson(await callScript('getUrl', sid, q));
      const obj = typeof raw === 'string' ? { url: raw } : raw;
      if (!obj || typeof obj !== 'object') return fail('BAD_RESPONSE', '用户音源未返回有效地址');
      const url = capStr(obj.url, 4000).trim();
      if (!/^https?:\/\//i.test(url)) return fail('BAD_RESPONSE', '用户音源返回的地址非法');
      const ext = capStr(obj.ext, 8).replace(/[^a-z0-9]/gi, '') || 'mp3';
      return { url, ext };
    },
  };

  if (typeof exported.getLyrics === 'function') {
    plugin.getLyrics = async (id) => {
      const sid = capStr(id, 200);
      const raw = await callScript('getLyrics', sid, '');
      const lrc = typeof raw === 'string' ? raw : (raw && typeof raw === 'object' ? raw.lrc : '');
      return { lrc: capStr(lrc, MAX_LRC_LEN) };
    };
  }
  if (typeof exported.getLyricsByTitle === 'function') {
    plugin.getLyricsByTitle = async (title, artist) => {
      const t = capStr(title, 200);
      const a = capStr(artist, 200);
      const raw = await callScript('getLyricsByTitle', t, a);
      const lrc = typeof raw === 'string' ? raw : (raw && typeof raw === 'object' ? raw.lrc : '');
      return { lrc: capStr(lrc, MAX_LRC_LEN) };
    };
  }

  return { ok: true, plugin, meta, errors: [] };
}

module.exports = {
  buildRuntimePlugin,
  LOAD_TIMEOUT_MS,
  CALL_SYNC_TIMEOUT_MS,
  CALL_TIMEOUT_MS,
  MAX_RESULTS,
  USER_BADGE,
};
