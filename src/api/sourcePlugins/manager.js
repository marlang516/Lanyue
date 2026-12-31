/**
 * 用户音源插件 · 持久化与注册管理
 *
 * 职责：
 *   - 保存用户导入的脚本到 userData/user-sources.json（id / 脚本 / 启停 / 时间）
 *   - 启动时把「已启用且校验通过」的脚本注册进 pluginRegistry（与内置源同一条链路）
 *   - 提供 list / install / remove / setEnabled 给 IPC 与测试
 *
 * 注册进 registry 后，用户源与内置源下游完全同构：搜索聚合、取流、
 * 歌词、来源徽标、健康度都自动生效，不需要任何硬编码分支。
 */

'use strict';

const path = require('path');
const { atomicWriteJson, safeReadJson } = require('../../utils/atomicFile');
const { buildRuntimePlugin } = require('./runtime');

const STORE_VERSION = 1;
const FILE_NAME = 'user-sources.json';

/** 把 plugin 的能力推导结果压成字符串数组（给 UI 展示） */
function capabilityList(plugin) {
  if (!plugin) return [];
  const out = [];
  if (typeof plugin.search === 'function') out.push('search');
  if (typeof plugin.getUrl === 'function') out.push('getUrl');
  if (typeof plugin.getLyrics === 'function') out.push('lyrics');
  if (typeof plugin.getLyricsByTitle === 'function') out.push('lyricsByTitle');
  return out;
}

class SourcePluginManager {
  /**
   * @param {Object} deps
   * @param {string} deps.userDataDir
   * @param {Object} deps.registry   pluginRegistry 实例
   * @param {Function} deps.request  src/api/request.js
   * @param {string} [deps.hostVersion]
   * @param {Object} [deps.logger]
   */
  constructor({ userDataDir, registry, request, hostVersion = '0.0.0', logger = null }) {
    this._file = path.join(userDataDir, FILE_NAME);
    this._registry = registry;
    this._request = request;
    this._hostVersion = hostVersion;
    this._logger = logger;
    /** @type {Array<{id:string,name:string,version:string,script:string,enabled:boolean,installedAt:number,updatedAt:number,lastError:string|null}>} */
    this._records = [];
    /** @type {Map<string, {plugin:Object, meta:Object}>} */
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
      this._warn('读取用户音源配置失败:', (e && e.message) || e);
    }
    const rawList = parsed && Array.isArray(parsed.sources) ? parsed.sources : [];
    let loaded = 0;
    let failed = 0;
    for (const raw of rawList) {
      if (!raw || typeof raw !== 'object') continue;
      if (typeof raw.script !== 'string' || !raw.script.trim()) continue;
      this._records.push({
        id: String(raw.id || ''),
        name: String(raw.name || ''),
        version: String(raw.version || '0.0.0'),
        script: raw.script,
        enabled: raw.enabled !== false,
        installedAt: Number(raw.installedAt) || 0,
        updatedAt: Number(raw.updatedAt) || 0,
        lastError: null,
      });
    }
    for (const rec of this._records) {
      if (!rec.enabled) continue;
      const built = this._compile(rec.script);
      if (!built.ok) {
        rec.lastError = built.errors.join('；');
        failed++;
        continue;
      }
      if (built.meta.id !== rec.id) {
        // 脚本里的 id 被改过：以脚本为准，但保持记录同步
        rec.id = built.meta.id;
      }
      rec.name = built.meta.name;
      rec.version = built.meta.version;
      rec.lastError = null;
      this._register(built.plugin, built.meta);
      loaded++;
    }
    return { loaded, failed };
  }

  /**
   * 编译并校验（不落盘）。
   * @param {string} script
   */
  _compile(script) {
    return buildRuntimePlugin({
      script,
      request: this._request,
      hostVersion: this._hostVersion,
      logger: this._logger,
    });
  }

  _register(plugin, meta) {
    try {
      if (this._registry.has(plugin.id)) this._registry.unregister(plugin.id);
      this._registry.register(plugin);
      this._compiled.set(meta.id, { plugin, meta });
    } catch (e) {
      this._warn(`注册用户音源失败 (${meta.id}):`, (e && e.message) || e);
      throw e;
    }
  }

  _unregister(id) {
    const fullId = `user:${id}`;
    if (this._registry.has(fullId)) {
      try { this._registry.unregister(fullId); } catch (_e) { /* registry 已无该源 */ }
    }
    this._compiled.delete(id);
  }

  _persist() {
    try {
      atomicWriteJson(this._file, {
        version: STORE_VERSION,
        updatedAt: Date.now(),
        sources: this._records.map((r) => ({
          id: r.id,
          name: r.name,
          version: r.version,
          script: r.script,
          enabled: r.enabled,
          installedAt: r.installedAt,
          updatedAt: r.updatedAt,
        })),
      });
      return { ok: true };
    } catch (e) {
      this._warn('保存用户音源配置失败:', (e && e.message) || e);
      return { ok: false, error: '保存用户音源配置失败' };
    }
  }

  _warn(...args) {
    try { if (this._logger && this._logger.warn) this._logger.warn('[user-source]', ...args); } catch (_e) { /* 忽略 */ }
  }

  _summary(rec) {
    const compiled = this._compiled.get(rec.id);
    const plugin = compiled ? compiled.plugin : null;
    return {
      id: rec.id,
      fullId: `user:${rec.id}`,
      name: rec.name || rec.id,
      version: rec.version,
      enabled: !!rec.enabled,
      active: !!plugin,
      error: rec.lastError || null,
      caps: capabilityList(plugin),
      origins: plugin && plugin.hosts ? [...plugin.hosts.origins] : [],
      installedAt: rec.installedAt,
      updatedAt: rec.updatedAt,
    };
  }

  /** 内置音源（供 UI 与用户源并列展示） */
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
   * UI 列表：内置 + 用户。未 load 时先 load。
   * @returns {{builtin:Array<Object>, user:Array<Object>}}
   */
  list() {
    if (!this._loaded) this.load();
    return {
      builtin: this._builtinList(),
      user: this._records.map((r) => this._summary(r)),
    };
  }

  /**
   * 导入（新建或覆盖同 id）并立即启用。
   * @param {string} script
   * @returns {{success:boolean, id?:string, name?:string, updated?:boolean, errors?:string[]}}
   */
  install(script) {
    if (!this._loaded) this.load();
    const built = this._compile(script);
    if (!built.ok) return { success: false, errors: built.errors };
    if (!this._request) return { success: false, errors: ['未配置出网通道'] };
    const now = Date.now();
    const existing = this._records.find((r) => r.id === built.meta.id);
    if (existing) {
      existing.script = script;
      existing.name = built.meta.name;
      existing.version = built.meta.version;
      existing.enabled = true;
      existing.updatedAt = now;
      existing.lastError = null;
    } else {
      this._records.push({
        id: built.meta.id,
        name: built.meta.name,
        version: built.meta.version,
        script,
        enabled: true,
        installedAt: now,
        updatedAt: now,
        lastError: null,
      });
    }
    this._register(built.plugin, built.meta);
    const saved = this._persist();
    if (!saved.ok) return { success: false, errors: [saved.error] };
    return {
      success: true,
      id: built.meta.id,
      name: built.meta.name,
      updated: !!existing,
    };
  }

  /**
   * 删除用户音源（若启用则先注销）。
   * @param {string} id
   */
  remove(id) {
    if (!this._loaded) this.load();
    const idx = this._records.findIndex((r) => r.id === id);
    if (idx < 0) return { success: false, errors: ['未找到该音源'] };
    this._unregister(id);
    this._records.splice(idx, 1);
    const saved = this._persist();
    if (!saved.ok) return { success: false, errors: [saved.error] };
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
      const built = this._compile(rec.script);
      if (!built.ok) {
        rec.lastError = built.errors.join('；');
        rec.enabled = false;
        this._persist();
        return { success: false, errors: built.errors };
      }
      try {
        this._register(built.plugin, built.meta);
      } catch (e) {
        rec.lastError = (e && e.message) || '注册失败';
        rec.enabled = false;
        this._persist();
        return { success: false, errors: [rec.lastError] };
      }
      rec.enabled = true;
      rec.lastError = null;
    } else {
      this._unregister(id);
      rec.enabled = false;
    }
    rec.updatedAt = Date.now();
    this._persist();
    return { success: true };
  }
}

module.exports = { SourcePluginManager, STORE_VERSION, FILE_NAME, capabilityList };
