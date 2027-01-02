/**
 * 系统打开文件 / 拖拽导入 IPC
 *
 * 注册：drain-opened-files / import-audio-files
 * 仅做参数委托；路径校验与元数据解析在 main/importAudioFiles.js。
 */

const { handle } = require('./register');
const { importAudioFiles } = require('../importAudioFiles');
const importedLibrary = require('../../utils/importedLibrary');
const logger = require('../../utils/logger');

/**
 * @param {{openFiles?: {drain: () => string[]}|null, readAudioMetadata?: (p: string) => Promise<Record<string, unknown>>}} [deps]
 */
function register(deps = {}) {
  const openFiles = deps.openFiles || null;
  const readAudioMetadata = typeof deps.readAudioMetadata === 'function'
    ? deps.readAudioMetadata
    : (/** @type {string} */ p) => require('../../utils/localLibrary').readAudioMetadata(p);

  handle('drain-opened-files', async () => ({
    paths: openFiles && typeof openFiles.drain === 'function' ? openFiles.drain() : [],
  }));

  handle('import-audio-files', async (_, paths) => {
    const result = await importAudioFiles(paths, { readAudioMetadata, logger });
    if (result.songs.length) {
      try {
        await importedLibrary.add(result.songs);
      } catch (e) {
        // 曲库落盘失败不影响本次入队/播放，下次导入仍会重试
        logger.warn('[import-audio-files] 写入导入曲库失败:', e instanceof Error ? e.message : e);
      }
    }
    return result;
  });
}

module.exports = register;
