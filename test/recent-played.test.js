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
