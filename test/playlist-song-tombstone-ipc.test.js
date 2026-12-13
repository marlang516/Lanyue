/**
 * 歌单内删歌记墓碑：移除与取消红心。
 * electron 桩与 favorites.test.js 同丁套。
 */
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const handlers = new Map();
const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'music-song-tomb-'));
const Module = require('node:module');
const originalLoad = Module._load;
Module._load = function intercept(request, parent, isMain) {
  if (request === 'electron') {
    return {
      ipcMain: { handle: (channel, fn) => handlers.set(channel, fn) },
      app: { getPath: (name) => (name === 'userData' ? userDataDir : userDataDir) },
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
ipcPlaylist.register({
  domain: require('../src/main/ipc/playlist/domain'),
  infra: require('../src/main/ipc/playlist/infra').createInfra(),
});
const { FAVORITES_ID } = ipcPlaylist;
const { playlistSongKey } = require('../src/utils/syncTombstones');
const { ENVELOPE_KEY } = require('../src/shared/ipcContract');
const { event: TEST_EVENT } = require('./helpers/ipcTrust').install();

const invoke = (channel) => {
  const fn = handlers.get(channel);
  assert.ok(fn, `缺少 IPC: ${channel}`);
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
  prefs.init(fs.mkdtempSync(path.join(os.tmpdir(), 'music-song-tomb-')));
}

const SONG = { id: 1001, source: 'netease', title: '晴天', artist: '周杰伦' };
const SONG_QQ = { id: 1001, source: 'qq', title: '晴天(QQ)', artist: '周杰伦' };

test('remove-from-user-playlist: 删掉的那一首记墓碑，另一平台不记', async () => {
  fresh();
  await invoke('get-user-playlists')();
  const pl = (await invoke('save-user-playlist')({
    name: '混合墓碑', songs: [SONG, SONG_QQ],
  })).playlist;
  const r = await invoke('remove-from-user-playlist')(pl.id, '1001', 'netease');
  assert.equal(r.success, true);
  const tombs = prefs.get('syncTombstones');
  const gone = playlistSongKey(pl.id, '1001', 'netease');
  const kept = playlistSongKey(pl.id, '1001', 'qq');
  assert.equal(typeof tombs.playlistSongs[gone], 'number');
  assert.equal(tombs.playlistSongs[kept], undefined);
});

test('toggle-favorite: 取消记墓碑，再红心则撤销', async () => {
  fresh();
  await invoke('get-user-playlists')();
  await invoke('toggle-favorite')('netease', '1001', SONG);
  await invoke('toggle-favorite')('netease', '1001', SONG);
  const key = playlistSongKey(FAVORITES_ID, '1001', 'netease');
  assert.equal(typeof prefs.get('syncTombstones').playlistSongs[key], 'number');
  const on = await invoke('toggle-favorite')('netease', '1001', SONG);
  assert.equal(on.favorited, true);
  assert.equal(prefs.get('syncTombstones').playlistSongs[key], undefined);
});
