/**
 * 下载历史、曲库扫描、专辑/歌手翻页、歌单批量删除、MCP 启停。
 * 假 IPC，不触网。语言包/TS 加载钩子走共享 helper，不再从别的测试源码里抠字符串。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { registerEsmHook } from './helpers/esmHook.mjs';
import { createFakeAudio } from './helpers/fakeAudio.js';

registerEsmHook(import.meta.url);

const g = globalThis;
g.window = g;

const FakeAudio = createFakeAudio({ muted: true, duration: 0, events: false, countPlays: false, setsReadyOnPlay: false, loadResetsReady: false });
g.Audio = FakeAudio;

const copied = [];
const clip = { writeText: async (text) => { copied.push(String(text)); } };
try {
  g.navigator.clipboard = clip;
} catch {
  Object.defineProperty(g.navigator, 'clipboard', { value: clip, configurable: true });
}

const handlers = Object.create(null);
g.__LY_MOCK__ = new Proxy(handlers, {
  get(target, prop) {
    if (typeof prop !== 'string') return undefined;
    if (Object.prototype.hasOwnProperty.call(target, prop)) return target[prop];
    return async () => null;
  },
});

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (rel) => readFileSync(path.join(ROOT, rel), 'utf8');

const { downloads, loadHistory } = await import('../src/renderer/app/stores/download.ts');
const { library, scanLibrary, chooseDirectory } = await import('../src/renderer/app/stores/library.ts');
const { search, doSearch, searchResultSlot } = await import('../src/renderer/app/stores/search.ts');
const {
  playlists, removeSelected, dedupeActive, exportActiveM3U,
} = await import('../src/renderer/app/stores/playlist.ts');
const { settings, toggleMcpService, retryMcpService } = await import('../src/renderer/app/stores/settings/index.ts');
const { toastState } = await import('../src/renderer/app/core/toast.ts');
const { dialogState, settleDialog } = await import('../src/renderer/app/core/dialog.ts');

function flush() {
  return new Promise((resolve) => { setTimeout(resolve, 0); });
}

// job 层推送事件（onJobProgress / onJobFinished）的假实现：与真主进程一样，
// 先订阅、后 startJob，终态事件按 jobId 匹配到对应 store 的会话。
const jobEvents = { progress: new Set(), finished: new Set() };
handlers.onJobProgress = (cb) => {
  jobEvents.progress.add(cb);
  return () => jobEvents.progress.delete(cb);
};
handlers.onJobFinished = (cb) => {
  jobEvents.finished.add(cb);
  return () => jobEvents.finished.delete(cb);
};

function emitJobFinished(payload) {
  for (const cb of [...jobEvents.finished]) cb(payload);
}

/** 扫描 job 的假 startJob：记录请求的目录，由用例手动推送终态 */
function setupScanJobMock() {
  const calls = [];
  const jobs = [];
  let id = 0;
  handlers.startJob = (kind, params) => {
    calls.push(params.dirPath);
    const jobId = `scan-job-${++id}`;
    jobs.push({ jobId, dir: params.dirPath });
    return { jobId };
  };
  handlers.cancelJob = () => ({ ok: true });
  return { calls, jobs };
}

function song(id, source = 'qq') {
  return { id, source, title: '歌' + id, artist: '人', album: '专', duration: 180000 };
}

function rows(n, prefix) {
  return Array.from({ length: n }, (_, i) => ({
    mid: prefix + i, id: prefix + i, name: 'n' + i, title: 't' + i, source: 'kugou',
  }));
}

test('结果槽位：没关键词只欢迎，有关键词按类型分开', () => {
  assert.equal(searchResultSlot({ keyword: '', type: 'song' }), 'welcome');
  assert.equal(searchResultSlot({ keyword: '  ', type: 'singer' }), 'welcome');
  assert.equal(searchResultSlot({ keyword: '周', type: 'song' }), 'songs');
  assert.equal(searchResultSlot({ keyword: '周', type: 'album' }), 'albums');
  assert.equal(searchResultSlot({ keyword: '周', type: 'singer' }), 'singers');
});

test('过期的下载历史不能覆盖较新的一页，也不能提前结束加载', async () => {
  const pending = [];
  handlers.queryHistory = () => new Promise((resolve, reject) => {
    pending.push({ resolve, reject });
  });
  downloads.history.limit = 50;
  downloads.history.keyword = '';
  downloads.history.status = 'all';
  downloads.history.sort = 'recent';
  downloads.history.error = '';

  const first = loadHistory(1);
  const second = loadHistory(2);
  assert.equal(pending.length, 2);

  pending[0].reject(new Error('slow'));
  await first;
  assert.equal(downloads.history.loading, true);
  assert.equal(downloads.history.error, '');

  pending[1].resolve({ items: [{ id: 'new' }], total: 8 });
  await second;
  assert.equal(downloads.history.loading, false);
  assert.equal(downloads.history.items[0].id, 'new');
  assert.equal(downloads.history.total, 8);
  assert.equal(downloads.history.page, 2);

  const late = [];
  handlers.queryHistory = () => new Promise((resolve) => { late.push(resolve); });
  const older = loadHistory(1);
  const newer = loadHistory(4);
  late[1]({ items: [{ id: 'page4' }], total: 4 });
  await newer;
  late[0]({ items: [{ id: 'stale' }], total: 99 });
  await older;
  assert.equal(downloads.history.items[0].id, 'page4');
  assert.equal(downloads.history.total, 4);
  assert.equal(downloads.history.error, '');
  assert.equal(downloads.history.loading, false);
});

function scanFinished(jobId, songs) {
  emitJobFinished({
    jobId, kind: 'library-scan', status: 'done', done: songs.length, total: songs.length,
    error: null, result: { songs, count: songs.length, incremental: true },
  });
}

test('扫描进行中再选目录：旧结果不写回，结束后扫用户最后选的目录', async () => {
  const { calls, jobs } = setupScanJobMock();
  const prefs = [];
  handlers.setPref = async (key, value) => { prefs.push([key, value]); return true; };
  handlers.selectDir = async () => 'D:/new';

  library.songs = [{ title: 'before', filePath: 'b' }];
  library.dirPath = 'D:/old';
  library.error = '';
  const oldScan = scanLibrary('D:/old', true);
  await flush();
  assert.deepEqual(calls, ['D:/old']);
  assert.equal(jobs.length, 1);

  const choosing = chooseDirectory();
  await flush();
  assert.equal(library.dirPath, 'D:/new');
  assert.deepEqual(prefs.at(-1), ['localDirPath', 'D:/new']);
  assert.deepEqual(calls, ['D:/old']);

  scanFinished(jobs[0].jobId, [{ title: 'old', filePath: 'o' }]);
  await oldScan;
  await flush();
  assert.equal(library.dirPath, 'D:/new');
  assert.notEqual(library.songs[0] && library.songs[0].title, 'old');
  assert.deepEqual(calls, ['D:/old', 'D:/new']);

  scanFinished(jobs[1].jobId, [{ title: 'new', filePath: 'n' }]);
  await choosing;
  assert.equal(library.dirPath, 'D:/new');
  assert.equal(library.songs[0].title, 'new');
  assert.equal(library.scanning, false);
});

test('排队中的中间目录不打进主进程，只扫最后一次', async () => {
  const { calls, jobs } = setupScanJobMock();
  library.dirPath = '';
  library.songs = [];
  const a = scanLibrary('D:/A', true);
  const b = scanLibrary('D:/B', true);
  const c = scanLibrary('D:/C', true);
  await flush();
  // 还没打到主进程的前两次直接让路，只扫最后选的目录。
  assert.deepEqual(calls, ['D:/C']);
  scanFinished(jobs[0].jobId, [{ title: 'C', filePath: 'c' }]);
  await Promise.all([a, b, c]);
  assert.equal(library.dirPath, 'D:/C');
  assert.equal(library.songs[0].title, 'C');
  assert.equal(library.scanning, false);
});

test('酷狗歌手一页 10 条、总数更大时有下一页；翻过两页仍按实际条数累加', async () => {
  handlers.searchSinger = async (_kw, _source, page) => {
    const count = page >= 3 ? 6 : 10;
    return { singers: rows(count, 's' + page + '-'), total: 26 };
  };
  search.keyword = '周';
  search.type = 'singer';
  search.source = 'kugou';
  await doSearch(1);
  assert.equal(search.hasNext, true, '10 条但 total=26 应该还能翻');
  await doSearch(2);
  assert.equal(search.hasNext, true, '已看 20 条，总数 26，不能按写死的 20 当成到头');
  await doSearch(3);
  assert.equal(search.hasNext, false);
});

test('网易云专辑最后一页按累计条数收口，空页没有下一页', async () => {
  handlers.searchAlbum = async (_kw, _source, page) => {
    if (page === 1) return { albums: rows(30, 'a'), total: 55 };
    if (page === 2) return { albums: rows(25, 'b'), total: 55 };
    return { albums: [], total: 55 };
  };
  search.keyword = '专辑';
  search.type = 'album';
  search.source = 'netease';
  await doSearch(1);
  assert.equal(search.hasNext, true);
  await doSearch(2);
  assert.equal(search.hasNext, false, '30+25 已经等于 total，不能因为本页 ≥20 再给下一页');

  handlers.searchAlbum = async () => ({ albums: [], total: 40 });
  search.keyword = '空专辑';
  await doSearch(1);
  assert.equal(search.hasNext, false);
});

test('没有 total 时用接口 limit，没有 limit 才退回 20', async () => {
  handlers.searchSinger = async () => ({ singers: rows(10, 'p'), limit: 10 });
  search.keyword = '限';
  search.type = 'singer';
  search.source = 'kugou';
  await doSearch(1);
  assert.equal(search.hasNext, true);

  handlers.searchSinger = async () => ({ singers: rows(10, 'q') });
  search.keyword = '无总数';
  await doSearch(1);
  assert.equal(search.hasNext, false);
});

test('批量移除有失败时提示错误并只留失败项，全部成功才提示成功', async () => {
  const lists = [{
    id: 'p1', name: '单', songs: [song('1'), song('2')],
  }];
  handlers.getUserPlaylists = async () => lists;
  playlists.lists = lists;
  playlists.activeId = 'p1';
  playlists.keyword = '';
  playlists.sort = 'default';
  playlists.batchMode = true;
  playlists.selected = new Set(['1:qq', '2:qq']);
  toastState.items.splice(0);
  handlers.removeFromUserPlaylist = async (_pid, id) => (
    id === '2' ? { success: false, error: 'no' } : { success: true }
  );

  await removeSelected();
  const last = toastState.items.at(-1);
  assert.equal(last && last.type, 'error');
  assert.equal(toastState.items.some((item) => item.type === 'success'), false);
  assert.deepEqual([...playlists.selected], ['2:qq']);
  assert.equal(playlists.batchMode, true);

  toastState.items.splice(0);
  playlists.selected = new Set(['1:qq']);
  handlers.removeFromUserPlaylist = async () => ({ success: true });
  await removeSelected();
  assert.equal(toastState.items.at(-1).type, 'success');
  assert.equal(playlists.selected.size, 0);
  assert.equal(playlists.batchMode, false);
});

test('去重删除失败不报成功，失败项留在选中里', async () => {
  const dup = song('9');
  const lists = [{ id: 'p2', name: '重', songs: [dup, { ...dup }] }];
  handlers.getUserPlaylists = async () => lists;
  playlists.lists = lists;
  playlists.activeId = 'p2';
  playlists.keyword = '';
  playlists.selected.clear();
  playlists.batchMode = false;
  toastState.items.splice(0);
  handlers.removeFromUserPlaylist = async () => ({ success: false, error: 'x' });

  const job = dedupeActive();
  await flush();
  assert.equal(dialogState.open, true);
  settleDialog(true);
  await job;
  const last = toastState.items.at(-1);
  assert.equal(last && last.type, 'error');
  assert.equal(toastState.items.some((item) => item.type === 'success'), false);
  assert.equal(playlists.selected.has('9:qq'), true);
  assert.equal(playlists.batchMode, true);
});

test('导出 M3U 用真正的换行，不是反斜杠加 n', async () => {
  const lists = [{
    id: 'p3', name: '出', songs: [{ ...song('3'), filePath: 'C:/a.mp3', duration: 2000 }],
  }];
  playlists.lists = lists;
  playlists.activeId = 'p3';
  playlists.keyword = '';
  copied.length = 0;
  await exportActiveM3U();
  const text = copied.at(-1) || '';
  assert.match(text, /#EXTM3U\n#EXTINF:2,/);
  assert.equal(text.includes('\\n'), false);
});

test('已启用但未运行时停止发 enabled:false，重试发 enabled:true', async () => {
  const patches = [];
  handlers['mcp-set-config'] = async (patch) => {
    patches.push(patch);
    return { success: true };
  };
  const busy = { enabled: true, running: false, rateLimited: 0, port: 9, url: '' };
  settings.mcp.status = { ...busy };
  await toggleMcpService();
  assert.deepEqual(patches.at(-1), { enabled: false });

  settings.mcp.status = { ...busy };
  await retryMcpService();
  assert.deepEqual(patches.at(-1), { enabled: true });

  settings.mcp.status = { enabled: false, running: false, rateLimited: 0, port: 9, url: '' };
  await toggleMcpService();
  assert.deepEqual(patches.at(-1), { enabled: true });
});

test('歌单页展示加载/错误和重试，搜索与预览把队列、下载接上', () => {
  const playlistView = read('src/renderer/app/views/PlaylistView.vue');
  const searchView = read('src/renderer/app/views/SearchView.vue');
  const peek = read('src/renderer/app/components/data/PlaylistPeek.vue');
  const panel = read('src/renderer/app/components/settings/McpPanel.vue');
  const loadAt = playlistView.indexOf('playlists.loading');
  const errAt = playlistView.indexOf('playlists.error');
  const emptyAt = playlistView.indexOf("t('pl.card.empty')");
  assert.ok(loadAt > 0 && errAt > loadAt && emptyAt > errAt);
  assert.match(playlistView, /@click="loadPlaylists"/);
  assert.match(playlistView, /@queue="onQueue"/);
  assert.match(playlistView, /@download="onDownload"/);
  assert.match(searchView, /resultSlot === 'welcome'/);
  assert.match(searchView, /resultSlot === 'songs'/);
  assert.match(searchView, /resultSlot === 'albums'/);
  assert.match(searchView, /resultSlot === 'singers'/);
  assert.doesNotMatch(searchView, /v-else class="singer-list"/);
  assert.match(peek, /@queue="onQueue"/);
  assert.match(peek, /@download="onDownload"/);
  assert.match(panel, /enabled \? t\('settings\.general\.mcpStop'\)/);
  assert.match(panel, /v-if="enabled && !running"/);
  assert.match(panel, /retryMcpService/);
});

test('zh/en 键集与占位符一致', () => {
  const zh = JSON.parse(read('src/renderer/app/core/lang/zh.json'));
  const en = JSON.parse(read('src/renderer/app/core/lang/en.json'));
  assert.deepEqual(Object.keys(zh).sort(), Object.keys(en).sort());
  const ph = (s) => [...String(s).matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort().join(',');
  for (const key of Object.keys(zh)) {
    if (typeof zh[key] === 'string' && typeof en[key] === 'string') {
      assert.equal(ph(zh[key]), ph(en[key]), key);
    }
  }
  for (const key of ['pl.loading', 'pl.removePartial', 'settings.general.mcpRetry']) {
    assert.equal(typeof zh[key], 'string');
    assert.equal(typeof en[key], 'string');
  }
});
