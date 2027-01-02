/**
 * 同步墓碑（删除传播）—— WebDAV 快照合并用
 *
 * 为什么需要：快照合并是「并集 + 新者胜」，删除不会留下任何痕迹，
 * 于是 A 端删掉的歌单只要 B 端旧快照里还在，下次同步就会复活。
 * 墓碑记录「这个 id 在 ts 时刻被删掉了」，合并时按时间戳与实体对账：
 * 墓碑不旧于实体 ⇒ 实体丢弃；实体在删除之后又被编辑过（updatedAt 更新）
 * ⇒ 视为重新创建，正常保留。
 *
 * 形状（同时是快照里的 data.tombstones）：
 *   {
 *     playlists: { [id]: ts },
 *     templates: { [id]: ts },
 *     history:   { "id:source": ts },
 *   }
 *
 * 不可信来源：墓碑可能来自远端快照（NAS / 他人备份），所以
 *   · 只接受白名单字符的键（并显式挡掉 __proto__ / constructor / prototype，
 *     避免赋值时改到原型）；
 *   · 时间戳必须是有限正数，其它一律丢弃。
 *
 * 本模块是纯函数，无 IO、不依赖 electron，可直接单测。
 */

/** 墓碑保留时长：超过它的墓碑被回收（90 天足够覆盖多设备离线期）。 */
const MAX_AGE_MS = 90 * 24 * 60 * 60 * 1000;

/**
 * @typedef {{ playlists: Record<string, number>, templates: Record<string, number>, history: Record<string, number> }} Tombstones
 */

/** 三类可同步实体。 @type {readonly ('playlists'|'templates'|'history')[]} */
const KINDS = Object.freeze(['playlists', 'templates', 'history']);

/** 键白名单：平台 id / 歌单 id / history 的 id:source 都落在这个字符集里。 */
const KEY_RE = /^[A-Za-z0-9_.@:-]{1,200}$/;
const POLLUTION_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

/** @param {unknown} key @returns {boolean} */
function isSafeKey(key) {
  return typeof key === 'string' && KEY_RE.test(key) && !POLLUTION_KEYS.has(key);
}

/** 空墓碑集。 @returns {Tombstones} */
function emptyTombstones() {
  return { playlists: {}, templates: {}, history: {} };
}

/**
 * 归一化任意来源的墓碑（本地 prefs、远端快照、导入文件）。
 * 非法条目静默丢弃，永不抛错。
 * @param {*} raw
 * @returns {Tombstones}
 */
function normalizeTombstones(raw) {
  const out = emptyTombstones();
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return out;
  const obj = /** @type {Record<string, unknown>} */ (raw);
  for (const kind of KINDS) {
    const src = obj[kind];
    if (!src || typeof src !== 'object' || Array.isArray(src)) continue;
    for (const [key, value] of Object.entries(src)) {
      if (!isSafeKey(key)) continue;
      const ts = Number(value);
      if (Number.isFinite(ts) && ts > 0) out[kind][key] = ts;
    }
  }
  return out;
}

/**
 * 记一条墓碑（同键取较新的时间戳）。
 * @param {*} raw 现有墓碑
 * @param {string} kind
 * @param {string} key
 * @param {unknown} ts
 */
function recordTombstone(raw, kind, key, ts) {
  const out = normalizeTombstones(raw);
  const k = /** @type {'playlists'|'templates'|'history'} */ (kind);
  if (!KINDS.includes(k) || !isSafeKey(key)) return out;
  const n = Number(ts);
  if (!Number.isFinite(n) || n <= 0) return out;
  out[k][key] = Math.max(n, out[k][key] || 0);
  return out;
}

/**
 * 撤销一条墓碑（恢复已删除的条目时用）
 * @param {unknown} raw @param {string} kind @param {string} key @returns {Tombstones}
 */
function clearTombstone(raw, kind, key) {
  const out = normalizeTombstones(raw);
  if (KINDS.includes(/** @type {'playlists'|'templates'|'history'} */ (kind)) && isSafeKey(key)) delete out[/** @type {'playlists'|'templates'|'history'} */ (kind)][key];
  return out;
}

/**
 * 合并两侧墓碑：每键取较新时间戳
 * @param {unknown} a @param {unknown} b @returns {Tombstones}
 */
function mergeTombstones(a, b) {
  const out = normalizeTombstones(a);
  const other = normalizeTombstones(b);
  for (const kind of KINDS) {
    for (const [key, ts] of Object.entries(other[kind])) {
      out[kind][key] = Math.max(out[kind][key] || 0, ts);
    }
  }
  return out;
}

/**
 * 回收过期墓碑（时钟异常时宁可不删：ts 在未来也保留）
 * @param {unknown} raw @param {unknown} now @param {unknown} [maxAgeMs] @returns {Tombstones}
 */
function gcTombstones(raw, now, maxAgeMs = MAX_AGE_MS) {
  const out = emptyTombstones();
  const t = Number(now) || Date.now();
  const age = Number(maxAgeMs) > 0 ? Number(maxAgeMs) : MAX_AGE_MS;
  const norm = normalizeTombstones(raw);
  for (const kind of KINDS) {
    for (const [key, ts] of Object.entries(norm[kind])) {
      if (t - ts <= age) out[kind][key] = ts;
    }
  }
  return out;
}

/**
 * 实体是否已被墓碑宣判删除。
 * 墓碑不旧于实体时间戳 ⇒ 删除有效；实体在那之后又更新过 ⇒ 视为重新创建。
 * @param {*} raw 墓碑
 * @param {string} kind
 * @param {string} key
 * @param {unknown} entityTs 实体的 updatedAt / finishedAt
 * @returns {boolean}
 */
function isTombstoned(raw, kind, key, entityTs) {
  if (!raw || typeof raw !== 'object' || !KINDS.includes(/** @type {'playlists'|'templates'|'history'} */ (kind)) || !isSafeKey(key)) return false;
  const obj = /** @type {Record<string, Record<string, unknown>|undefined>} */ (raw);
  const bucket = obj[/** @type {'playlists'|'templates'|'history'} */ (kind)];
  const ts = Number(bucket && bucket[key]);
  if (!Number.isFinite(ts) || ts <= 0) return false;
  const et = Number(entityTs);
  return ts >= (Number.isFinite(et) ? et : 0);
}

module.exports = {
  MAX_AGE_MS,
  KINDS,
  emptyTombstones,
  normalizeTombstones,
  recordTombstone,
  clearTombstone,
  mergeTombstones,
  gcTombstones,
  isTombstoned,
};
