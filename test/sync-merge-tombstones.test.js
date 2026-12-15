/**
 * mergeSnapshotData 的墓碑对账：删除跨设备传播，删除后的编辑视为重建。
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const { mergeSnapshotData } = require('../src/utils/syncMerge');
const { emptyTombstones, playlistSongKey } = require('../src/utils/syncTombstones');

const pl = (id, updatedAt, songs = []) => ({ id, name: 'pl-' + id, updatedAt, songs });
const tpl = (id, updatedAt) => ({ id, name: 't-' + id, updatedAt });
const hist = (id, source, finishedAt) => ({ id, source, finishedAt, title: 't' });

test('单侧删除：本地有歌单、远端有墓碑 ⇒ 不再复活', () => {
  const local = { userPlaylists: [pl('p1', 100), pl('p2', 90)] };
  const remote = { userPlaylists: [], tombstones: { playlists: { p1: 200 } } };
  const m = mergeSnapshotData(local, remote);
  assert.deepEqual(m.userPlaylists.map(p => p.id), ['p2']);
  assert.equal(m.tombstones.playlists.p1, 200);
});

test('反向：本地墓碑、远端旧快照仍有该歌单 ⇒ 丢弃', () => {
  const local = { userPlaylists: [], tombstones: { playlists: { p1: 200 } } };
  const remote = { userPlaylists: [pl('p1', 100)] };
  assert.deepEqual(mergeSnapshotData(local, remote).userPlaylists, []);
});

test('删除后又被编辑（updatedAt 更新）⇒ 视为重建，保留', () => {
  const local = { userPlaylists: [pl('p1', 300)] };
  const remote = { userPlaylists: [], tombstones: { playlists: { p1: 200 } } };
  assert.deepEqual(mergeSnapshotData(local, remote).userPlaylists.map(p => p.id), ['p1']);
});

test('模板同规则', () => {
  const local = { downloadTemplates: [tpl('t1', 100), tpl('t2', 100)] };
  const remote = { downloadTemplates: [], tombstones: { templates: { t1: 150 } } };
  assert.deepEqual(mergeSnapshotData(local, remote).downloadTemplates.map(t => t.id), ['t2']);
});

test('历史按 id:source 对账', () => {
  const local = { downloadHistory: [hist('a', 'qq', 100), hist('b', 'netease', 100)] };
  const remote = { downloadHistory: [], tombstones: { history: { 'a:qq': 150 } } };
  assert.deepEqual(mergeSnapshotData(local, remote).downloadHistory.map(h => h.id), ['b']);
});

test('无墓碑的旧快照：行为与以前一致（全部保留）', () => {
  const local = { userPlaylists: [pl('p1', 100)], downloadTemplates: [tpl('t1', 1)], downloadHistory: [hist('a', 'qq', 5)] };
  const remote = { userPlaylists: [pl('p2', 90)], downloadTemplates: [], downloadHistory: [] };
  const m = mergeSnapshotData(local, remote);
  assert.deepEqual(m.userPlaylists.map(p => p.id).sort(), ['p1', 'p2']);
  assert.deepEqual(m.tombstones, emptyTombstones());
});

test('两侧墓碑合并取较新', () => {
  const local = { tombstones: { playlists: { p1: 100 } } };
  const remote = { tombstones: { playlists: { p1: 200, p2: 300 } } };
  const m = mergeSnapshotData(local, remote);
  assert.deepEqual(m.tombstones.playlists, { p1: 200, p2: 300 });
});

test('远端墓碑是垃圾数据：不影响正常合并', () => {
  const local = { userPlaylists: [pl('p1', 100)] };
  const remote = { tombstones: { playlists: { __proto__: 9, 'bad key': 9, p9: 'x' } } };
  const m = mergeSnapshotData(local, remote);
  assert.deepEqual(m.userPlaylists.map(p => p.id), ['p1']);
  assert.deepEqual(m.tombstones.playlists, {});
});

const song = (id, source, addedAt) => ({ id, source, title: id + ':' + source, addedAt });

test('歌单内删歌：较新歌单已无此歌，旧快照有，墓碑不旧于 addedAt ⇒ 不再加回来', () => {
  const key = playlistSongKey('p1', 's1', 'netease');
  const local = { userPlaylists: [pl('p1', 300, [song('s2', 'qq', 50)])] };
  const remote = {
    userPlaylists: [pl('p1', 100, [song('s1', 'netease', 40), song('s2', 'qq', 50)])],
    tombstones: { playlistSongs: { [key]: 200 } },
  };
  const songs = mergeSnapshotData(local, remote).userPlaylists[0].songs;
  assert.deepEqual(songs.map(s => s.id), ['s2']);
});

test('删后又加回：addedAt 新于墓碑 ⇒ 保留', () => {
  const key = playlistSongKey('p1', 's1', 'netease');
  const local = { userPlaylists: [pl('p1', 400, [song('s1', 'netease', 350)])] };
  const remote = {
    userPlaylists: [pl('p1', 100, [])],
    tombstones: { playlistSongs: { [key]: 200 } },
  };
  assert.deepEqual(mergeSnapshotData(local, remote).userPlaylists[0].songs.map(s => s.id), ['s1']);
});

test('歌曲墓碑只作用于那一个歌单，同 id 另一张歌单不动', () => {
  const key = playlistSongKey('p1', 's1', 'netease');
  const local = { userPlaylists: [pl('p1', 300, []), pl('p2', 300, [song('s1', 'netease', 40)])] };
  const remote = {
    userPlaylists: [pl('p1', 100, [song('s1', 'netease', 40)])],
    tombstones: { playlistSongs: { [key]: 200 } },
  };
  const m = mergeSnapshotData(local, remote);
  const byId = Object.fromEntries(m.userPlaylists.map(p => [p.id, p.songs.map(s => s.id)]));
  assert.deepEqual(byId, { p1: [], p2: ['s1'] });
});

test('没有歌曲墓碑时，旧快照里多出来的歌仍并进来', () => {
  const local = { userPlaylists: [pl('p1', 300, [song('s2', 'qq', 50)])] };
  const remote = { userPlaylists: [pl('p1', 100, [song('s1', 'netease', 40)])] };
  assert.deepEqual(
    mergeSnapshotData(local, remote).userPlaylists[0].songs.map(s => s.id),
    ['s2', 's1'],
  );
});

test('键不安全的歌即使带着垃圾墓碑也不丢', () => {
  const local = { userPlaylists: [pl('p1', 300, [])] };
  const remote = {
    userPlaylists: [pl('p1', 100, [{ id: 'bad id', source: 'netease', addedAt: 10 }])],
    tombstones: { playlistSongs: { 'p1@bad id:netease': 200 } },
  };
  assert.deepEqual(mergeSnapshotData(local, remote).userPlaylists[0].songs.map(s => s.id), ['bad id']);
});
