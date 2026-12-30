'use strict';

/**
 * 诊断包导出 IPC —— export-diagnostics
 *
 * 组装根（src/main/ipc/index.js）注入 showSaveDialog / getAppVersion，
 * 本文件只负责把真实模块（prefs / history / pluginRegistry / cookie 适配器 / logger）
 * 接到 utils/diagnosticsBundle.js 的纯编排函数上，不在本层写业务判据。
 */

const os = require('node:os');
const { handle } = require('./register');
const prefs = require('../../utils/prefs');
const history = require('../../utils/history');
const logger = require('../../utils/logger');
const fsa = require('../../utils/fsAsync');
const api = require('../../api');
const { getLoggedInSources } = require('./playlist/infra/cookie');
const diag = require('../../utils/diagnosticsBundle');

/**
 * @param {Object} options
 */
function register(options = {}) {
  const ports = {
    showSaveDialog: typeof options.showSaveDialog === 'function' ? options.showSaveDialog : null,
    now: () => new Date(),
    getAppInfo: () => ({
      app: 'Lanyue',
      version: typeof options.getAppVersion === 'function' ? options.getAppVersion() : '',
      electron: process.versions.electron,
      chrome: process.versions.chrome,
      node: process.versions.node,
      platform: `${process.platform} (${os.type()} ${os.release()})`,
      arch: process.arch,
    }),
    listPlatforms: async () => {
      try {
        const list = (api.registry && api.registry.toClientPayload()) || [];
        return Array.isArray(list) ? list.map((p) => ({ id: p.id, name: p.name || p.id })) : [];
      } catch (_e) {
        return [];
      }
    },
    getLoggedInSources,
    getPrefsAll: () => (prefs.getAll ? prefs.getAll() : {}),
    getHistoryStats: () => {
      try { return history.stats(); } catch (_e) { return {}; }
    },
    // FR-E2：崩溃/异常退出摘要（只含计数、文件名、大小、时间；不含绝对路径）
    getCrashInfo: async () => {
      try {
        if (typeof options.getCrashInfo === 'function') return await options.getCrashInfo();
      } catch (_e) { /* 摘要失败不影响诊断包其余部分 */ }
      return {};
    },
    getLogPaths: () => {
      const st = logger.logFileState();
      return st && st.path ? [st.path, st.path + '.1'] : [];
    },
    writeText: (filePath, text) => fsa.writeText(filePath, text),
  };

  handle('export-diagnostics', async () => diag.exportDiagnosticsFlow(ports));
}

module.exports = { register };
