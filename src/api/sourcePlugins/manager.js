/**
 * 音源插件 · 持久化与注册管理
 *
 * 支持两类脚本：
 *   1. lanyue 自有格式（module.exports = { search, getUrl }）→ 编译成同构 manifest
 *      注册进 pluginRegistry，与内置源共用搜索/取流/歌词链路
 *   2. LX Music 自定义源（globalThis.lx）→ 编译成 LX 运行时，作为内置平台取流的
 *      同平台兜底（见 lxProviders.js）；
 *
 * 持久化到 userData/user-sources.json（id / kind / 脚本 / 启停 / 时间）。
 * 同时提供在线 LX 音源目录（lxCatalog.js）的一键安装（运行时拉取，不打包脚本）。
 */

'use strict';

const path = require('path');
const { atomicWriteJson, safeReadJson } = require('../../utils/atomicFile');
const { buildRuntimePlugin } = require('./runtime');
const { buildLxRuntime, isLxScript, MAX_SCRIPT_BYTES } = require('./lxCompat');
const { createLxSearchPlugin, createLxProxySearchPlugin } = require('./lxSearchPlugin');
const { LX_CATALOG, getCatalogEntry, MAX_CATALOG_SCRIPT_BYTES } = require('./lxCatalog');
const {
  registerLxProvider,
  unregisterLxProvider,
  clearLxProviders,
} = require('./lxProviders');

/**
 * @typedef {Object} ManagedPlugin
 * @property {string} id
 * @property {string} name
 * @property {string} [nameEn]
 * @property {string} [icon]
 * @property {{origins: string[]}} [hosts]
 * @property {Record<string, unknown>} [_caps]
 * @property {{order?: number}} [_policies]
 * @property {boolean} [_isUserSource]
 * @property {(keyword: unknown, page?: number) => Promise<unknown[]>} [search]
 * @property {(id: unknown, quality?: unknown) => Promise<unknown>} [getUrl]
 * @property {(id: unknown) => Promise<{lrc: string}>} [getLyrics]
 * @property {(title: unknown, artist: unknown) => Promise<{lrc: string}>} [getLyricsByTitle]
 */

/**
 * @typedef {Object} PluginRegistryLike
 * @property {(id: string) => boolean} has
 * @property {(id: string) => void} unregister
 * @property {(plugin: ManagedPlugin) => void} register
 * @property {() => ManagedPlugin[]} getAll
 */

/**
 * @typedef {Object} BuiltMeta
 * @property {string} id
 * @property {string} name
 * @property {string} version
 * @property {string[]} [origins]
 */

/**
 * @typedef {Object} ManagedRuntime
 * @property {string} id
 * @property {string} name
 * @property {string} [author]
 * @property {string} [homepage]
 * @property {Record<string, {searchAction?: boolean, canPlay?: boolean, lanyueId?: string, qualitys?: string[]}>} [platforms]
 * @property {(platform: string, quality: string, musicInfo: unknown) => Promise<string>} [resolveUrl]
 * @property {(platform: string, keyword: string, page: number) => Promise<Array<Record<string, unknown>>>} [search]
 */

/**
 * @typedef {{ok: true, kind: string, plugin?: ManagedPlugin, runtime?: ManagedRuntime, meta: BuiltMeta, errors: string[]}} CompiledOk
 */

/** @typedef {CompiledOk | {ok: false, kind: string, errors: string[]}} CompiledResult */

/**
 * @typedef {Object} SourceRecord
 * @property {string} id
 * @property {string} kind
 * @property {string} name
 * @property {string} version
 * @property {string} script
 * @property {boolean} enabled
 * @property {number} installedAt
 * @property {number} updatedAt
 * @property {string|null} lastError
 * @property {string|null} catalogId
 */

const STORE_VERSION = 2;
const FILE_NAME = 'user-sources.json';

/**
 * 把 plugin 的能力推导结果压成字符串数组（给 UI 展示）
 * @param {ManagedPlugin|null|undefined} plugin
 * @returns {string[]}
 */
function capabilityList(plugin) {
  if (!plugin) return [];
  const out = [];
  if (typeof plugin.search === 'function') out.push('search');
  if (typeof plugin.getUrl === 'function') out.push('getUrl');
  if (typeof plugin.getLyrics === 'function') out.push('lyrics');
  if (typeof plugin.getLyricsByTitle === 'function') out.push('lyricsByTitle');
  return out;
}

/**
 * @param {ManagedRuntime|null|undefined} runtime
 * @returns {string[]}
 */
function lxPlatformList(runtime) {
  if (!runtime || !runtime.platforms) return [];
  return Object.keys(runtime.platforms);
}

class SourcePluginManager {
  /**
   * @param {{userDataDir: string, registry: PluginRegistryLike, request: (url: string, options: object) => Promise<unknown>, hostVersion?: string, logger?: {warn?: (...args: unknown[]) => void, log?: (...args: unknown[]) => void}|null, searchFn?: ((platformId: string, keyword: string, page: number) => Promise<unknown[]>)|null}} deps
   */
  constructor({ userDataDir, registry, request, hostVersion = '0.0.0', logger = null, searchFn = null }) {
    this._file = path.join(userDataDir, FILE_NAME);
    this._registry = registry;
    this._request = request;
    this._hostVersion = hostVersion;
    this._logger = logger;
    this._searchFn = searchFn;
    this._proxySearchEnabled = true;
    /** @type {Array<{id:string,kind:string,name:string,version:string,script:string,enabled:boolean,installedAt:number,updatedAt:number,lastError:string|null,catalogId:string|null}>} */
    this._records = [];
    /** @type {Map<string, {kind:string, plugin?:ManagedPlugin|null, runtime?:ManagedRuntime, meta:BuiltMeta, proxy?:boolean}>} */
    this._compiled = new Map();
    this._loaded = false;
  }

  get storageFile() { return this._file; }

  /**
   * 读取磁盘并注册已启用音源。幂等。
   * @returns {{loaded:number, failed:number}}
   */
  load() {
    if (this._loaded) return { loaded: 0, failed: 0 };
    this._loaded = true;
    let parsed = null;
    try {
      const r = safeReadJson(this._file);
      parsed = r.ok && r.data ? r.data : null;
    } catch (e) {
      this._warn('读取用户音源配置失败:', e instanceof Error ? e.message : e);
    }
    if (parsed && parsed.proxySearch === false) this._proxySearchEnabled = false;
    const rawList = parsed && Array.isArray(parsed.sources) ? parsed.sources : [];
    let loaded = 0;
    let failed = 0;
    for (const raw of rawList) {
      if (!raw || typeof raw !== 'object') continue;
      if (typeof raw.script !== 'string' || !raw.script.trim()) continue;
      this._records.push({
        id: String(raw.id || ''),
        kind: raw.kind === 'lx' || isLxScript(raw.script) ? 'lx' : 'user',
        name: String(raw.name || ''),
        version: String(raw.version || '0.0.0'),
        script: raw.script,
        enabled: raw.enabled !== false,
        installedAt: Number(raw.installedAt) || 0,
        updatedAt: Number(raw.updatedAt) || 0,
        lastError: null,
        catalogId: typeof raw.catalogId === 'string' ? raw.catalogId : null,
      });
    }
    for (const rec of this._records) {
      if (!rec.enabled) continue;
      const built = this._compile(rec.script, { id: rec.id });
      if (!built.ok) {
        rec.lastError = built.errors.join('；');
        failed++;
        continue;
      }
      rec.kind = built.kind;
      if (built.meta.id !== rec.id) {
        // 脚本里的 id 被改过：自定义源以脚本为准，但保持记录同步
        rec.id = built.meta.id;
      }
      rec.name = built.meta.name;
      rec.version = built.meta.version;
      rec.lastError = null;
      try {
        this._registerBuilt(built, rec);
      } catch (e) {
        rec.lastError = e instanceof Error ? (e.message || '注册失败') : '注册失败';
        failed++;
        continue;
      }
      loaded++;
    }
    return { loaded, failed };
  }

  /**
   * 编译并校验（不落盘）。自动识别 LX 格式。
   * @param {string} script
   * @param {{id?:string}} [opts]
   * @returns {CompiledResult}
   */
  _compile(script, opts = {}) {
    if (isLxScript(script)) {
      const built = buildLxRuntime({
        script,
        id: opts.id,
        request: this._request,
        logger: this._logger,
      });
      if (!built.ok) return { ok: false, kind: 'lx', errors: built.errors || [] };
      return {
        ok: true,
        kind: 'lx',
        runtime: /** @type {ManagedRuntime} */ (built.runtime),
        meta: /** @type {BuiltMeta} */ (built.meta),
        errors: [],
      };
    }
    const built = buildRuntimePlugin({
      script,
      request: this._request,
      hostVersion: this._hostVersion,
      logger: this._logger,
    });
    if (!built.ok) return { ok: false, kind: 'user', errors: built.errors };
    return {
      ok: true,
      kind: 'user',
      plugin: built.plugin,
      meta: /** @type {BuiltMeta} */ (built.meta),
      errors: [],
    };
  }

  /**
   * @param {CompiledOk} built
   * @param {SourceRecord} rec
   */
  _registerBuilt(built, rec) {
    if (built.kind === 'lx') {
      const runtime = /** @type {ManagedRuntime} */ (built.runtime);
      const meta = /** @type {BuiltMeta} */ (built.meta);
      registerLxProvider(/** @type {import('./lxProviders').LxRuntime} */ (/** @type {unknown} */ (runtime)));
      // 声明了 search/musicSearch 动作的 LX 源同时注册成一等搜索/取流插件
      const lxRuntime = /** @type {import('./lxSearchPlugin').LxSearchRuntime} */ (/** @type {unknown} */ (runtime));
      const direct = /** @type {ManagedPlugin|null} */ (createLxSearchPlugin(lxRuntime, this._logger));
      const proxy = !direct && this._proxySearchEnabled && this._searchFn
        ? /** @type {ManagedPlugin|null} */ (createLxProxySearchPlugin(lxRuntime, { searchFn: /** @type {any} */ (this._searchFn), logger: this._logger }))
        : null;
      const searchPlugin = direct || proxy;
      if (searchPlugin) {
        if (this._registry.has(searchPlugin.id)) this._registry.unregister(searchPlugin.id);
        this._registry.register(searchPlugin);
      }
      this._compiled.set(rec.id, {
        kind: 'lx',
        runtime,
        meta,
        plugin: searchPlugin || null,
        proxy: !!proxy,
      });
      return;
    }
    const plugin = /** @type {ManagedPlugin} */ (built.plugin);
    const meta = /** @type {BuiltMeta} */ (built.meta);
    if (this._registry.has(plugin.id)) this._registry.unregister(plugin.id);
    this._registry.register(plugin);
    this._compiled.set(meta.id, { kind: 'user', plugin, meta });
  }

  /** @param {{id: string, kind?: string|null}|string} rec */
  _unregister(rec) {
    const id = typeof rec === 'string' ? rec : rec.id;
    const kind = typeof rec === 'string' ? null : rec.kind;
    if (kind !== 'lx') {
      const fullId = `user:${id}`;
      if (this._registry.has(fullId)) {
        try { this._registry.unregister(fullId); } catch (_e) { /* registry 已无该源 */ }
      }
    }
    unregisterLxProvider(id);
    const lxSearchId = `lx:${id}`;
    if (this._registry.has(lxSearchId)) {
      try { this._registry.unregister(lxSearchId); } catch (_e) { /* registry 已无该源 */ }
    }
    this._compiled.delete(id);
  }

  /** @returns {{ok: boolean, error?: string}} */
  _persist() {
    try {
      atomicWriteJson(this._file, {
        version: STORE_VERSION,
        updatedAt: Date.now(),
        proxySearch: this._proxySearchEnabled,
        sources: this._records.map((r) => ({
          id: r.id,
          kind: r.kind,
          name: r.name,
          version: r.version,
          script: r.script,
          enabled: r.enabled,
          installedAt: r.installedAt,
          updatedAt: r.updatedAt,
          catalogId: r.catalogId || null,
        })),
      });
      return { ok: true };
    } catch (e) {
      this._warn('保存用户音源配置失败:', e instanceof Error ? e.message : e);
      return { ok: false, error: '保存用户音源配置失败' };
    }
  }

  /** @param {...unknown} args */
  _warn(...args) {
    try { if (this._logger && this._logger.warn) this._logger.warn('[user-source]', ...args); } catch (_e) { /* 忽略 */ }
  }

  /** @param {SourceRecord} rec */
  _summary(rec) {
    const compiled = this._compiled.get(rec.id);
    const plugin = compiled && compiled.plugin ? compiled.plugin : null;
    const runtime = compiled && compiled.runtime ? compiled.runtime : null;
    const isLx = rec.kind === 'lx';
    const entry = rec.catalogId ? LX_CATALOG.find((e) => e.id === rec.catalogId) : null;
    const platforms = runtime ? runtime.platforms : undefined;
    const directSearchPlatforms = platforms
      ? Object.keys(platforms).filter((p) => platforms[p].searchAction)
      : [];
    const proxySearch = isLx && !directSearchPlatforms.length && !!(compiled && compiled.proxy && plugin);
    const searchPlatforms = directSearchPlatforms.length
      ? directSearchPlatforms
      : (proxySearch && platforms
        ? Object.keys(platforms).filter((p) => platforms[p].canPlay)
        : []);
    const searchable = searchPlatforms.length > 0;
    const author = runtime && runtime.author ? runtime.author : (entry ? entry.author : '');
    const homepage = runtime && runtime.homepage ? runtime.homepage : (entry ? entry.homepage : '');
    return {
      id: rec.id,
      kind: isLx ? 'lx' : 'user',
      fullId: isLx ? `lx:${rec.id}` : `user:${rec.id}`,
      name: rec.name || rec.id,
      version: rec.version,
      enabled: !!rec.enabled,
      active: !!(plugin || runtime),
      error: rec.lastError || null,
      caps: isLx
        ? (runtime ? [...(searchable ? ['search'] : []), 'getUrl'] : [])
        : capabilityList(plugin),
      searchable: isLx ? searchable : false,
      proxySearch: isLx ? proxySearch : false,
      searchPlatforms,
      origins: plugin && plugin.hosts ? [...plugin.hosts.origins] : [],
      platforms: lxPlatformList(runtime),
      catalogId: rec.catalogId || null,
      author: author || '',
      homepage: homepage || '',
      repo: entry ? entry.repo : '',
      installedAt: rec.installedAt,
      updatedAt: rec.updatedAt,
    };
  }

  /** 内置音源（供 UI 与用户源并列展示） */
  /** @returns {Array<Record<string, unknown>>} */
  _builtinList() {
    const list = [];
    for (const plugin of this._registry.getAll()) {
      if (!plugin || plugin._isUserSource) continue;
      const caps = plugin._caps || {};
      list.push({
        id: plugin.id,
        name: plugin.name,
        nameEn: plugin.nameEn || plugin.name,
        icon: plugin.icon || '',
        caps: Object.keys(caps).filter((k) => caps[k]),
        order: plugin._policies ? plugin._policies.order : 100,
      });
    }
    return list;
  }

  /**
   * UI 列表：内置 + 用户（含 LX 源）。未 load 时先 load。
   * @returns {{builtin:Array<Object>, user:Array<Object>, proxySearchEnabled:boolean}}
   */
  list() {
    if (!this._loaded) this.load();
    return {
      builtin: this._builtinList(),
      user: this._records.map((r) => this._summary(r)),
      proxySearchEnabled: this._proxySearchEnabled,
    };
  }

  /**
   * 导入（新建或覆盖同 id）并立即启用。自动识别 LX 格式。
   * @param {string} script
   * @param {{id?:string, catalogId?:string}} [opts]
   * @returns {{success:boolean, id?:string, name?:string, kind?:string, updated?:boolean, errors?:string[]}}
   */
  install(script, opts = {}) {
    if (!this._loaded) this.load();
    if (typeof script === 'string' && script.length > MAX_SCRIPT_BYTES && !isLxScript(script)) {
      return { success: false, errors: [`脚本超过 ${MAX_SCRIPT_BYTES} 字节上限`] };
    }
    const built = this._compile(script, { id: opts.id });
    if (!built.ok) return { success: false, errors: built.errors };
    if (!this._request) return { success: false, errors: ['未配置出网通道'] };
    const now = Date.now();
    const existing = this._records.find((r) => r.id === built.meta.id);
    const id = built.meta.id;
    if (existing) {
      const oldKind = existing.kind;
      if (oldKind !== built.kind) this._unregister({ id: existing.id, kind: oldKind });
      existing.kind = built.kind;
      existing.script = script;
      existing.name = built.meta.name;
      existing.version = built.meta.version;
      existing.enabled = true;
      existing.updatedAt = now;
      existing.lastError = null;
      if (opts.catalogId) existing.catalogId = opts.catalogId;
    } else {
      this._records.push({
        id,
        kind: built.kind,
        name: built.meta.name,
        version: built.meta.version,
        script,
        enabled: true,
        installedAt: now,
        updatedAt: now,
        lastError: null,
        catalogId: opts.catalogId || null,
      });
    }
    const rec = existing || this._records[this._records.length - 1];
    try {
      this._registerBuilt(built, rec);
    } catch (e) {
      return { success: false, errors: [e instanceof Error ? (e.message || '注册失败') : '注册失败'] };
    }
    const saved = this._persist();
    if (!saved.ok) return { success: false, errors: [saved.error || '保存用户音源配置失败'] };
    return {
      success: true,
      id,
      name: built.meta.name,
      kind: built.kind,
      updated: !!existing,
    };
  }

  /**
   * 在线 LX 音源目录（带安装状态）。
   * @returns {Array<Object>}
   */
  catalogList() {
    if (!this._loaded) this.load();
    return LX_CATALOG.map((entry) => {
      const rec = this._records.find((r) => r.catalogId === entry.id);
      return {
        ...entry,
        installed: !!rec,
        installedId: rec ? rec.id : null,
        enabled: rec ? !!rec.enabled : false,
      };
    });
  }

  /**
   * 从在线目录拉取脚本并安装。脚本文本不打包，运行时从目录地址获取。
   * @param {string} entryId
   * @returns {Promise<{success:boolean, id?:string, name?:string, updated?:boolean, errors?:string[]}>}
   */
  async installFromCatalog(entryId) {
    if (!this._loaded) this.load();
    const entry = getCatalogEntry(String(entryId || ''));
    if (!entry) return { success: false, errors: ['目录中没有该音源'] };
    if (!this._request) return { success: false, errors: ['未配置出网通道'] };
    const urls = Array.isArray(entry.urls) && entry.urls.length ? entry.urls : [entry.url];
    const errors = [];
    let script = '';
    for (const url of urls) {
      let host = '镜像';
      try { host = new URL(url).hostname; } catch (_e) { /* 保留默认标签 */ }
      try {
        const res = await this._request(url, {
          timeout: 20000,
          maxBytes: MAX_CATALOG_SCRIPT_BYTES,
          retries: 0,
          headers: { Accept: '*/*' },
        });
        const text = typeof res === 'string' ? res : '';
        if (!text || !text.trim()) {
          errors.push(`${host}: 空响应`);
          continue;
        }
        if (text.length > MAX_SCRIPT_BYTES) {
          errors.push(`${host}: 脚本超过大小上限`);
          continue;
        }
        const head = text.trimStart().slice(0, 200).toLowerCase();
        if (head.startsWith('<')) {
          errors.push(`${host}: 返回的不是脚本（疑似错误页）`);
          continue;
        }
        if (!isLxScript(text)) {
          errors.push(`${host}: 不是有效的 LX 音源脚本`);
          continue;
        }
        script = text;
        break;
      } catch (e) {
        errors.push(`${host}: ${e instanceof Error ? e.message : e}`.slice(0, 160));
      }
    }
    if (!script) {
      return {
        success: false,
        errors: [`下载脚本失败（已尝试 ${urls.length} 个镜像）：${errors.join('；')}`],
      };
    }
    return this.install(script, { id: `lx-${entry.id}`, catalogId: entry.id });
  }

  /**
   * 删除用户/LX 音源（若启用则先注销）。
   * @param {string} id
   */
  remove(id) {
    if (!this._loaded) this.load();
    const idx = this._records.findIndex((r) => r.id === id);
    if (idx < 0) return { success: false, errors: ['未找到该音源'] };
    this._unregister(this._records[idx]);
    this._records.splice(idx, 1);
    const saved = this._persist();
    if (!saved.ok) return { success: false, errors: [saved.error || '保存用户音源配置失败'] };
    return { success: true };
  }

  /**
   * 启用 / 停用。
   * @param {string} id
   * @param {boolean} enabled
   */
  setEnabled(id, enabled) {
    if (!this._loaded) this.load();
    const rec = this._records.find((r) => r.id === id);
    if (!rec) return { success: false, errors: ['未找到该音源'] };
    if (enabled) {
      const built = this._compile(rec.script, { id: rec.id });
      if (!built.ok) {
        rec.lastError = built.errors.join('；');
        rec.enabled = false;
        this._persist();
        return { success: false, errors: built.errors };
      }
      try {
        this._registerBuilt(built, rec);
      } catch (e) {
        rec.lastError = e instanceof Error ? (e.message || '注册失败') : '注册失败';
        rec.enabled = false;
        this._persist();
        return { success: false, errors: [rec.lastError] };
      }
      rec.enabled = true;
      rec.lastError = null;
    } else {
      this._unregister(rec);
      rec.enabled = false;
    }
    rec.updatedAt = Date.now();
    this._persist();
    return { success: true };
  }

  /**
   * 开关「让仅取流 LX 源也出现在搜索来源中」：为仅取流 LX 源注册/注销代理搜索插件。
   * @param {boolean} enabled
   * @returns {{success:boolean, enabled?:boolean, errors?:string[]}}
   */
  setProxySearchEnabled(enabled) {
    if (!this._loaded) this.load();
    this._proxySearchEnabled = !!enabled;
    for (const rec of this._records) {
      if (rec.kind !== 'lx' || !rec.enabled) continue;
      const compiled = this._compiled.get(rec.id);
      if (!compiled || !compiled.runtime) continue;
      const lxRuntime = /** @type {import('./lxSearchPlugin').LxSearchRuntime} */ (/** @type {unknown} */ (compiled.runtime));
      if (createLxSearchPlugin(lxRuntime, null)) continue; // 自带搜索动作的 LX 源不受影响
      const pluginId = `lx:${rec.id}`;
      if (this._proxySearchEnabled) {
        if (!this._registry.has(pluginId)) {
          const proxy = /** @type {ManagedPlugin|null} */ (createLxProxySearchPlugin(lxRuntime, {
            searchFn: /** @type {any} */ (this._searchFn),
            logger: this._logger,
          }));
          if (proxy) {
            this._registry.register(proxy);
            compiled.plugin = proxy;
            compiled.proxy = true;
          }
        }
      } else if (this._registry.has(pluginId)) {
        try { this._registry.unregister(pluginId); } catch (_e) { /* 已无 */ }
        compiled.plugin = null;
        compiled.proxy = false;
      }
    }
    const saved = this._persist();
    if (!saved.ok) return { success: false, errors: [saved.error || '保存用户音源配置失败'] };
    return { success: true, enabled: this._proxySearchEnabled };
  }

  /** 清空 LX 运行时注册表（仅供测试/重建） */
  _resetLxProvidersForTest() {
    clearLxProviders();
  }
}

module.exports = { SourcePluginManager, STORE_VERSION, FILE_NAME, capabilityList };
