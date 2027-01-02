'use strict';
/**
 * 把外部音频文件解析为可进播放队列的本地曲目（文件关联 / 拖拽导入共用）。
 *
 * 安全边界：拖拽与文件关联是用户显式把文件交给应用，路径可能位于任意目录。
 * 这里不把目录加入 approvedDirs（那会连带放开整棵目录的写权限），只对
 * 扩展名属于音频清单、真实存在且大小合理的文件做一次只读解析。
 */
const path = require('path');
const fsp = require('fs').promises;
const { isAudioPath } = require('./openFiles');
const { localTrackId } = require('../shared/localTrackId.mjs');

const MAX_IMPORT_FILES = 200;
const MAX_PATH_LEN = 1024;
const MAX_FILE_BYTES = 1024 * 1024 * 1024;

/**
 * @param {unknown} paths
 * @param {{ readAudioMetadata?: (p: string) => Promise<any>, logger?: { warn?: (...a: any[]) => void } }} [deps]
 * @returns {Promise<{ songs: any[], ignored: number }>}
 */
async function importAudioFiles(paths, deps = {}) {
  const readAudioMetadata = deps.readAudioMetadata;
  if (typeof readAudioMetadata !== 'function') {
    throw new Error('importAudioFiles: 缺少 readAudioMetadata 依赖');
  }
  const logger = deps.logger || {};
  const input = Array.isArray(paths) ? paths : [];
  const list = input.slice(0, MAX_IMPORT_FILES);
  const songs = [];
  let ignored = Math.max(0, input.length - list.length);
  const seen = new Set();
  const isWin = process.platform === 'win32';

  for (const raw of list) {
    if (typeof raw !== 'string' || raw.length > MAX_PATH_LEN || !isAudioPath(raw)) {
      ignored++;
      continue;
    }
    const resolved = path.resolve(raw);
    const key = isWin ? resolved.toLowerCase() : resolved;
    if (seen.has(key)) {
      ignored++;
      continue;
    }
    seen.add(key);
    let st;
    try {
      st = await fsp.stat(resolved);
    } catch (_e) {
      ignored++;
      continue;
    }
    if (!st.isFile() || st.size <= 0 || st.size > MAX_FILE_BYTES) {
      ignored++;
      continue;
    }
    try {
      const meta = await readAudioMetadata(resolved);
      if (!meta || meta.error) {
        ignored++;
        continue;
      }
      songs.push({
        ...meta,
        source: 'local',
        id: localTrackId(resolved),
        filePath: resolved,
        duration: Number(meta.durationMs) > 0 ? Number(meta.durationMs) : 0,
      });
    } catch (e) {
      ignored++;
      if (typeof logger.warn === 'function') {
        logger.warn('[import-audio-files] 读取元数据失败:', e instanceof Error ? e.message : e);
      }
    }
  }

  return { songs, ignored };
}

module.exports = { importAudioFiles, MAX_IMPORT_FILES, MAX_PATH_LEN };
