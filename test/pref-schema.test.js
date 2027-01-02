/**
 * prefs schema 单点事实源的守护
 *
 * 1) 每个键都有 kind/def 且 def 通过自己的类型校验；
 * 2) 各处键集合（写/读/凭证/目录/不迁移/可导入/废弃）确实从 schema 派生；
 * 3) schema 默认值与渲染层/主进程既有缺省值一致（不改变用户可见语义）；
 * 4) 旧数据迁移（eqSettings 展开、废弃键清理、保留未知键）兼容且幂等。
 */
const test = require('node:test');
const assert = require('node:assert');

const schema = require('../src/shared/prefSchema.mjs');
const prefsUtils = require('../src/utils/prefs');
const approvedDirs = require('../src/main/approvedDirs');
const dataMigration = require('../src/utils/dataMigration');
const ipcPrefs = require('../src/main/ipc/prefs');
const cloudSync = require('../src/main/ipc/cloudSync');

const {
  PREF_SCHEMA,
  PREF_KEYS,
  WRITABLE_PREF_KEYS,
  READABLE_PREF_KEYS,
  SECRET_PREF_KEYS,
  DIR_PREF_KEYS,
  NONPORTABLE_PREF_KEYS,
  IMPORTABLE_PREF_KEYS,
  DEPRECATED_PREF_KEYS,
  prefDefault,
  validatePrefValue,
} = schema;

test('每个 schema 键都有合法 kind 与通过校验的默认值', () => {
  const kinds = new Set(['bool', 'int', 'num', 'str', 'enum', 'numArray', 'arr', 'json']);
  for (const key of PREF_KEYS) {
    const s = PREF_SCHEMA[key];
    assert.ok(kinds.has(s.kind), `${key}: 未知 kind ${s.kind}`);
    assert.ok(validatePrefValue(key, s.def), `${key}: 默认值 ${JSON.stringify(s.def)} 不符合 ${s.kind}`);
    if (s.kind === 'enum') {
      assert.ok(Array.isArray(s.values) && s.values.includes(s.def), `${key}: 默认值不在 enum values 里`);
    }
  }
});

test('类型校验：接受合法值、拒绝错类型', () => {
  assert.strictEqual(validatePrefValue('theme', 'dark'), true);
  assert.strictEqual(validatePrefValue('theme', 'neon'), false);
  assert.strictEqual(validatePrefValue('gaplessEnabled', true), true);
  assert.strictEqual(validatePrefValue('gaplessEnabled', 'true'), false);
  assert.strictEqual(validatePrefValue('eqGains', [0, 1, 2, 3, 4]), true);
  assert.strictEqual(validatePrefValue('eqGains', ['0']), false);
  assert.strictEqual(validatePrefValue('playerVolume', 0.8), true);
  assert.strictEqual(validatePrefValue('playerVolume', Number.NaN), false);
  assert.strictEqual(validatePrefValue('nope-not-a-key', 'x'), false);
  assert.strictEqual(validatePrefValue('activeDownloadTemplate', null), true, 'nullable 键允许 null');
  assert.strictEqual(validatePrefValue('theme', null), false);
});

test('各处键集合都由同一张 schema 派生', () => {
  assert.strictEqual(ipcPrefs.ALLOWED_PREF_KEYS, WRITABLE_PREF_KEYS);
  assert.strictEqual(ipcPrefs.READABLE_PREF_KEYS, READABLE_PREF_KEYS);
  assert.strictEqual(prefsUtils.SECRET_KEYS, SECRET_PREF_KEYS);
  assert.deepStrictEqual(approvedDirs.DIR_PREF_KEYS, DIR_PREF_KEYS);
  assert.strictEqual(cloudSync.NONPORTABLE_PREF_KEYS, NONPORTABLE_PREF_KEYS);
  assert.strictEqual(cloudSync.IMPORTABLE_PREF_KEYS, IMPORTABLE_PREF_KEYS);
  assert.deepStrictEqual(dataMigration.DEPRECATED_PREF_KEYS, DEPRECATED_PREF_KEYS);
  // 派生规则：写/读/凭证/目录/不迁移/可导入/废弃
  for (const key of PREF_KEYS) {
    const s = PREF_SCHEMA[key];
    assert.strictEqual(WRITABLE_PREF_KEYS.has(key), s.write === true, `${key} write`);
    assert.strictEqual(READABLE_PREF_KEYS.has(key), s.read === true, `${key} read`);
    assert.strictEqual(SECRET_PREF_KEYS.has(key), s.secret === true, `${key} secret`);
    assert.strictEqual(DIR_PREF_KEYS.has(key), s.dir === true, `${key} dir`);
    assert.strictEqual(NONPORTABLE_PREF_KEYS.has(key), s.portable === false, `${key} portable`);
    assert.strictEqual(DEPRECATED_PREF_KEYS.has(key), s.deprecated === true, `${key} deprecated`);
    const importable = s.portable !== false && (s.write === true || s.importableInternal === true);
    assert.strictEqual(IMPORTABLE_PREF_KEYS.has(key), importable, `${key} importable`);
  }
});

test('schema 默认值与渲染层/主进程既有缺省值逐项一致', () => {
  const expected = {
    theme: 'light',
    language: 'zh',
    quality: 'standard',
    playerVolume: 0.8,
    playbackRate: 1,
    lyricOffset: 0,
    recentlyPlayed: '',
    lyricFontScale: 100,
    lyricFontFamily: 'default',
    desktopLyricLayout: 'scroll',
    immersiveLyricMode: 'lyrics',
    crossfadeMs: 0,
    singleSourceHandoff: false,
    gaplessEnabled: true,
    coverParticles: false,
    spectrumAtmosphere: false,
    heartbeatEnabled: false,
    sleepTimerMinutes: 0,
    betaUpdatesEnabled: false,
    saveDir: '',
    localDirPath: '',
    eqPreset: 'flat',
    eqBypass: false,
    replayGainMode: 'off',
    concurrency: 3,
    perSourceConcurrency: 2,
    maxAttempts: 2,
    speedLimit: 0,
    namingTemplate: '{artist} - {title}',
    notifications: true,
    crossSourceAutoFallback: true,
    globalShortcuts: true,
    clipboardWatch: false,
    shortcutPlayPause: 'MediaPlayPause',
    shortcutPrev: 'MediaPreviousTrack',
    shortcutNext: 'MediaNextTrack',
    shortcutShowHide: '',
  };
  for (const [key, def] of Object.entries(expected)) {
    assert.deepStrictEqual(prefDefault(key), def, `${key} 默认值漂移`);
  }
  assert.strictEqual(cloneJson(prefDefault('eqGains')).length, 5);
  assert.strictEqual(prefDefault('no-such-key'), undefined);
});

function cloneJson(v) {
  return JSON.parse(JSON.stringify(v));
}

test('旧数据迁移：废弃键清单来自 schema，迁移清理且保留未知键', () => {
  const old = {
    eqSettings: { preset: 'rock', gains: [1, 2, 3, 4, 5] },
    theme: 'dark',
    customLegacyKey: 'keep-me',
    eqGains: 'not-an-array',
  };
  for (const k of DEPRECATED_PREF_KEYS) old[k] = 'legacy-value';
  const r = dataMigration.migratePrefs(old);
  assert.strictEqual(r.data.prefsVersion, 1);
  assert.strictEqual(r.data.eqPreset, 'rock', 'eqSettings.preset 展开为 eqPreset');
  assert.strictEqual(r.data.eqGains, undefined, '脏 eqGains 被清掉后按旧规则回落');
  for (const k of DEPRECATED_PREF_KEYS) {
    assert.ok(k in old, `测试样本缺少废弃键 ${k}，请同步`);
    assert.ok(!(k in r.data), `废弃键 ${k} 应被迁移清理`);
  }
  assert.strictEqual(r.data.theme, 'dark');
  assert.strictEqual(r.data.customLegacyKey, 'keep-me', '未知老键不能被删用户数据');
  // 幂等：再跑一次不再 applied
  const r2 = dataMigration.migratePrefs(r.data);
  assert.deepStrictEqual(r2.applied, []);
  assert.deepStrictEqual(r2.data, r.data);
});

test('备份导入：非可携键仍被拒绝、正常键通过、默认值与 schema 一致', () => {
  const { kept } = cloudSync.pickImportablePrefs({
    theme: 'dark',
    webdavPass: 'secret',
    lastfmApiSecret: 'secret',
    scrobbleQueue: [],
    userPlaylists: [],
  });
  assert.deepStrictEqual(Object.keys(kept).sort(), ['theme', 'userPlaylists']);
  const exported = cloudSync.pickExportablePrefs({
    theme: 'dark', harmony: 'x', webdavUrl: 'https://x', syncTombstones: [],
  });
  assert.deepStrictEqual(Object.keys(exported.kept).sort(), ['harmony', 'theme']);
  assert.strictEqual(exported.dropped, 2);
});
