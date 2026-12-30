/**
 * 性质测试：数据迁移（prefs.json / 备份文件）的幂等、不丢数据与高版本保护。
 *
 * 对应历史修复：废弃偏好键清理（1.2.0）、迁移前备份与高版本快照原文件不变
 * （FR-D1 第 4 条）、跨版本升级矩阵（1.2.3-beta.1）。迁移跑在启动路径与导入
 * 路径上，性质必须对所有脏输入成立：
 *   P1 migratePrefs：不抛错、幂等、不改入参、废弃键必被清掉、高版本跳过且原样返回；
 *   P2 migrateBackup：不抛错、幂等、不改入参、高版本跳过；
 *   P3 迁移后的 prefs 仍是合法普通对象（数组/字符串/脏值不会渗进去）。
 */

const test = require('node:test');
const assert = require('node:assert/strict');

const { property, array, boolean, integer, oneOf, pick, record, string } = require('./helpers/property');
const {
  DEPRECATED_PREF_KEYS,
  migratePrefs,
  migrateBackup,
} = require('../src/utils/dataMigration');

const JSON_VALUE = oneOf([
  string({ minLength: 0, maxLength: 8, alphabet: 'abcXYZ0123 ' }),
  integer(-5, 99),
  boolean(),
  pick([null]),
]);

const prefsObj = record({
  prefsVersion: oneOf([integer(-2, 5), string({ minLength: 0, maxLength: 3, alphabet: '012x' }), pick([null, undefined])]),
  eqSettings: oneOf([
    pick([null, undefined, 'bad', 5]),
    record({ preset: string({ minLength: 0, maxLength: 4, alphabet: 'abc' }), gains: array(integer(-5, 5), { max: 3 }) }),
    record({ preset: string({ minLength: 0, maxLength: 4, alphabet: 'abc' }) }),
  ]),
  eqGains: oneOf([array(integer(-5, 5), { max: 4 }), pick([undefined, null, 'bad', 7])]),
  aiProvider: pick(['some-provider', undefined]),
  aiMusicApiKey: pick(['secret', undefined]),
  eqPreset: pick(['pop', undefined]),
  saveDir: string({ minLength: 0, maxLength: 8, alphabet: 'abcXYZ:/\\ ' }),
  extra: JSON_VALUE,
});

const prefsGen = oneOf([
  prefsObj,
  pick([null, undefined, 0, 'str', true, [], [1, 2]]),
]);

function jsonClone(v) {
  if (v === undefined) return undefined;
  try { return structuredClone(v); } catch (_e) { return v; }
}

test('性质：migratePrefs 对所有脏输入不抛错、幂等、不改入参、废弃键清空', () => {
  property('migratePrefs 不变量', prefsGen, (raw) => {
    const before = jsonClone(raw);
    const first = migratePrefs(raw);
    assert.deepEqual(jsonClone(raw), before, '不得修改入参');
    assert.ok(first.data && typeof first.data === 'object' && !Array.isArray(first.data), 'data 必须是普通对象');
    if (before && typeof before === 'object' && !Array.isArray(before)) {
      const v = Number(before.prefsVersion);
      if (Number.isFinite(v) && Math.floor(v) > 1) {
        assert.equal(first.skipped, true, '高版本必须跳过而非降级');
        assert.deepEqual(first.data, before, '高版本原样返回');
      }
    }
    if (!first.skipped) {
      for (const key of DEPRECATED_PREF_KEYS) {
        assert.equal(Object.prototype.hasOwnProperty.call(first.data, key), false, `废弃键未清理: ${key}`);
      }
      const second = migratePrefs(first.data);
      assert.deepEqual(second.data, first.data, 'migratePrefs 第二次结果必须一致');
      assert.equal(second.applied.length, 0, '已迁移数据再次迁移不应报告 applied');
      assert.equal(second.skipped, false);
    }
  }, { seed: 20261290, runs: 300 });
});

const backupData = record({
  prefs: oneOf([pick([undefined, null, 'bad', 5, []]), prefsObj]),
  eqSettings: oneOf([
    pick([undefined, null, 'bad']),
    record({ preset: string({ minLength: 0, maxLength: 4, alphabet: 'abc' }), gains: array(integer(-5, 5), { max: 3 }) }),
  ]),
  eqGains: oneOf([array(integer(-5, 5), { max: 4 }), pick([undefined, null, 'bad'])]),
  userPlaylists: oneOf([array(record({ id: string({ minLength: 1, maxLength: 4, alphabet: 'abc012' }) }), { max: 2 }), pick([undefined, null, 'bad', 5])]),
  downloadTemplates: oneOf([array(record({ id: string({ minLength: 1, maxLength: 4, alphabet: 'abc012' }) }), { max: 2 }), pick([undefined, null, 'bad', 5])]),
  note: JSON_VALUE,
});

const backupGen = oneOf([
  record({
    version: oneOf([integer(-2, 6), string({ minLength: 0, maxLength: 3, alphabet: '012x' }), pick([null, undefined])]),
    data: oneOf([backupData, pick([undefined, null, 'bad', 5, []])]),
    exportedAt: integer(0, 999),
  }),
  pick([null, undefined, 0, 'str', [], [1, 2]]),
]);

test('性质：migrateBackup 幂等、不改入参、高版本跳过', () => {
  property('migrateBackup 不变量', backupGen, (raw) => {
    const before = jsonClone(raw);
    const first = migrateBackup(raw);
    assert.deepEqual(jsonClone(raw), before, '不得修改入参');
    assert.ok(first.payload && typeof first.payload === 'object' && !Array.isArray(first.payload), 'payload 必须是普通对象');
    if (!before || typeof before !== 'object' || Array.isArray(before)) {
      assert.deepEqual(first.payload, {}, '脏入参交回空对象走无效格式分支');
      assert.equal(first.skipped, false);
      return;
    }
    {
      const v = before.version === undefined || before.version === null || before.version === ''
        ? 1
        : (Number.isFinite(Number(before.version)) ? Math.max(1, Math.floor(Number(before.version))) : 1);
      if (v > 3) {
        assert.equal(first.skipped, true, '高版本备份必须跳过');
        assert.deepEqual(first.payload, before, '高版本备份原样返回');
        return;
      }
    }
    if (!first.skipped) {
      assert.equal(first.payload.version, 3, '迁移后的备份版本应为 3');
      const second = migrateBackup(first.payload);
      assert.deepEqual(second.payload, first.payload, 'migrateBackup 第二次结果必须一致');
      assert.equal(second.applied.length, 0, '已迁移备份再次迁移不应报告 applied');
      if (first.fromVersion < 3 && first.payload.data
          && typeof first.payload.data === 'object' && !Array.isArray(first.payload.data)) {
        assert.ok(
          first.payload.data.prefs && typeof first.payload.data.prefs === 'object' && !Array.isArray(first.payload.data.prefs),
          '升级到 v3 后 data.prefs 必须是普通对象'
        );
      }
    }
  }, { seed: 20261291, runs: 300 });
});
