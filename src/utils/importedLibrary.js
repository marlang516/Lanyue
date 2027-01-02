'use strict';
/**
 * 导入到曲库的外来音频（文件关联 / 拖拽）。
 *
 * 曲库索引 bookkeeping 以「一个扫描目录」为单位（incrementalScan 会把不在目录里的
 * 条目清掉），外部导入的单文件若混进 library-index.json 会被下一次扫描抹除。
 * 因此单独落一份 imported-library.json，读取曲库时与扫描结果按 filePath 合并去重。
 * 文件 IO 一律异步（主进程即 UI 线程），写入走原子落盘。
 */
const path = require('path');
const { atomicWriteJsonAsync, safeReadJsonAsync } = require('./atomicFile');

const MAX_IMPORTED = 2000;
/** @type {string|null} */
let _userDataPath = null;

/** @param {string} userDataPath */
function init(userDataPath) {
  _userDataPath = userDataPath;
}

function _dir() {
  if (_userDataPath) return _userDataPath;
  const { app } = require('electron');
  return app.getPath('userData');
}

function _file() {
  return path.join(_dir(), 'imported-library.json');
}

/** @returns {Promise<any[]>} */
async function load() {
  try {
    const res = await safeReadJsonAsync(_file());
    if (!res.ok || res.empty) return [];
    const data = res.data;
    const songs = Array.isArray(data) ? data : (data && Array.isArray(/** @type {{songs?: unknown}} */ (data).songs) ? /** @type {{songs: unknown[]}} */ (data).songs : []);
    return songs.filter((s) => {
      const song = /** @type {{filePath?: unknown}|null|undefined} */ (s);
      return song && typeof song.filePath === 'string' && song.filePath;
    });
  } catch (_e) {
    return [];
  }
}

/**
 * 并入导入曲目：按 filePath 去重（保留较新的条目），超上限丢最旧的。
 * 读-改-写整段事务串行执行：两个并发导入（两次拖放 / 同时打开多个文件）
 * 不能各自读到同一份旧表再覆盖对方的合并结果。
 * @param {any[]} songs
 * @returns {Promise<{ added: number, total: number }>}
 */
function add(songs) {
  const job = _writeChain.then(() => addNow(songs));
  _writeChain = job.then(() => undefined, () => undefined);
  return job;
}

/**
 * 从导入曲库移除（文件被删除/移入回收站后调用，避免刷新曲库时复活）
 * @param {string} filePath
 */
function remove(filePath) {
  const job = _writeChain.then(() => removeNow(filePath));
  _writeChain = job.then(() => undefined, () => undefined);
  return job;
}

let _writeChain = Promise.resolve();

/**
 * @param {unknown[]} songs
 */
async function addNow(songs) {
  const incoming = (Array.isArray(songs) ? songs : [])
    .filter((s) => {
      const song = /** @type {{filePath?: unknown}|null|undefined} */ (s);
      return song && typeof song.filePath === 'string' && song.filePath;
    })
    .map((s) => /** @type {{filePath: string}} */ (s));
  if (!incoming.length) return { added: 0, total: (await load()).length };
  const existing = await load();
  const isWin = process.platform === 'win32';
  /** @param {string} p */
  const keyOf = (p) => (isWin ? p.toLowerCase() : p);
  const byPath = new Map(existing.map((s) => [keyOf(s.filePath), s]));
  let added = 0;
  for (const s of incoming) {
    const k = keyOf(s.filePath);
    if (!byPath.has(k)) added++;
    byPath.set(k, s);
  }
  let merged = [...byPath.values()];
  if (merged.length > MAX_IMPORTED) merged = merged.slice(merged.length - MAX_IMPORTED);
  await atomicWriteJsonAsync(_file(), { songs: merged, updatedAt: Date.now() });
  return { added, total: merged.length };
}

/**
 * @param {string} filePath
 */
async function removeNow(filePath) {
  if (typeof filePath !== 'string' || !filePath) return { removed: 0 };
  const existing = await load();
  const isWin = process.platform === 'win32';
  /** @param {string} p */
  const keyOf = (p) => (isWin ? p.toLowerCase() : p);
  const target = keyOf(filePath);
  const next = existing.filter((s) => keyOf(s.filePath) !== target);
  const removed = existing.length - next.length;
  if (removed > 0) {
    await atomicWriteJsonAsync(_file(), { songs: next, updatedAt: Date.now() });
  }
  return { removed };
}

module.exports = { init, load, add, remove, MAX_IMPORTED };
