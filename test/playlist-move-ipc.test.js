/**
 * 歌单内换序持久化 + 批量移动到歌单（主进程 IPC 层）
 *
 * 覆盖：
 *  - save-user-playlist 更新歌单时按传入 songs 顺序落盘（拖拽排序持久化，同步/导出读的就是这份）；
 *  - move-to-user-playlist 原子迁移：目标追加、源移除、目标已有同曲不重复但源仍移走、时间戳更新；
 *  - 同源/缺失/不在源歌单的非法请求不写入任何数据；
 *  - 纯函数 moveBetweenPlaylists 的边界。
 */

const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const handlers = new Map();
const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'musictest-move-'));

const Module = require('node:module');
const originalLoad = Module._load;
Module._load = function interceptedLoad(request, parent, isMain) {
  if (request === 'electron') {
    return {
      ipcMain: { handle: (channel, fn) => handlers.set(channel, fn) },
      app: { getPath: () => userDataDir },
      shell: { trashItem: async () => {}, showItemInFolder() {} },
      dialog: {
        showOpenDialog: async () => ({ canceled: true, filePaths: [] }),
        showSaveDialog: async () => ({ canceled: true }),
      },
    };
  }
  return originalLoad(request, parent, isMain);
};

const prefs = require('../src/utils/prefs');
const ipcPlaylist = require('../src/main/ipc/playlist');
const domain = require('../src/main/ipc/playlist/domain');
ipcPlaylist.register({
  domain,
  infra: require('../src/main/ipc/playlist/infra').createInfra(),
});

const { ENVELOPE_KEY, normalizeArgs } = require('../src/shared/ipcContract');
const { event: TEST_EVENT } = require('./helpers/ipcTrust').install();
const invoke = (channel) => {
  const fn = handlers.get(channel);
  assert.ok(fn, `IPC handler 未注册: ${channel}`);
  return async (...args) => {
    const env = await fn(TEST_EVENT, ...args);
    if (env && typeof env === 'object' && env[ENVELOPE_KEY] === 1) {
      if (!env.ok) throw new Error(env.error);
      return env.data;
    }
    return env;
  };
};

function fresh() {
  prefs.init(fs.mkdtempSync(path.join(os.tmpdir(), 'musictest-move-')));
}

const s = (id, source = 'netease', extra = {}) => ({ id, source, title: `歌${id}`, artist: '歌手', ...extra });

function savedPlaylists() {
  return prefs.get('userPlaylists') || [];
}

async function seedPlaylists() {
  const a = await invoke('save-user-playlist')({ name: 'A' });
  const b = await invoke('save-user-playlist')({ name: 'B' });
  return { a: a.playlist, b: b.playlist };
}

// ── 纯函数 ───────────────────────────────────────────

test('moveBetweenPlaylists: 目标追加、源移除、顺序保持、入参不突变', () => {
  const src = { id: 'a', name: 'A', songs: [s(1), s(2), s(3), s(4)] };
  const tgt = { id: 'b', name: 'B', songs: [s(9)] };
  const list = [src, tgt];
  const r = domain.moveBetweenPlaylists(list, 'a', 'b', [{ id: 1, source: 'netease' }, { id: 3, source: 'netease' }]);
  assert.equal(r.success, true);
  assert.equal(r.moved, 2);
  assert.equal(r.added, 2);
  assert.equal(r.skipped, 0);
  assert.deepEqual(r.source.songs.map(x => x.id), [2, 4]);
  assert.deepEqual(r.target.songs.map(x => x.id), [9, 1, 3]);
  assert.equal(src.songs.length, 4, '原数组不被修改');
  assert.equal(tgt.songs.length, 1, '原数组不被修改');
  assert.equal(list[0].id, 'a');
  assert.equal(list[1].id, 'b');
});

test('moveBetweenPlaylists: 目标已有同曲不重复加，但源仍移除', () => {
  const src = { id: 'a', name: 'A', songs: [s(1), s(2)] };
  const tgt = { id: 'b', name: 'B', songs: [s(2)] };
  const r = domain.moveBetweenPlaylists([src, tgt], 'a', 'b', [{ id: 1, source: 'netease' }, { id: 2, source: 'netease' }]);
  assert.equal(r.success, true);
  assert.equal(r.moved, 2);
  assert.equal(r.added, 1);
  assert.equal(r.skipped, 1);
  assert.deepEqual(r.source.songs.map(x => x.id), []);
  assert.deepEqual(r.target.songs.map(x => x.id), [2, 1]);
});

test('moveBetweenPlaylists: 非法请求不改任何数据', () => {
  const src = { id: 'a', name: 'A', songs: [s(1)] };
  const tgt = { id: 'b', name: 'B', songs: [] };
  const list = [src, tgt];
  assert.equal(domain.moveBetweenPlaylists(list, 'a', 'a', [{ id: 1, source: 'netease' }]).success, false);
  assert.equal(domain.moveBetweenPlaylists(list, 'a', 'missing', [{ id: 1, source: 'netease' }]).success, false);
  assert.equal(domain.moveBetweenPlaylists(list, 'a', 'b', []).success, false);
  const notIn = domain.moveBetweenPlaylists(list, 'a', 'b', [{ id: 99, source: 'netease' }]);
  assert.equal(notIn.success, false);
  assert.equal(notIn.playlists[0], src);
  assert.equal(notIn.playlists[1], tgt);
});

test('moveSongInList: 先删后插语义 + 边界拒绝', () => {
  assert.deepEqual(domain.moveSongInList([1, 2, 3, 4], 0, 2), [2, 3, 1, 4]);
  assert.deepEqual(domain.moveSongInList([1, 2, 3, 4], 3, 1), [1, 4, 2, 3]);
  assert.equal(domain.moveSongInList([1, 2], 0, 0), null);
  assert.equal(domain.moveSongInList([1, 2], -1, 1), null);
  assert.equal(domain.moveSongInList([1, 2], 0, 2), null);
  assert.equal(domain.moveSongInList(null, 0, 1), null);
});

test('move-to-user-playlist 契约不截断大批量选择（>2000 首完整送达）', () => {
  const entries = Array.from({ length: 2001 }, (_, i) => ({ id: i, source: 'netease' }));
  const { ok, args } = normalizeArgs('move-to-user-playlist', ['a', 'b', entries]);
  assert.equal(ok, true);
  assert.equal(args[0], 'a');
  assert.equal(args[1], 'b');
  assert.equal(args[2].length, 2001);
});

// ── IPC 持久化 ───────────────────────────────────────

test('save-user-playlist: 按传入顺序落盘（拖拽排序持久化）', async () => {
  fresh();
  const { a } = await seedPlaylists();
  await invoke('add-to-user-playlist')(a.id, s(1));
  await invoke('add-to-user-playlist')(a.id, s(2));
  await invoke('add-to-user-playlist')(a.id, s(3));

  const current = (await invoke('get-user-playlists')()).find(p => p.id === a.id);
  const reordered = domain.moveSongInList(current.songs, 0, 2);
  const r = await invoke('save-user-playlist')({ ...current, songs: reordered });
  assert.equal(r.success, true);

  const persisted = savedPlaylists().find(p => p.id === a.id);
  assert.deepEqual(persisted.songs.map(x => x.id), [2, 3, 1], '磁盘顺序 = 拖拽后的顺序');
});

test('move-to-user-playlist: 一次调用完成加目标 + 从源移除并持久化', async () => {
  fresh();
  const { a, b } = await seedPlaylists();
  await invoke('add-to-user-playlist')(a.id, s(1));
  await invoke('add-to-user-playlist')(a.id, s(2));
  await invoke('add-to-user-playlist')(a.id, s(3));
  await invoke('add-to-user-playlist')(b.id, s(3));

  const r = await invoke('move-to-user-playlist')(a.id, b.id, [
    { id: 1, source: 'netease' }, { id: 3, source: 'netease' },
  ]);
  assert.equal(r.success, true);
  assert.equal(r.moved, 2);
  assert.equal(r.added, 1);
  assert.equal(r.skipped, 1);

  const persisted = savedPlaylists();
  const pa = persisted.find(p => p.id === a.id);
  const pb = persisted.find(p => p.id === b.id);
  assert.deepEqual(pa.songs.map(x => x.id), [2]);
  assert.deepEqual(pb.songs.map(x => x.id), [3, 1], '目标已有 3 不重复，追加 1');
});

test('move-to-user-playlist: 同源 / 不存在 / 空列表均拒绝且不写盘', async () => {
  fresh();
  const { a } = await seedPlaylists();
  await invoke('add-to-user-playlist')(a.id, s(1));
  const before = JSON.stringify(savedPlaylists());

  const same = await invoke('move-to-user-playlist')(a.id, a.id, [{ id: 1, source: 'netease' }]);
  assert.equal(same.success, false);
  const missing = await invoke('move-to-user-playlist')(a.id, 'nope', [{ id: 1, source: 'netease' }]);
  assert.equal(missing.success, false);
  const empty = await invoke('move-to-user-playlist')(a.id, 'x', []);
  assert.equal(empty.success, false);

  assert.equal(JSON.stringify(savedPlaylists()), before);
});
