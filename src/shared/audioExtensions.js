'use strict';
/**
 * 可导入/可关联的音频扩展名（打包配置与主进程打开文件共用同一份清单）。
 *
 * 直接从 audioFormats.mjs 的 AUDIO_EXTS 派生：能进曲库的格式才值得注册文件关联 /
 * 允许拖入导入 —— 关联了却识别不了的格式只会让用户双击/拖入后吃闭门羹。
 * 之前这里手抄了一份旧清单，扫描格式表扩了 OPUS/AIFF/APE 后没跟上，拖入直接被当成
 * 非音频忽略；现在两份清单共处一源，不再各自维护。
 */
const { AUDIO_EXTS } = require('./audioFormats.mjs');

const AUDIO_EXTENSIONS = Object.freeze([...AUDIO_EXTS]);

/** @param {unknown} p */
function isAudioExt(p) {
  if (typeof p !== 'string') return false;
  const dot = p.lastIndexOf('.');
  if (dot < 0) return false;
  return AUDIO_EXTS.has(p.slice(dot).toLowerCase());
}

module.exports = { AUDIO_EXTENSIONS, AUDIO_EXTS, isAudioExt };
