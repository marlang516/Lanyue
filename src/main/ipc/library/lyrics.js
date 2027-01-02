/**
 * 本地音乐库 IPC · 歌词域
 * 注册：read-local-lrc / write-local-lrc / batch-fetch-lyrics
 * 仅做参数校验 + 委托 domain；不直接触碰 electron/context/fsAsync。
 */

const { handle } = require('../register');
const { isValidPath, isInAllowedDir } = require('./sandbox');

/** @param {{ lyrics: ReturnType<typeof import('./domain/lyrics')> }} deps */
function register(deps) {
  const { lyrics } = deps;

  // 读取本地 LRC 歌词
  handle('read-local-lrc', async (_, filePath) => {
    try {
      if (!filePath || typeof filePath !== 'string') return { lrc: '', source: '' };
      if (!/\.(mp3|flac|m4a|aac|ogg|wav)$/i.test(filePath)) return { lrc: '', source: '' };
      if (!isInAllowedDir(filePath)) return { lrc: '', error: '路径不可访问' };
      return await lyrics.readLocalLrc(filePath);
    } catch (e) {
      return { lrc: '', error: e instanceof Error ? e.message : String(e), source: '' };
    }
  });

  // 写入 LRC 歌词到同目录 sidecar 文件（渲染层位置参数：api.writeLocalLrc(filePath, lrc)）
  handle('write-local-lrc', async (_, filePath, lrc) => {
    try {
      if (!isValidPath(filePath) || !isInAllowedDir(filePath)) return { success: false, error: '路径不可访问' };
      return await lyrics.writeLocalLrc(filePath, lrc);
    } catch (e) {
      return { success: false, error: e instanceof Error ? e.message : String(e) };
    }
  });

  // 批量获取歌词（按 title/artist 搜索网易云，写入 sidecar）
  // 逐曲沙箱校验与循环都在 domain：IPC 通道与 job runner 共用同一实现。
  handle('batch-fetch-lyrics', (_, songs) => lyrics.fetchBatch(songs));
}

module.exports = register;
