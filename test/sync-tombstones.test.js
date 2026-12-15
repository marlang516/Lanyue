/**
 * syncTombstones 单测：归一化、记录、合并、回收与对账。
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const {
  emptyTombstones, normalizeTombstones, recordTombstone, clearTombstone,
  mergeTombstones, gcTombstones, isTombstoned, playlistSongKey, MAX_AGE_MS,
} = require('../src/utils/syncTombstones');

test('normalizeTombstones：非对象 / 垃圾输入一律折叠成空墓碑', () => {
  for (const junk of [null, undefined, 42, 'x', [], { playlists: [] }, { history: 'nope' }]) {
    assert.deepEqual(normalizeTombstones(junk), emptyTombstones());
  }
});

test('normalizeTombstones：丢弃非法键与非法时间戳', () => {
  const out = normalizeTombstones({
    playlists: {
      good_id: 100,
      __proto__: 200,
      'bad key!': 300,
      negative: -5,
      nan: 'abc',
      long: 400,
    },
  });
  assert.deepEqual(out.playlists, { good_id: 100, long: 400 });
});

test('normalizeTombstones：__proto__ 不会改到原型', () => {
  normalizeTombstones(JSON.parse('{"playlists":{"__proto__":123}}'));
  assert.equal({}.polluted, undefined);
});

test('recordTombstone：同键取较新时间戳，不倒退', () => {
  let t = recordTombstone(null, 'playlists', 'p1', 100);
  t = recordTombstone(t, 'playlists', 'p1', 50);
  assert.equal(t.playlists.p1, 100);
  t = recordTombstone(t, 'playlists', 'p1', 200);
  assert.equal(t.playlists.p1, 200);
});

test('recordTombstone：未知类别 / 非法键 / 非法时间戳是空操作', () => {
  const before = { playlists: { p1: 10 }, templates: {}, history: {} };
  assert.deepEqual(recordTombstone(before, 'songs', 'x', 1), normalizeTombstones(before));
  assert.deepEqual(recordTombstone(before, 'playlists', '__proto__', 1), normalizeTombstones(before));
  assert.deepEqual(recordTombstone(before, 'playlists', 'p2', 0), normalizeTombstones(before));
});

test('clearTombstone：恢复条目时撤销对应墓碑', () => {
  const t = recordTombstone(null, 'playlists', 'p1', 100);
  assert.deepEqual(clearTombstone(t, 'playlists', 'p1').playlists, {});
});

test('mergeTombstones：逐键取较新，互不覆盖', () => {
  const a = { playlists: { p1: 100, p2: 50 }, templates: {}, history: { 'h1:qq': 10 } };
  const b = { playlists: { p1: 150, p3: 60 }, templates: { t1: 20 }, history: { 'h1:qq': 5 } };
  const m = mergeTombstones(a, b);
  assert.deepEqual(m.playlists, { p1: 150, p2: 50, p3: 60 });
  assert.deepEqual(m.templates, { t1: 20 });
  assert.deepEqual(m.history, { 'h1:qq': 10 });
});

test('gcTombstones：过期墓碑回收，未来时间戳（时钟异常）保留', () => {
  const now = 10 * MAX_AGE_MS;
  const t = { playlists: { old: now - MAX_AGE_MS - 1, edge: now - MAX_AGE_MS, future: now + 1000 } };
  const out = gcTombstones(t, now);
  assert.deepEqual(Object.keys(out.playlists).sort(), ['edge', 'future']);
});

test('isTombstoned：墓碑不旧于实体 ⇒ 删除有效；实体更新过 ⇒ 保留', () => {
  const t = { playlists: { p1: 200 }, history: { 'h1:qq': 300 } };
  assert.equal(isTombstoned(t, 'playlists', 'p1', 100), true);
  assert.equal(isTombstoned(t, 'playlists', 'p1', 200), true); // 同刻：删除赢
  assert.equal(isTombstoned(t, 'playlists', 'p1', 201), false);
  assert.equal(isTombstoned(t, 'playlists', 'p2', 100), false);
  assert.equal(isTombstoned(t, 'history', 'h1:qq', 250), true);
  assert.equal(isTombstoned(t, 'history', 'h1:qq', 301), false);
  assert.equal(isTombstoned(null, 'playlists', 'p1', 0), false);
  assert.equal(isTombstoned(t, 'playlists', '__proto__', 0), false);
});

test('playlistSongKey：歌单 id 与 songKey 用 @ 接起来，非法键返回空串', () => {
  assert.equal(playlistSongKey('favorites', '1001', 'netease'), 'favorites@1001:netease');
  assert.equal(playlistSongKey('pl_1', 9, 'qq'), 'pl_1@9:qq');
  assert.equal(playlistSongKey('favorites', 'bad id', 'netease'), '');
  assert.equal(playlistSongKey('', '1', 'qq'), '');
  assert.equal(playlistSongKey('favorites', '', 'qq'), '');
  assert.equal(playlistSongKey('favorites', 'x'.repeat(220), 'qq'), '');
});

test('playlistSongs 是第四类墓碑，合并与对账走同一套规则', () => {
  const key = playlistSongKey('favorites', '1001', 'netease');
  let t = recordTombstone(null, 'playlistSongs', key, 200);
  assert.equal(isTombstoned(t, 'playlistSongs', key, 100), true);
  assert.equal(isTombstoned(t, 'playlistSongs', key, 201), false);
  t = clearTombstone(t, 'playlistSongs', key);
  assert.equal(isTombstoned(t, 'playlistSongs', key, 0), false);
});
