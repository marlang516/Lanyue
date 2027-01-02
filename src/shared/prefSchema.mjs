/**
 * prefs 键的唯一 schema（键名 / 类型 / 默认值 / 校验 / 归属）
 *
 * 改造前同一个键的事实散在 5 处：ipc/prefs.js 的读写两张白名单、
 * cloudSync 的导入导出清单、dataMigration 的废弃键、渲染层调用点里的字面量
 * 默认值 —— 靠 test/prefs-whitelist.test.js 的双向 grep 对账兜着。
 * 现在所有集合与默认值都从这张表派生：
 *   · WRITABLE_PREF_KEYS / READABLE_PREF_KEYS   → ipc/prefs.js 的两张 Set
 *   · NONPORTABLE_PREF_KEYS / IMPORTABLE_PREF_KEYS → ipc/cloudSync.js
 *   · DEPRECATED_PREF_KEYS                      → utils/dataMigration.js
 *   · SECRET_PREF_KEYS / DIR_PREF_KEYS          → utils/prefs.js / main/approvedDirs.js
 *   · 默认值与类型校验                           → 渲染层 core/prefs.ts 与 set-pref
 *
 * 纯 ESM + 零依赖（只读纯数据模块），主进程 require 与渲染层 import 共用。
 */

import {
  LYRIC_FONT_SIZE_DEFAULT,
  LYRIC_FONT_FAMILY_DEFAULT,
  LYRIC_FONT_FAMILIES,
  DESKTOP_LYRIC_LAYOUT_DEFAULT,
  DESKTOP_LYRIC_LAYOUTS,
  IMMERSIVE_LYRIC_MODE_DEFAULT,
  IMMERSIVE_LYRIC_MODES,
} from './lyricLook.mjs';

/**
 * 值类型：
 *   bool / int / num / str / enum / numArray / arr / json
 * @typedef {'bool'|'int'|'num'|'str'|'enum'|'numArray'|'arr'|'json'} PrefKind
 */

/**
 * @typedef {{
 *   kind: PrefKind,
 *   def: any,
 *   values?: readonly string[],
 *   nullable?: boolean,
 *   owner?: 'renderer'|'main'|'both',
 *   read?: boolean,
 *   write?: boolean,
 *   portable?: boolean,
 *   secret?: boolean,
 *   dir?: boolean,
 *   deprecated?: boolean,
 *   importableInternal?: boolean,
 * }} PrefSpec
 */

/**
 * @param {PrefKind} kind
 * @param {any} def
 * @param {Partial<PrefSpec>} [flags]
 * @returns {Readonly<PrefSpec>}
 */
function spec(kind, def, flags = {}) {
  return Object.freeze({ kind, def, ...flags });
}

/** @type {Record<string, PrefSpec>} */
const RAW_SCHEMA = {
  // ── 渲染层读写的键 ─────────────────────────────────────
  saveDir: spec('str', '', { owner: 'both', read: true, write: true, dir: true }),
  localDirPath: spec('str', '', { owner: 'both', read: true, write: true, dir: true }),
  theme: spec('enum', 'light', { values: ['light', 'dark'], owner: 'renderer', read: true, write: true }),
  language: spec('enum', 'zh', { values: ['zh', 'zh-Hant', 'en'], owner: 'renderer', read: true, write: true }),
  quality: spec('enum', 'standard', { values: ['standard', 'hq', 'lossless'], owner: 'both', read: true, write: true }),
  playerVolume: spec('num', 0.8, { owner: 'renderer', read: true, write: true }),
  playbackRate: spec('num', 1, { owner: 'renderer', read: true, write: true }),
  lyricOffset: spec('num', 0, { owner: 'renderer', read: true, write: true }),
  recentlyPlayed: spec('json', '', { owner: 'renderer', read: true, write: true }),
  lyricFontScale: spec('num', LYRIC_FONT_SIZE_DEFAULT, { owner: 'renderer', read: true, write: true }),
  lyricFontFamily: spec('enum', LYRIC_FONT_FAMILY_DEFAULT, {
    values: LYRIC_FONT_FAMILIES, owner: 'renderer', read: true, write: true,
  }),
  desktopLyricLayout: spec('enum', DESKTOP_LYRIC_LAYOUT_DEFAULT, {
    values: DESKTOP_LYRIC_LAYOUTS, owner: 'both', read: true, write: true,
  }),
  immersiveLyricMode: spec('enum', IMMERSIVE_LYRIC_MODE_DEFAULT, {
    values: IMMERSIVE_LYRIC_MODES, owner: 'renderer', read: true, write: true,
  }),
  crossfadeMs: spec('num', 0, { owner: 'renderer', read: true, write: true }),
  singleSourceHandoff: spec('bool', false, { owner: 'renderer', read: true, write: true }),
  gaplessEnabled: spec('bool', true, { owner: 'renderer', read: true, write: true }),
  coverParticles: spec('bool', false, { owner: 'renderer', read: true, write: true }),
  spectrumAtmosphere: spec('bool', false, { owner: 'renderer', read: true, write: true }),
  heartbeatEnabled: spec('bool', false, { owner: 'renderer', read: true, write: true }),
  sleepTimerMinutes: spec('int', 0, { owner: 'renderer', read: true, write: true }),
  betaUpdatesEnabled: spec('bool', false, { owner: 'both', read: true, write: true }),
  eqPreset: spec('str', 'flat', { owner: 'renderer', read: true, write: true }),
  eqGains: spec('numArray', [0, 0, 0, 0, 0], { owner: 'renderer', read: true, write: true }),
  eqBypass: spec('bool', false, { owner: 'renderer', read: true, write: true }),
  replayGainMode: spec('enum', 'off', { values: ['off', 'track', 'album', 'smart'], owner: 'renderer', read: true, write: true }),

  // ── 主进程自己维护的键（设置页或导入流程写，主进程读）────
  concurrency: spec('int', 3, { owner: 'main', write: true }),
  perSourceConcurrency: spec('int', 2, { owner: 'main', write: true }),
  maxAttempts: spec('int', 2, { owner: 'main', write: true }),
  speedLimit: spec('num', 0, { owner: 'main', write: true }),
  namingTemplate: spec('str', '{artist} - {title}', { owner: 'main', write: true }),
  notifications: spec('bool', true, { owner: 'main', write: true }),
  qualityPolicyRules: spec('arr', [], { owner: 'main', write: true }),
  crossSourceAutoFallback: spec('bool', true, { owner: 'main', write: true }),
  fallbackDisabledPlatforms: spec('arr', [], { owner: 'main', write: true }),
  clipboardWatch: spec('bool', false, { owner: 'main', write: true }),
  globalShortcuts: spec('bool', true, { owner: 'main', write: true }),
  shortcutPlayPause: spec('str', 'MediaPlayPause', { owner: 'main', write: true }),
  shortcutPrev: spec('str', 'MediaPreviousTrack', { owner: 'main', write: true }),
  shortcutNext: spec('str', 'MediaNextTrack', { owner: 'main', write: true }),
  shortcutShowHide: spec('str', '', { owner: 'main', write: true }),
  playProgressMap: spec('json', {}, { owner: 'both', write: true }),
  downloadTemplates: spec('arr', [], { owner: 'both', write: true }),
  searchHistory: spec('arr', [], { owner: 'main', write: true }),

  // ── 听歌记录凭证（加密落盘；读侧只回布尔）───────────────
  lastfmApiSecret: spec('str', '', { owner: 'main', read: true, write: true, secret: true, portable: false }),
  lastfmSessionKey: spec('str', '', { owner: 'main', read: true, write: true, secret: true, portable: false }),
  listenbrainzToken: spec('str', '', { owner: 'main', read: true, write: true, secret: true, portable: false }),

  // ── 主进程内部数据键（不走 set-pref，云同步单独搬运）────
  userPlaylists: spec('arr', [], { owner: 'main', importableInternal: true }),
  activeDownloadTemplate: spec('json', null, { owner: 'main', nullable: true, importableInternal: true }),
  playlistTrash: spec('arr', [], { owner: 'main' }),

  // ── 本机配置 / 凭证：可写但不随备份迁移 ───────────────
  webdavUrl: spec('str', '', { owner: 'main', portable: false }),
  webdavUser: spec('str', '', { owner: 'main', portable: false }),
  webdavPass: spec('str', '', { owner: 'main', portable: false }),
  webdavLastSyncAt: spec('num', null, { owner: 'main', nullable: true, portable: false }),
  webdavAllowInsecure: spec('bool', false, { owner: 'main', portable: false }),
  webdavInsecureGrants: spec('arr', [], { owner: 'main', portable: false }),
  mcpToken: spec('str', '', { owner: 'main', portable: false }),
  mcpEnabled: spec('bool', false, { owner: 'main' }),
  mcpPort: spec('int', 0, { owner: 'main' }),
  syncTombstones: spec('json', null, { owner: 'main', nullable: true, portable: false }),

  // ── 听歌记录账号状态（本机，不随备份迁移）──────────────
  lastfmEnabled: spec('bool', false, { owner: 'main', portable: false }),
  lastfmApiKey: spec('str', '', { owner: 'main', portable: false }),
  lastfmUsername: spec('str', '', { owner: 'main', portable: false }),
  lastfmPendingToken: spec('str', '', { owner: 'main', portable: false }),
  listenbrainzEnabled: spec('bool', false, { owner: 'main', portable: false }),
  listenbrainzUsername: spec('str', '', { owner: 'main', portable: false }),
  scrobbleQueue: spec('arr', [], { owner: 'main', portable: false }),

  // ── 文件级内部标记 ───────────────────────────────────
  prefsVersion: spec('int', 0, { owner: 'main' }),

  // ── 已下线功能遗留键：迁移时清理，不得回流 ─────────────
  aiMusicApiKey: spec('json', null, { owner: 'main', nullable: true, deprecated: true }),
  aiProvider: spec('json', null, { owner: 'main', nullable: true, deprecated: true }),
  aiProviderModel: spec('json', null, { owner: 'main', nullable: true, deprecated: true }),
  convertOutputDir: spec('json', null, { owner: 'main', nullable: true, deprecated: true }),
  convertLoudnorm: spec('json', null, { owner: 'main', nullable: true, deprecated: true }),
  subscriptionCheckIntervalHours: spec('json', null, { owner: 'main', nullable: true, deprecated: true }),
};

/** @type {Readonly<Record<string, Readonly<PrefSpec>>>} */
export const PREF_SCHEMA = Object.freeze(RAW_SCHEMA);

/** 全部键名（含内部/废弃键） */
export const PREF_KEYS = Object.freeze(Object.keys(PREF_SCHEMA));

/**
 * @param {(s: Readonly<PrefSpec>, k: string) => boolean} predicate
 * @returns {readonly string[]}
 */
function keysWhere(predicate) {
  return Object.freeze(Object.keys(PREF_SCHEMA).filter((k) => predicate(PREF_SCHEMA[k], k)));
}

/** set-pref 写侧白名单 */
export const WRITABLE_PREF_KEYS = new Set(keysWhere((s) => s.write === true));
/** get-pref 读侧白名单 */
export const READABLE_PREF_KEYS = new Set(keysWhere((s) => s.read === true));
/** 凭证级键（safeStorage 加密；读侧只回布尔） */
export const SECRET_PREF_KEYS = new Set(keysWhere((s) => s.secret === true));
/** 目录型键（写入前必须过 approvedDirs） */
export const DIR_PREF_KEYS = new Set(keysWhere((s) => s.dir === true));
/** 不随备份迁移的键 */
export const NONPORTABLE_PREF_KEYS = new Set(keysWhere((s) => s.portable === false));
/** 云同步导入允许写入的键 */
export const IMPORTABLE_PREF_KEYS = new Set(keysWhere(
  (s) => s.portable !== false && (s.write === true || s.importableInternal === true),
));
/** 已下线功能遗留键（迁移清理） */
export const DEPRECATED_PREF_KEYS = new Set(keysWhere((s) => s.deprecated === true));

/**
 * 键的默认值。未知键返回 undefined（调用方自己的 fallback 继续生效）。
 * @param {string} key
 * @returns {any}
 */
export function prefDefault(key) {
  const s = PREF_SCHEMA[key];
  return s ? s.def : undefined;
}

/**
 * 值是否符合 schema 的类型约束。
 * @param {string} key
 * @param {unknown} value
 * @returns {boolean}
 */
export function validatePrefValue(key, value) {
  const s = PREF_SCHEMA[key];
  if (!s) return false;
  if (value === null) return s.nullable === true;
  if (value === undefined) return true; // set(null) 删除键；undefined 视为清除
  switch (s.kind) {
    case 'bool':
      return typeof value === 'boolean';
    case 'int':
      return typeof value === 'number' && Number.isInteger(value);
    case 'num':
      return typeof value === 'number' && Number.isFinite(value);
    case 'str':
      return typeof value === 'string';
    case 'enum':
      return typeof value === 'string' && (s.values || []).includes(value);
    case 'numArray':
      return Array.isArray(value) && value.every((v) => typeof v === 'number' && Number.isFinite(v));
    case 'arr':
      return Array.isArray(value);
    case 'json':
      return typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean'
        || Array.isArray(value) || (typeof value === 'object' && value !== null);
    default:
      return false;
  }
}

/**
 * 结构化克隆后作为 schema 默认值使用，避免调用方改坏共享数组/对象。
 * @param {string} key
 * @returns {any}
 */
export function clonePrefDefault(key) {
  const def = prefDefault(key);
  if (def === null || typeof def !== 'object') return def;
  return structuredClone(def);
}
