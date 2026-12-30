/**
 * 歌曲行右键 / 「更多」菜单（LANY-10）
 *
 * 行为面：下一首播放插入位置与撤销、队列序列化顺序、收藏/加入歌单走通 store。
 * 接线面：五类歌曲行入口都接了菜单，菜单四项动作与键盘/Esc 行为都在。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { register } from 'node:module';

const HOOK = `
export async function resolve(specifier, context, nextResolve) {
  if (specifier.endsWith('.json')) {
    const r = await nextResolve(specifier, context);
    return { ...r, format: 'module', shortCircuit: true };
  }
  const bare = specifier.startsWith('.') && !/\\.(?:js|mjs|cjs|ts|json|node)$/.test(specifier);
  if (!bare) return nextResolve(specifier, context);
  let lastErr;
  for (const ext of ['.ts', '.js', '.mjs']) {
    try { return await nextResolve(specifier + ext, context); } catch (e) { lastErr = e; }
  }
  throw lastErr;
}
export async function load(url, context, nextLoad) {
  if (url.endsWith('.json')) {
    const { readFile } = await import('node:fs/promises');
    const { fileURLToPath } = await import('node:url');
    const text = await readFile(fileURLToPath(url), 'utf8');
    return { format: 'module', shortCircuit: true, source: 'export default ' + text + ';' };
  }
  return nextLoad(url, context);
}
`;
register('data:text/javascript,' + encodeURIComponent(HOOK), { parentURL: import.meta.url });

const g = globalThis;
g.window = g;

class FakeAudio {
  constructor() {
    this.src = '';
    this.currentTime = 0;
    this.duration = 180;
    this.volume = 1;
    this.muted = false;
    this.playbackRate = 1;
    this.paused = true;
    this.preload = '';
    this.readyState = 0;
    this.error = null;
    this.ended = false;
  }
  addEventListener() {}
  removeEventListener() {}
  play() { this.paused = false; return Promise.resolve(); }
  pause() { this.paused = true; }
  load() {}
  removeAttribute(name) { if (name === 'src') this.src = ''; }
}
g.Audio = FakeAudio;

const savedQueues = [];
let playlists = [];

g.window.musicAPI = {
  async getPref() { return null; },
  async setPref() { return true; },
  async getUserPlaylists() { return JSON.parse(JSON.stringify(playlists)); },
  async addToUserPlaylist(id, song) {
    const pl = playlists.find((p) => p.id === id);
    if (!pl) return { success: false, error: 'missing' };
    pl.songs = [...(pl.songs || []), song];
    return { success: true, playlists };
  },
  async toggleFavorite(source, songId, song) {
    const fav = playlists.find((p) => p.id === 'favorites');
    const idx = (fav.songs || []).findIndex((s) => s.id === songId && s.source === source);
    if (idx >= 0) fav.songs.splice(idx, 1);
    else fav.songs = [...(fav.songs || []), { ...song, source, id: songId }];
    return { success: true, favorited: idx < 0, playlists };
  },
  async saveUserPlaylist(entry) {
    const pl = { id: 'new-pl', name: entry.name, songs: [], system: false };
    playlists.push(pl);
    return { success: true, playlist: pl, playlists };
  },
  async savePlayQueue(snapshot) { savedQueues.push(snapshot); return true; },
  async loadPlayQueue() { return null; },
  async getDownloadUrlSmart(song) {
    return { url: `https://cdn.example/${song.id}.mp3`, source: song.source, id: song.id };
  },
  async proxyPlay() { return { fileUrl: 'lanyue-stream://x' }; },
  async getLyrics() { return { lrc: '' }; },
  async syncDesktopLyric() { return null; },
  async trayUpdatePlayState() { return null; },
  async syncMiniPlayer() { return null; },
};

const { player, setQueue, playNext, persistQueue, next, playSong, _resetHeartbeatState } =
  await import('../src/renderer/app/stores/player.ts');
const {
  playlists: playlistState, loadPlaylists, toggleFavorite, isFavorite, addSongTo, addSongToNewPlaylist,
} = await import('../src/renderer/app/stores/playlist.ts');
const { toast, toastState, clearToasts } = await import('../src/renderer/app/core/toast.ts');
const { dialogState, settleDialog } = await import('../src/renderer/app/core/dialog.ts');

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (rel) => readFileSync(path.join(ROOT, rel), 'utf8');

function song(id, source = 'netease') {
  return { id, source, title: `歌${id}`, artist: '歌手', album: '专辑', duration: 180000 };
}

function reset() {
  _resetHeartbeatState();
  clearToasts();
  savedQueues.length = 0;
  playlists = [
    { id: 'favorites', name: '我喜欢', system: true, songs: [] },
    { id: 'pl-1', name: '我的歌单', system: false, songs: [] },
  ];
  playlistState.lists = [];
  setQueue([song('a'), song('b'), song('c')], 0);
}

test('下一首播放：插到当前曲之后，不追加到队尾、不打断当前曲', () => {
  reset();
  player.current = player.queue[0];
  const res = playNext(song('x'));
  assert.equal(res.count, 1);
  assert.deepEqual(player.queue.map((s) => s.id), ['a', 'x', 'b', 'c']);
  assert.equal(player.queueIdx, 0);
  assert.equal(player.current.id, 'a');
});

test('下一首播放：连续插队时后选的排在最前（紧跟当前曲）', () => {
  reset();
  setQueue([song('a'), song('b'), song('c')], 1);
  playNext(song('x'));
  playNext(song('y'));
  assert.deepEqual(player.queue.map((s) => s.id), ['a', 'b', 'y', 'x', 'c']);
  assert.equal(player.queueIdx, 1);
});

test('下一首播放：撤销只移除刚插入的条目，队列回到原样', () => {
  reset();
  const res = playNext(song('x'));
  assert.deepEqual(player.queue.map((s) => s.id), ['a', 'x', 'b', 'c']);
  assert.equal(res.undo(), true);
  assert.deepEqual(player.queue.map((s) => s.id), ['a', 'b', 'c']);
  assert.equal(res.undo(), false);
});

test('下一首播放：空队列时落在队首', () => {
  reset();
  setQueue([], -1);
  playNext(song('x'));
  assert.deepEqual(player.queue.map((s) => s.id), ['x']);
  assert.equal(player.queueIdx, 0);
});

test('下一首播放：播放推进过插入点后撤销，queueIdx 一同前移不指错歌', () => {
  reset();
  player.current = player.queue[0];
  const res = playNext(song('x'));
  assert.deepEqual(player.queue.map((s) => s.id), ['a', 'x', 'b', 'c']);
  player.queueIdx = 2; // 用户已切到 b
  assert.equal(res.undo(), true);
  assert.deepEqual(player.queue.map((s) => s.id), ['a', 'b', 'c']);
  assert.equal(player.queueIdx, 1);
  assert.equal(player.queue[player.queueIdx].id, 'b');
});

test('下一首播放：正在播的就是插入项时拒绝撤销', () => {
  reset();
  const res = playNext(song('x'));
  player.queueIdx = 1;
  assert.equal(res.undo(), false);
  assert.deepEqual(player.queue.map((s) => s.id), ['a', 'x', 'b', 'c']);
});

test('下一首播放：随机 / 单曲循环下 next() 仍先播刚插入的歌', async () => {
  reset();
  const wait = () => new Promise((r) => setTimeout(r, 30));
  player.mode = 'shuffle';
  setQueue([song('a'), song('b'), song('c')], 0);
  player.current = player.queue[0];
  playNext(song('x'));
  next();
  await wait();
  assert.equal(player.current.id, 'x');
  assert.equal(player.queueIdx, 1);

  player.mode = 'single';
  setQueue([song('a'), song('b')], 0);
  player.current = player.queue[0];
  playNext(song('y'));
  next(true);
  await wait();
  assert.equal(player.current.id, 'y');
  player.mode = 'order';
});

test('手动点播别的歌后，旧的「下一首播放」指定失效', async () => {
  reset();
  const wait = () => new Promise((r) => setTimeout(r, 30));
  setQueue([song('a'), song('b'), song('c'), song('d')], 0);
  player.current = player.queue[0];
  playNext(song('x'));
  const d = player.queue.find((s) => s.id === 'd');
  await playSong(d, { index: player.queue.indexOf(d) });
  await wait();
  assert.equal(player.current.id, 'd');
  next();
  await wait();
  // 顺序模式在队尾：留在 D，不会跳回 stale 的 X
  assert.equal(player.current.id, 'd');
});

test('队列持久化按插入后的顺序写入快照', async () => {
  reset();
  playNext(song('x'));
  await persistQueue();
  const last = savedQueues.at(-1);
  assert.deepEqual(last.queue.map((s) => s.id), ['a', 'x', 'b', 'c']);
});

test('收藏与加入歌单：菜单调用的 store 动作生效并同步列表', async () => {
  reset();
  await loadPlaylists();
  const s = song('x');
  await toggleFavorite(s);
  assert.equal(isFavorite(s), true);
  assert.equal(playlistState.lists.find((p) => p.id === 'favorites').songs.length, 1);
  await toggleFavorite(s);
  assert.equal(isFavorite(s), false);

  await addSongTo('pl-1', s);
  assert.equal(playlistState.lists.find((p) => p.id === 'pl-1').songs.length, 1);
});

test('菜单的「新建歌单…」：建好后把当前歌曲直接加入', async () => {
  reset();
  await loadPlaylists();
  const pending = addSongToNewPlaylist(song('x'));
  await new Promise((r) => setTimeout(r, 0));
  assert.equal(dialogState.open, true);
  dialogState.inputValue = '新歌单';
  settleDialog(true);
  const ok = await pending;
  assert.equal(ok, true);
  const created = playlistState.lists.find((p) => p.name === '新歌单');
  assert.ok(created);
  assert.equal(created.songs.length, 1);
});

test('歌曲信息对话框：只读字段行与关闭按钮', async () => {
  const { infoDialog } = await import('../src/renderer/app/core/dialog.ts');
  const pending = infoDialog({ title: '歌曲信息', rows: [{ label: '歌曲', value: '晴天' }] });
  assert.equal(dialogState.open, true);
  assert.equal(dialogState.kind, 'info');
  assert.deepEqual(dialogState.rows, [{ label: '歌曲', value: '晴天' }]);
  settleDialog(true);
  assert.equal(await pending, true);
  assert.equal(dialogState.open, false);
});

test('提示条可以携带撤销动作（下一首播放的撤销入口）', () => {
  reset();
  let ran = 0;
  toast.success('已设为下一首播放', 3200, { label: '撤销', run: () => { ran += 1; } });
  const last = toastState.items.at(-1);
  assert.equal(last.action.label, '撤销');
  last.action.run();
  assert.equal(ran, 1);
});

test('五类歌曲行入口都接了全局菜单，菜单本体挂载在 AppShell', () => {
  const table = read('src/renderer/app/components/data/SongTable.vue');
  assert.match(table, /@contextmenu\.prevent="openRowMenu/);
  assert.match(table, /t\('menu\.more'\)/);
  assert.match(table, /openSongMenu\(/);

  assert.match(table, /e\.target\.closest\('button, input, a, select, textarea'\)/);

  const local = read('src/renderer/app/components/data/LocalSongTable.vue');
  assert.match(local, /@contextmenu\.prevent="openRowMenu/);
  assert.match(local, /openSongMenu\(/);
  assert.match(local, /local: true/);
  assert.match(local, /e\.target\.closest\('button, input, a, select, textarea'\)/);

  const discover = read('src/renderer/app/components/data/DiscoverRankList.vue');
  assert.match(discover, /@contextmenu\.prevent="openMenu\(\$event, first, 0\)"/);
  assert.match(discover, /@contextmenu\.prevent="openMenu\(\$event, s, i \+ 1\)"/);

  const queue = read('src/renderer/app/components/player/PlayQueueDrawer.vue');
  assert.match(queue, /@contextmenu="openRowMenu\(i, \$event\)"/);
  assert.match(queue, /t\('menu\.more'\)/);

  assert.match(read('src/renderer/app/components/shell/AppShell.vue'), /<SongContextMenu \/>/);

  const menu = read('src/renderer/app/components/data/SongContextMenu.vue');
  for (const key of ['menu.playNext', 'menu.addToPlaylist', 'menu.favorite', 'menu.info']) {
    assert.match(menu, new RegExp(key.replace('.', '\\.')));
  }
  assert.match(menu, /playNext\(/);
  assert.match(menu, /addSongTo\(/);
  assert.match(menu, /addSongToNewPlaylist\(/);
  assert.match(menu, /toggleFavorite\(/);
  assert.match(menu, /infoDialog\(/);
  assert.match(menu, /e\.key === 'Escape'/);
  assert.match(menu, /ArrowDown/);
});

test('歌单视图给 SongTable 打开「从歌单移除」额外菜单项', () => {
  const playlist = read('src/renderer/app/views/PlaylistView.vue');
  assert.match(playlist, /:removable="/);
  assert.match(playlist, /@remove="onRemove"/);
  const table = read('src/renderer/app/components/data/SongTable.vue');
  assert.match(table, /id: 'remove'/);
  assert.match(table, /pl\.row\.remove/);
});
