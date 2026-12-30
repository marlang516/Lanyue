'use strict';
/**
 * 可导入/可关联的音频扩展名（打包配置与主进程打开文件共用同一份清单）。
 *
 * 与 src/utils/localLibrary.js 的 AUDIO_EXTS 保持一致：能进曲库的格式
 * 才值得注册文件关联 —— 关联了却播不了的格式只会让用户双击后吃闭门羹。
 */
const AUDIO_EXTENSIONS = Object.freeze(['.mp3', '.flac', '.m4a', '.ogg', '.wav', '.wma']);
const AUDIO_EXTS = new Set(AUDIO_EXTENSIONS);

/** @param {unknown} p */
function isAudioExt(p) {
  if (typeof p !== 'string') return false;
  const dot = p.lastIndexOf('.');
  if (dot < 0) return false;
  return AUDIO_EXTS.has(p.slice(dot).toLowerCase());
}

module.exports = { AUDIO_EXTENSIONS, AUDIO_EXTS, isAudioExt };
