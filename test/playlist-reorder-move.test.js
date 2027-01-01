/**
 * 歌单内拖拽排序 + 批量移动到歌单（渲染层 store / 对话框 / 静态接线）
 *
 * 行为面：重排算法、乐观更新与持久化、失败回滚、非默认顺序拒绝重排、
 *         批量移动的确认框、取消不落盘、单选直接移动、新建歌单并移动、M3U 导出跟随新顺序。
 * 接线面：SongTable 拖拽/键盘换序、PlaylistView 传参、SongContextMenu 移动子菜单、
 *         pick 对话框与中英词条齐全。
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

let copiedText = '';
Object.defineProperty(g, 'navigator', {
  configurable: true,
  value: { clipboard: { async writeText(text) { copiedText = text; } } },
});

const song = (id, source = 'netease') => ({
  id: String(id), source, title: `歌${id}`, artist: '歌手', album: '专辑', duration: 180000,
});

let playlists = [];
const saveCalls = [];
const moveCalls = [];
let saveFail = false;
let moveFail = false;
let newPlSeq = 0;

function clone(v) { return JSON.parse(JSON.stringify(v)); }

g.window.musicAPI = {
  async getPref() { return null; },
  async setPref() { return true; },
  async getUserPlaylists() { return clone(playlists); },
  async saveUserPlaylist(entry) {
    saveCalls.push(clone(entry));
    if (saveFail) return { success: false, error: 'save-fail' };
    if (entry && entry.id) {
      const idx = playlists.findIndex((p) => p.id === entry.id);
      if (idx >= 0) {
        playlists[idx] = { ...playlists[idx], ...clone(entry), updatedAt: Date.now() };
        return { success: true, playlist: clone(playlists[idx]) };
      }
    }
    newPlSeq += 1;
    const pl = { id: `pl_new_${newPlSeq}`, name: entry.name, songs: entry.songs || [], system: false };
    playlists.push(pl);
    return { success: true, playlist: clone(pl) };
  },
  async moveToUserPlaylist(sourceId, targetId, entries) {
    moveCalls.push({ sourceId, targetId, entries: clone(entries) });
    if (moveFail) return { success: false, error: 'move-fail' };
    const src = playlists.find((p) => p.id === sourceId);
    const tgt = playlists.find((p) => p.id === targetId);
    if (!src || !tgt || sourceId === targetId) return { success: false, error: 'bad-target' };
    const keys = new Set(entries.map((e) => `${e.id}:${e.source}`));
    const moving = (src.songs || []).filter((s) => keys.has(`${s.id}:${s.source}`));
    if (!moving.length) return { success: false, error: 'not-found' };
    const existing = new Set((tgt.songs || []).map((s) => `${s.id}:${s.source}`));
    const additions = moving.filter((s) => !existing.has(`${s.id}:${s.source}`));
    tgt.songs = [...(tgt.songs || []), ...additions];
    src.songs = (src.songs || []).filter((s) => !keys.has(`${s.id}:${s.source}`));
    return { success: true, moved: moving.length, added: additions.length, skipped: moving.length - additions.length };
  },
  async removeFromUserPlaylist() { return { success: true }; },
};

const {
  playlists: state, loadPlaylists, reorderActive, moveSongInList,
  moveSelectedToPlaylist, moveSongsToPlaylist, moveSongsToNewPlaylist,
  moveSelectedToNewPlaylist, toggleSelect, exportActiveM3U, activeSongs,
} = await import('../src/renderer/app/stores/playlist.ts');
const { toastState, clearToasts } = await import('../src/renderer/app/core/toast.ts');
const { dialogState, settleDialog, pickDialog } = await import('../src/renderer/app/core/dialog.ts');

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (rel) => readFileSync(path.join(ROOT, rel), 'utf8');

const basePlaylists = () => [
  { id: 'favorites', name: '收藏', system: true, songs: [] },
  { id: 'pl-a', name: '歌单A', system: false, songs: [song(1), song(2), song(3)] },
  { id: 'pl-b', name: '歌单B', system: false, songs: [] },
];

async function reset() {
  clearToasts();
  saveCalls.length = 0;
  moveCalls.length = 0;
  saveFail = false;
  moveFail = false;
  newPlSeq = 0;
  copiedText = '';
  playlists = basePlaylists();
  state.keyword = '';
  state.sort = 'default';
  state.batchMode = false;
  state.selected = new Set();
  state.trashMode = false;
  state.aggregate.active = false;
  state.lists = [];
  state.activeId = 'pl-a';
  dialogState.open = false;
  dialogState.resolve = null;
  await loadPlaylists();
  state.activeId = 'pl-a';
}

// ── 重排算法 ─────────────────────────────────────────

test('moveSongInList: 先删后插语义与不可变', () => {
  const src = ['a', 'b', 'c', 'd'];
  assert.deepEqual(moveSongInList(src, 0, 2), ['b', 'c', 'a', 'd']);
  assert.deepEqual(moveSongInList(src, 3, 1), ['a', 'd', 'b', 'c']);
  assert.deepEqual(src, ['a', 'b', 'c', 'd']);
  assert.equal(moveSongInList(src, 0, 0), null);
  assert.equal(moveSongInList(src, -1, 2), null);
  assert.equal(moveSongInList(src, 0, 4), null);
  assert.equal(moveSongInList(src, 0.5, 1), null);
});

// ── store 重排 + 持久化 ───────────────────────────────

test('reorderActive: 本地顺序与落盘顺序一起变，M3U 导出跟随新顺序', async () => {
  await reset();
  const ok = await reorderActive(0, 2);
  assert.equal(ok, true);
  assert.deepEqual(activeSongs.value.map((s) => s.id), ['2', '3', '1']);
  const saved = saveCalls.at(-1);
  assert.equal(saved.id, 'pl-a');
  assert.deepEqual(saved.songs.map((s) => s.id), ['2', '3', '1']);
  assert.deepEqual(playlists.find((p) => p.id === 'pl-a').songs.map((s) => s.id), ['2', '3', '1'], '主进程已持久化');

  await exportActiveM3U();
  const titleOrder = copiedText.split('\n').filter((l) => l.startsWith('#EXTINF')).map((l) => l.split(' - ').pop());
  assert.deepEqual(titleOrder, ['歌2', '歌3', '歌1'], '导出 M3U 跟随拖拽后的顺序');
});

test('reorderActive: 保存失败回滚原顺序并提示', async () => {
  await reset();
  saveFail = true;
  const ok = await reorderActive(0, 1);
  assert.equal(ok, false);
  assert.deepEqual(activeSongs.value.map((s) => s.id), ['1', '2', '3']);
  assert.ok(toastState.items.some((i) => i.type === 'error' && i.message?.includes('save-fail')));
});

test('reorderActive: 非默认顺序 / 搜索过滤 / 聚合视图一律拒绝（展示下标≠存储下标）', async () => {
  await reset();
  state.sort = 'title';
  assert.equal(await reorderActive(0, 1), false);
  state.sort = 'default';
  state.keyword = '歌';
  assert.equal(await reorderActive(0, 1), false);
  state.keyword = '';
  state.aggregate.active = true;
  assert.equal(await reorderActive(0, 1), false);
  state.aggregate.active = false;
  assert.equal(saveCalls.length, 0, '被拒绝时不得落盘');
  assert.deepEqual(activeSongs.value.map((s) => s.id), ['1', '2', '3']);
});

// ── 批量移动 ─────────────────────────────────────────

test('批量移动：有确认框；确认后一次 IPC 原子迁移并清空选择', async () => {
  await reset();
  state.batchMode = true;
  toggleSelect(song(1));
  toggleSelect(song(3));

  const p = moveSelectedToPlaylist('pl-b');
  assert.equal(dialogState.open, true);
  assert.equal(dialogState.kind, 'confirm');
  assert.match(dialogState.body, /2/);
  assert.match(dialogState.body, /歌单B/);
  assert.equal(moveCalls.length, 0, '确认前不得发 IPC');

  settleDialog(true);
  assert.equal(await p, true);
  assert.equal(moveCalls.length, 1);
  assert.equal(moveCalls[0].sourceId, 'pl-a');
  assert.equal(moveCalls[0].targetId, 'pl-b');
  assert.deepEqual(moveCalls[0].entries.map((e) => e.id), ['1', '3']);
  assert.equal(state.selected.size, 0);
  assert.equal(state.batchMode, false);
  assert.deepEqual(activeSongs.value.map((s) => s.id), ['2']);
  assert.deepEqual(playlists.find((p2) => p2.id === 'pl-b').songs.map((s) => s.id), ['1', '3']);
  assert.ok(toastState.items.some((i) => i.message?.includes('已移动 2 首')));
});

test('批量移动：取消确认不发 IPC、不改数据、保留选择', async () => {
  await reset();
  state.batchMode = true;
  toggleSelect(song(1));
  toggleSelect(song(3));

  const p = moveSelectedToPlaylist('pl-b');
  settleDialog(false);
  assert.equal(await p, false);
  assert.equal(moveCalls.length, 0);
  assert.equal(state.selected.size, 2);
  assert.deepEqual(activeSongs.value.map((s) => s.id), ['1', '2', '3']);
});

test('单选移动（右键菜单）：不弹确认直接迁移；失败提示不丢数据', async () => {
  await reset();
  const ok = await moveSongsToPlaylist('pl-a', 'pl-b', [song(2)]);
  assert.equal(ok, true);
  assert.equal(dialogState.open, false);
  assert.equal(moveCalls.length, 1);
  assert.deepEqual(activeSongs.value.map((s) => s.id), ['1', '3']);

  moveFail = true;
  const bad = await moveSongsToPlaylist('pl-a', 'pl-b', [song(1)]);
  assert.equal(bad, false);
  assert.ok(toastState.items.some((i) => i.type === 'error' && i.message?.includes('move-fail')));
  assert.deepEqual(activeSongs.value.map((s) => s.id), ['1', '3'], '失败后源歌单不变');
});

test('右键批量移动：成功后同样摘除选择并退出批量模式；失败保留选择', async () => {
  await reset();
  state.batchMode = true;
  toggleSelect(song(1));
  toggleSelect(song(3));

  moveFail = true;
  const pFail = moveSongsToPlaylist('pl-a', 'pl-b', [song(1), song(3)]);
  assert.equal(dialogState.open, true);
  settleDialog(true);
  assert.equal(await pFail, false);
  assert.equal(state.selected.size, 2, '失败时保留选择');
  assert.equal(state.batchMode, true);

  moveFail = false;
  const pOk = moveSongsToPlaylist('pl-a', 'pl-b', [song(1), song(3)]);
  settleDialog(true);
  assert.equal(await pOk, true);
  assert.equal(state.selected.size, 0);
  assert.equal(state.batchMode, false);
  assert.deepEqual(activeSongs.value.map((s) => s.id), ['2']);
});

test('新建歌单并移动：命名即确认，不再弹二次确认', async () => {
  await reset();
  const p = moveSongsToNewPlaylist('pl-a', [song(1), song(2)]);
  assert.equal(dialogState.open, true);
  assert.equal(dialogState.kind, 'prompt');
  dialogState.inputValue = '新歌单';
  settleDialog(true);
  assert.equal(await p, true);
  assert.equal(dialogState.open, false, '命名后不再弹二次确认');
  assert.equal(moveCalls.length, 1);
  assert.equal(moveCalls[0].targetId, 'pl_new_1');
  assert.deepEqual(moveCalls[0].entries.map((e) => e.id), ['1', '2']);
});

test('批量选择后「新建歌单并移动」同样清空选择', async () => {
  await reset();
  state.batchMode = true;
  toggleSelect(song(3));
  const p = moveSelectedToNewPlaylist();
  dialogState.inputValue = '另一个';
  settleDialog(true);
  assert.equal(await p, true);
  assert.equal(state.selected.size, 0);
  assert.equal(state.batchMode, false);
  assert.deepEqual(activeSongs.value.map((s) => s.id), ['1', '2']);
});

// ── pick 对话框 ──────────────────────────────────────

test('pickDialog: 选中选项返回 id，取消返回 null', async () => {
  const p1 = pickDialog({ title: '选歌单', options: [{ id: 'a', label: 'A' }, { id: 'b', label: 'B' }] });
  assert.equal(dialogState.kind, 'pick');
  assert.equal(dialogState.okText, '', 'pick 对话框不显示确定按钮（点选项即结单）');
  settleDialog(true, 'b');
  assert.equal(await p1, 'b');

  const p2 = pickDialog({ title: '选歌单', options: [{ id: 'a', label: 'A' }] });
  settleDialog(false);
  assert.equal(await p2, null);
});

// ── 静态接线与词条 ───────────────────────────────────

test('接线：SongTable 支持拖拽/Alt 键换序与 moveFrom 菜单上下文', () => {
  const src = read('src/renderer/app/components/data/SongTable.vue');
  assert.match(src, /reorderable\?: boolean/);
  assert.match(src, /:draggable="local \? undefined : canDrag"/);
  assert.match(src, /@dragstart="onDragStart\(/);
  assert.match(src, /@dragover="onDragOver\(/);
  assert.match(src, /@drop\.prevent="onDrop\(/);
  assert.match(src, /@dragend="onDragEnd"/);
  assert.match(src, /emit\('reorder', from, i\)/);
  assert.match(src, /e\.altKey && \(e\.key === 'ArrowUp' \|\| e\.key === 'ArrowDown'\)/);
  assert.match(src, /sourceId: props\.moveFrom, songs/);
});

test('接线：PlaylistView 传 reorderable/move-from，批量条有移动按钮', () => {
  const src = read('src/renderer/app/views/PlaylistView.vue');
  assert.match(src, /:reorderable="canReorder"/);
  assert.match(src, /@reorder="onReorder"/);
  assert.match(src, /:move-from="moveSourceId"/);
  assert.match(src, /pickDialog\(/);
  assert.match(src, /moveSelectedToPlaylist/);
  assert.match(src, /moveSelectedToNewPlaylist/);
  assert.match(src, /@click="onMoveSelected"/);
});

test('接线：SongContextMenu 增加「移动到歌单」子菜单（多选文案）', () => {
  const src = read('src/renderer/app/components/data/SongContextMenu.vue');
  assert.match(src, /moveSongsToPlaylist/);
  assert.match(src, /moveSongsToNewPlaylist/);
  assert.match(src, /menu\.moveToPlaylistN/);
  assert.match(src, /: t\('menu\.moveToPlaylist'\)/);
});

test('接线：DialogHost 渲染 pick 选项，选项点击结算', () => {
  const src = read('src/renderer/app/components/shell/DialogHost.vue');
  assert.match(src, /dialogState\.kind === 'pick'/);
  assert.match(src, /settleDialog\(true, o\.id\)/);
});

test('i18n：新增词条中英文齐全且非空', () => {
  const zh = JSON.parse(read('src/renderer/app/core/lang/zh.json'));
  const en = JSON.parse(read('src/renderer/app/core/lang/en.json'));
  const keys = [
    'menu.moveToPlaylist', 'menu.moveToPlaylistN',
    'pl.dragHint', 'pl.reorderFailed', 'pl.moveTitle', 'pl.moveBody', 'pl.moveNew',
    'pl.moveSelected', 'pl.movedCount', 'pl.moveFailed', 'pl.moveConfirmTitle',
    'pl.moveConfirmBody', 'pl.moveOk',
  ];
  for (const k of keys) {
    assert.ok(zh[k] && String(zh[k]).trim(), `zh 缺少 ${k}`);
    assert.ok(en[k] && String(en[k]).trim(), `en 缺少 ${k}`);
  }
});
