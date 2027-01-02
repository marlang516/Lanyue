/**
 * 墓碑的本机存储（prefs 键 syncTombstones）
 *
 * utils/syncTombstones 是纯函数；这里只负责「读 prefs → 迁移 → 写回」，
 * 供删除 / 恢复类 IPC 与云同步使用。
 *
 * 该键不进渲染层可写的 prefs 白名单：墓碑只由主进程在真实删除发生时记，
 * 渲染层若能伪造墓碑，就能隔空删掉其它设备的歌单。
 */

const prefs = require('../utils/prefs');
const { recordTombstone, clearTombstone, gcTombstones } = require('../utils/syncTombstones');

const PREF_KEY = 'syncTombstones';

/** 当前墓碑（顺手回收过期项）。 */
function getTombstones(now = Date.now()) {
  return gcTombstones(prefs.get(PREF_KEY), now);
}

/** 记一条墓碑并落盘（防抖由 prefs 负责）。 */
/** @param {string} kind @param {string} key @param {number} [ts] */
function recordTombstoneFor(kind, key, ts = Date.now()) {
  const next = recordTombstone(getTombstones(ts), kind, key, ts);
  prefs.set(PREF_KEY, next);
  return next;
}

/** 撤销一条墓碑（恢复条目时调用）。 */
/** @param {string} kind @param {string} key */
function clearTombstoneFor(kind, key) {
  const next = clearTombstone(getTombstones(), kind, key);
  prefs.set(PREF_KEY, next);
  return next;
}

module.exports = { PREF_KEY, getTombstones, recordTombstoneFor, clearTombstoneFor };
