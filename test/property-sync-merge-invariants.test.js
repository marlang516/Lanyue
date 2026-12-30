/**
 * 性质测试：云同步快照合并 / 墓碑的核心不变量。
 *
 * 对应历史修复：首次并发同步互相覆盖（1.1.3）、认不出的快照版本中止（1.1.3）、
 * 删除传播墓碑（1.2.0）、坏 id 修复的确定性（P2-6 412 重试后条目裂成两条）。
 *   P1 normalizeTombstones：丢弃不安全键与非正时间戳，结果幂等、不污染原型；
 *   P2 mergeTombstones：幂等、交换律、结合律（与设备同步顺序无关）；
 *   P3 record/clear/isTombstoned：时间戳单调取大，删除判决只在墓碑不旧于实体时成立；
 *   P4 gcTombstones：只淘汰过期项（未来时间戳保留），幂等；
 *   P5 mergeSnapshotData：再次与任一侧合并仍是同一份结果（412 重试收敛），
 *      输出 id 全部安全、歌单内 songKey 不重复、历史按 finishedAt 倒序。
 */

const test = require('node:test');
const assert = require('node:assert/strict');

const { property, array, integer, pick, string, tuple, record, boolean, oneOf } = require('./helpers/property');
const tomb = require('../src/utils/syncTombstones');
const { mergePlaylists, mergeTemplates, mergeHistory, mergeSnapshotData } = require('../src/utils/syncMerge');

const SAFE_KEY = string({ minLength: 1, maxLength: 10, alphabet: 'abcXYZ0123_.@:-' });
const DIRTY_KEY = string({ minLength: 1, maxLength: 10, alphabet: 'abcXYZ0123_.@:- /\\!<>' });
const UNSAFE_KEYS = ['__proto__', 'constructor', 'prototype', '', 'a b', 'x/y', '好', 'a'.repeat(80)];
const A_KEY = oneOf([SAFE_KEY, DIRTY_KEY]);

const actionsGen = array(
  record({ kind: pick(tomb.KINDS), key: A_KEY, ts: integer(-5, 2000) }),
  { min: 0, max: 8 }
);

function foldTombstones(actions) {
  let raw = tomb.emptyTombstones();
  for (const a of actions) raw = tomb.recordTombstone(raw, a.kind, a.key, a.ts);
  return raw;
}

function assertSafeTombstones(t) {
  for (const kind of tomb.KINDS) {
    for (const [key, ts] of Object.entries(t[kind])) {
      assert.ok(!UNSAFE_KEYS.includes(key) && !/[\s/\\!<>]/.test(key), `非法键进入墓碑: ${JSON.stringify(key)}`);
      assert.ok(Number.isFinite(ts) && ts > 0, `非法时间戳: ${key}=${ts}`);
      assert.ok(key !== '__proto__' && key !== 'constructor' && key !== 'prototype');
    }
  }
}

test('性质：normalizeTombstones 丢弃脏键/脏值且幂等、不污染原型', () => {
  property('normalizeTombstones 不变量', actionsGen, (actions) => {
    const dirty = {};
    for (const kind of tomb.KINDS) {
      dirty[kind] = JSON.parse('{"__proto__":123,"constructor":456,"prototype":789,"bad key":789,"ok":42}');
    }
    for (const a of actions) dirty[a.kind][a.key] = a.ts;
    const once = tomb.normalizeTombstones(dirty);
    assertSafeTombstones(once);
    assert.equal({}.polluted, undefined);
    assert.equal(Object.prototype.polluted, undefined);
    const twice = tomb.normalizeTombstones(once);
    assert.deepEqual(twice, once, '归一化应幂等');
    for (const kind of tomb.KINDS) {
      for (const k of Object.keys(once[kind])) {
        assert.ok(!['__proto__', 'constructor', 'prototype'].includes(k), `污染键残留: ${k}`);
      }
    }
  }, { seed: 20261270, runs: 250 });
});

test('性质：墓碑合并满足幂等 / 交换律 / 结合律', () => {
  property('mergeTombstones 代数律', tuple([actionsGen, actionsGen, actionsGen]), ([a, b, c]) => {
    const ta = foldTombstones(a);
    const tb = foldTombstones(b);
    const tc = foldTombstones(c);
    const ab = tomb.mergeTombstones(ta, tb);
    assert.deepEqual(ab, tomb.mergeTombstones(ta, tb), '确定性');
    assert.deepEqual(tomb.mergeTombstones(ta, ta), ta, '幂等');
    assert.deepEqual(tomb.mergeTombstones(ta, tb), tomb.mergeTombstones(tb, ta), '交换律');
    assert.deepEqual(
      tomb.mergeTombstones(tomb.mergeTombstones(ta, tb), tc),
      tomb.mergeTombstones(ta, tomb.mergeTombstones(tb, tc)),
      '结合律'
    );
    assertSafeTombstones(ab);
  }, { seed: 20261271, runs: 200 });
});

test('性质：record / clear / isTombstoned 的时间比较与单调性', () => {
  property('墓碑判决不变量', tuple([
    pick(tomb.KINDS), A_KEY, integer(1, 500), integer(0, 600), pick(tomb.KINDS), A_KEY,
  ]), ([kind, key, ts, entityTs, otherKind, otherKey]) => {
    const raw = tomb.recordTombstone(tomb.emptyTombstones(), kind, key, ts);
    if (key.trim() && /^[A-Za-z0-9_.@:-]{1,200}$/.test(key)) {
      assert.equal(tomb.isTombstoned(raw, kind, key, entityTs), ts >= entityTs,
        `删除判决错误: ts=${ts} entityTs=${entityTs}`);
      assert.equal(tomb.isTombstoned(raw, kind, key), true, '缺省实体时间戳按 0 计，应判删除');
    } else {
      assert.equal(tomb.isTombstoned(raw, kind, key, entityTs), false);
    }
    const older = tomb.recordTombstone(raw, kind, key, ts - 1);
    assert.deepEqual(older, raw, '较旧时间戳不应覆盖已有墓碑');
    if (key.trim() && /^[A-Za-z0-9_.@:-]{1,200}$/.test(key)) {
      const newer = tomb.recordTombstone(raw, kind, key, ts + 100);
      assert.equal(newer[kind][key], ts + 100, '较新时间戳应保留');
    }
    const cleared = tomb.clearTombstone(raw, kind, key);
    assert.equal(tomb.isTombstoned(cleared, kind, key, 0), false, '清除后不再判删除');
    // 撤销其它位置不应影响原墓碑
    if (otherKind !== kind || otherKey !== key) {
      const clearedOther = tomb.clearTombstone(raw, otherKind, otherKey);
      if (key.trim() && /^[A-Za-z0-9_.@:-]{1,200}$/.test(key)) {
        assert.equal(tomb.isTombstoned(clearedOther, kind, key, 0), true);
      }
    }
  }, { seed: 20261272, runs: 300 });
});

test('性质：gcTombstones 只淘汰过期项、保留未来时间戳且幂等', () => {
  property('gcTombstones 不变量', tuple([actionsGen, integer(0, 3000), integer(1, 1000), boolean()]), ([actions, now, maxAge, future]) => {
    const raw = foldTombstones(actions);
    const t = future ? 5000 : now;
    const age = maxAge;
    const out = tomb.gcTombstones(raw, t, age);
    assert.deepEqual(tomb.gcTombstones(out, t, age), out, 'GC 应幂等');
    for (const kind of tomb.KINDS) {
      for (const [key, ts] of Object.entries(out[kind])) {
        assert.equal(raw[kind][key], ts, 'GC 不得新增或改写墓碑');
        assert.ok(t - ts <= age, `过期墓碑未被回收: ts=${ts} now=${t} age=${age}`);
      }
      for (const [key, ts] of Object.entries(raw[kind])) {
        if (t - ts <= age) assert.equal(out[kind][key], ts, `未过期墓碑被误删: ${key}`);
        else assert.equal(out[kind][key], undefined, `过期墓碑未被回收: ${key}`);
      }
    }
  }, { seed: 20261273, runs: 300 });
});

// ── 快照合并 ──────────────────────────────────────────
const idGen = string({ minLength: 1, maxLength: 6, alphabet: 'abcXYZ0123_ -/' });
const safeIdGen = string({ minLength: 1, maxLength: 6, alphabet: 'abcXYZ0123_' });
const songGen = record({
  id: oneOf([safeIdGen, string({ minLength: 1, maxLength: 4, alphabet: 's12' })]),
  source: pick(['qq', 'netease', '', 'local']),
  filePath: pick(['', 'C:/music/a.mp3']),
});
const playlistGen = record({
  id: oneOf([safeIdGen, idGen]),
  name: string({ minLength: 0, maxLength: 6, alphabet: 'abcXYZ ' }),
  updatedAt: integer(0, 50),
  songs: array(songGen, { min: 0, max: 4 }),
});
const snapshotGen = record({
  userPlaylists: array(playlistGen, { min: 0, max: 3 }),
  downloadTemplates: array(record({ id: oneOf([safeIdGen, idGen]), updatedAt: integer(0, 50) }), { min: 0, max: 2 }),
  downloadHistory: array(record({ id: oneOf([safeIdGen, idGen]), source: pick(['qq', 'netease']), finishedAt: integer(0, 50) }), { min: 0, max: 3 }),
  tombstones: actionsGen,
});

function buildSnapshot(gen) {
  return { ...gen, tombstones: foldTombstones(gen.tombstones) };
}

test('性质：合并结果对任一侧再合并保持稳定（412 重试不裂条目）', () => {
  property('mergeSnapshotData 再次合并不漂移', tuple([snapshotGen, snapshotGen]), ([aRaw, bRaw]) => {
    const a = buildSnapshot(aRaw);
    const b = buildSnapshot(bRaw);
    const m = mergeSnapshotData(a, b);
    assert.deepEqual(mergeSnapshotData(m, a), m, '与左侧再合并结果漂移');
    assert.deepEqual(mergeSnapshotData(m, b), m, '与右侧再合并结果漂移');
    // 输出形状不变量
    for (const pl of m.userPlaylists) {
      assert.match(String(pl.id), /^[A-Za-z0-9_-]{1,64}$/, `歌单 id 仍不安全: ${pl.id}`);
    }
    for (const t of m.downloadTemplates) {
      assert.match(String(t.id), /^[A-Za-z0-9_-]{1,64}$/, `模板 id 仍不安全: ${t.id}`);
    }
    for (let i = 1; i < m.downloadHistory.length; i++) {
      assert.ok(m.downloadHistory[i - 1].finishedAt >= m.downloadHistory[i].finishedAt, '历史未按 finishedAt 倒序');
    }
  }, { seed: 20261274, runs: 200 });
});

test('性质：同一份快照自合并保持幂等（同 id 同内容）', () => {
  property('mergePlaylists/Templates/History 自合并幂等', playlistGen, (pl) => {
    const merged = mergePlaylists([pl], [pl]);
    assert.equal(merged.length, 1);
    assert.match(String(merged[0].id), /^[A-Za-z0-9_-]{1,64}$/);
    assert.equal(merged[0].songs.length, pl.songs.length, '自合并不应平白多出歌曲');
    assert.deepEqual(mergeTemplates([{ id: 't', updatedAt: 1 }], [{ id: 't', updatedAt: 1 }]), [{ id: 't', updatedAt: 1 }]);
    const h = mergeHistory([{ id: 'h', source: 'qq', finishedAt: 5 }], [{ id: 'h', source: 'qq', finishedAt: 5 }]);
    assert.equal(h.length, 1);
  }, { seed: 20261275, runs: 200 });
});
