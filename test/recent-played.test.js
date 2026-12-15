/**
 * 最近播放条目字段保留守卫（审计批② M10）—— 新渲染层
 *
 * 旧层实现在 src/renderer/js/player/stats.js，随旧渲染层整层删除；
 * 新层等价实现是 src/renderer/app/core/recent.ts（持久化形状照旧：
 * 键 recentlyPlayed，条目字段 id / album / filePath 一律保留）。
 */
const test = require('node:test');
const assert = require('node:assert');
const path = require('node:path');
const { register } = require('node:module');
const { pathToFileURL } = require('node:url');

// recent.ts 内部写的是无后缀相对 import（./prefs），node --test 不走 Vite，解析不到；
// 复用仓库既有钩子补扩展名，不改生产模块的引用写法。
register(pathToFileURL(path.join(__dirname, 'esm-ts-resolve.mjs')).href, {
  parentURL: pathToFileURL(__filename).href,
});

/** 渲染层只消费 preload 注入的 window.musicAPI；测试里打同样的桩 */
function stubApi() {
  globalThis.window = {
    musicAPI: {
      getPref: async () => null,
      setPref: async () => true,
    },
  };
}

test('addRecent: 保留 id/album/filePath，重放与本地播放才有据可依', async () => {
  stubApi();
  const { addRecent, recent } = await import('../src/renderer/app/core/recent.ts');

  addRecent({
    id: '186016', source: 'netease', title: '测试歌', artist: '某人',
    album: '测试专辑', filePath: 'C:\\music\\测试歌.mp3',
    cover: 'data:image/png;base64,x', duration: 180,
  });
  const r = recent.items[0];
  assert.strictEqual(r.id, '186016', '缺 id → getDownloadUrlSmart 取不了流');
  assert.strictEqual(r.album, '测试专辑');
  assert.strictEqual(r.filePath, 'C:\\music\\测试歌.mp3', '缺 filePath → 本地歌曲点不动');
  assert.strictEqual(r.source, 'netease');
  assert.strictEqual(r.title, '测试歌');
});

test('addRecent: 去重仍按 title+artist+source，不因字段扩展而重复堆积', async () => {
  stubApi();
  const { addRecent, recent } = await import('../src/renderer/app/core/recent.ts');

  addRecent({ id: '1', source: 'qq', title: 'T', artist: 'A' });
  addRecent({ id: '2', source: 'qq', title: 'T', artist: 'A' });
  const hits = recent.items.filter((s) => s.title === 'T' && s.artist === 'A');
  assert.strictEqual(hits.length, 1, '同一首只保留最新一条');
  assert.strictEqual(hits[0].id, '2', '保留的是最新一次播放');
});

test('addRecent: 无 title / 空对象不记录', async () => {
  stubApi();
  const { addRecent, recent, clearRecent } = await import('../src/renderer/app/core/recent.ts');
  clearRecent();
  addRecent(null);
  addRecent(undefined);
  addRecent({});
  addRecent({ title: '' });
  assert.deepStrictEqual(recent.items, []);
});

test('addRecent: 缺省字段兜底（歌手词条 / 空串 / 时长 0）', async () => {
  stubApi();
  const { addRecent, recent, clearRecent } = await import('../src/renderer/app/core/recent.ts');
  clearRecent();
  addRecent({ title: 'X', source: 'q' });
  const r = recent.items[0];
  assert.strictEqual(r.title, 'X');
  assert.strictEqual(r.artist, 'pl.row.unknownArtist', 'node 下 translate 为 passthrough');
  assert.strictEqual(r.album, '');
  assert.strictEqual(r.filePath, '');
  assert.strictEqual(r.cover, '');
  assert.strictEqual(r.duration, 0);
  assert.strictEqual(r.source, 'q');
});

test('addRecent: 不同 source 的同名曲是不同条目', async () => {
  stubApi();
  const { addRecent, recent, clearRecent } = await import('../src/renderer/app/core/recent.ts');
  clearRecent();
  addRecent({ title: 'T', artist: 'A', source: 'qq' });
  addRecent({ title: 'T', artist: 'A', source: 'netease' });
  assert.strictEqual(recent.items.filter((s) => s.title === 'T').length, 2);
});

test('addRecent: 最多 50 条、最新在前、重复播放置顶', async () => {
  stubApi();
  const { addRecent, recent, clearRecent } = await import('../src/renderer/app/core/recent.ts');
  clearRecent();
  for (let i = 0; i < 60; i++) addRecent({ title: 'S' + i, source: 'q' });
  assert.strictEqual(recent.items.length, 50, '上限 50');
  assert.strictEqual(recent.items[0].title, 'S59', '最新在前');
  assert.strictEqual(recent.items[49].title, 'S10');
  assert.ok(!recent.items.some((s) => s.title === 'S9'), '更早的已被挤出');

  addRecent({ title: 'S30', source: 'q' });
  assert.strictEqual(recent.items[0].title, 'S30', '重复播放应置顶而不是留原位');
  assert.strictEqual(recent.items.filter((s) => s.title === 'S30').length, 1);
});

test('loadRecent: 损坏 JSON / 非数组都回落为空，并置 loaded', async () => {
  stubApi();
  const { loadRecent, recent } = await import('../src/renderer/app/core/recent.ts');

  globalThis.window.musicAPI.getPref = async () => 'not-json{';
  await loadRecent();
  assert.deepStrictEqual(recent.items, []);
  assert.strictEqual(recent.loaded, true);

  globalThis.window.musicAPI.getPref = async () => ({ not: 'array' });
  await loadRecent();
  assert.deepStrictEqual(recent.items, []);
});

test('loadRecent: 读回超过 50 条时截断', async () => {
  stubApi();
  const { loadRecent, recent } = await import('../src/renderer/app/core/recent.ts');
  const arr = Array.from({ length: 60 }, (_, i) => ({
    title: 'R' + i, artist: '', source: 'q', album: '', filePath: '', cover: '', duration: 0, playedAt: i,
  }));
  globalThis.window.musicAPI.getPref = async () => JSON.stringify(arr);
  await loadRecent();
  assert.strictEqual(recent.items.length, 50);
  assert.strictEqual(recent.items[0].title, 'R0');
});

test('clearRecent / removeRecent：清空与按 title+artist+source 删除', async () => {
  stubApi();
  const { addRecent, recent, clearRecent, removeRecent } = await import('../src/renderer/app/core/recent.ts');
  clearRecent();
  addRecent({ title: 'A', artist: 'x', source: 'q' });
  addRecent({ title: 'B', artist: 'y', source: 'q' });
  removeRecent({ title: 'A', artist: 'x', source: 'q' });
  assert.deepStrictEqual(recent.items.map((s) => s.title), ['B']);
  removeRecent({ title: 'Z', artist: 'z', source: 'q' });
  assert.deepStrictEqual(recent.items.map((s) => s.title), ['B'], '不存在时不误删');
  clearRecent();
  assert.deepStrictEqual(recent.items, []);
});
