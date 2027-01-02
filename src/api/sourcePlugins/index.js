/**
 * 用户音源插件模块入口（单例管理）
 */

'use strict';

const { SourcePluginManager } = require('./manager');

/** @type {SourcePluginManager|null} */
let _manager = null;

/**
 * 初始化并加载已启用用户音源。由主进程启动时调用一次。
 * @param {{userDataDir: string, registry: import('./manager').PluginRegistryLike, request: (url: string, options: object) => Promise<unknown>, hostVersion?: string, logger?: {warn?: (...args: unknown[]) => void, log?: (...args: unknown[]) => void}|null, searchFn?: (platformId: string, keyword: string, page: number) => Promise<unknown[]>}} deps
 */
function initSourcePlugins(deps) {
  _manager = new SourcePluginManager(deps);
  _manager.load();
  return _manager;
}

/** @returns {SourcePluginManager|null} */
function getSourcePlugins() {
  return _manager;
}

/** 仅供测试 */
function _resetForTest() {
  _manager = null;
}

module.exports = { initSourcePlugins, getSourcePlugins, _resetForTest };
