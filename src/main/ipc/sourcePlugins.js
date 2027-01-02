/**
 * 音源插件 IPC
 *
 * 注册：source-plugins-list / source-plugins-import /
 *       source-plugins-remove / source-plugins-set-enabled
 *
 * 业务逻辑全部在 api/sourcePlugins（校验 + 沙箱运行时 + 持久化 + registry 注册），
 * 这里只做薄接线。
 */

'use strict';

const fs = require('fs');
const { handle } = require('./register');
const logger = require('../../utils/logger');
const { getSourcePlugins } = require('../../api/sourcePlugins');

const MAX_SCRIPT_BYTES = 200 * 1024;

function _mgr() {
  const m = getSourcePlugins();
  if (!m) throw new Error('用户音源管理器尚未初始化');
  return m;
}

function register() {
  handle('source-plugins-list', () => {
    try {
      return _mgr().list();
    } catch (e) {
      logger.warn('[source-plugins] list 失败:', (e instanceof Error && e.message) || e);
      return { builtin: [], user: [], error: (e instanceof Error && e.message) || '读取音源列表失败' };
    }
  });

  // 系统文件对话框选择单个 .js 音源脚本并读回文本（只读，用户确认前不导入）
  handle('source-plugins-pick-file', async () => {
    try {
      const { dialog } = require('electron');
      const win = require('../context').getMainWindow && require('../context').getMainWindow();
      const res = await dialog.showOpenDialog(/** @type {import('electron').BaseWindow} */ (/** @type {unknown} */ (win || undefined)), {
        title: '选择用户音源脚本',
        properties: ['openFile'],
        filters: [{ name: '音源脚本', extensions: ['js', 'cjs', 'txt'] }],
      });
      if (!res || res.canceled || !Array.isArray(res.filePaths) || !res.filePaths.length) {
        return { canceled: true };
      }
      const filePath = res.filePaths[0];
      const stat = fs.statSync(filePath);
      if (!stat.isFile()) return { ok: false, error: '所选路径不是文件' };
      if (stat.size > MAX_SCRIPT_BYTES) return { ok: false, error: `脚本过大（上限 ${Math.floor(MAX_SCRIPT_BYTES / 1024)} KB）` };
      const script = fs.readFileSync(filePath, 'utf8');
      return { ok: true, name: require('path').basename(filePath), script };
    } catch (e) {
      logger.warn('[source-plugins] 选择文件失败:', (e instanceof Error && e.message) || e);
      return { ok: false, error: (e instanceof Error && e.message) || '读取文件失败' };
    }
  });

  handle('source-plugins-import', (_, script) => {
    try {
      return _mgr().install(String(script || ''));
    } catch (e) {
      return { success: false, errors: [(e instanceof Error && e.message) || '导入失败'] };
    }
  });

  handle('source-plugins-remove', (_, id) => {
    try {
      return _mgr().remove(String(id || ''));
    } catch (e) {
      return { success: false, errors: [(e instanceof Error && e.message) || '删除失败'] };
    }
  });

  handle('source-plugins-set-enabled', (_, id, enabled) => {
    try {
      return _mgr().setEnabled(String(id || ''), enabled === true);
    } catch (e) {
      return { success: false, errors: [(e instanceof Error && e.message) || '切换失败'] };
    }
  });

  handle('source-plugins-set-proxy-search', (_, enabled) => {
    try {
      return _mgr().setProxySearchEnabled(enabled === true);
    } catch (e) {
      return { success: false, errors: [(e instanceof Error && e.message) || '切换失败'] };
    }
  });

  handle('source-plugins-catalog-list', () => {
    try {
      return _mgr().catalogList();
    } catch (e) {
      logger.warn('[source-plugins] 读取音源目录失败:', (e instanceof Error && e.message) || e);
      return [];
    }
  });

  // 在线目录一键安装：运行时从目录地址拉取脚本，校验通过后才落盘
  handle('source-plugins-catalog-install', async (_, id) => {
    try {
      return await _mgr().installFromCatalog(String(id || ''));
    } catch (e) {
      return { success: false, errors: [(e instanceof Error && e.message) || '安装失败'] };
    }
  });
}

module.exports = { register };
