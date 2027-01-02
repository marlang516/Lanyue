/**
 * 发现页平台条只放有榜单或歌单的音源。
 * 分区与播放来源页都由 manifest 声明、经 get-platforms 下发；
 * 渲染层不再手抄平台清单。
 *
 * 酷我 / 咪咕 / 5sing / 汽水仍留在平台实现里，供搜索和播放使用。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (rel) => readFileSync(path.join(ROOT, rel), 'utf8');

const { defaultRegistry, loadPlatformPlugins } = require('../src/api/pluginRegistry.js');
loadPlatformPlugins();

const EXPECTED_SECTIONS = {
  netease: ['netease.tops', 'netease.hot', 'netease.new', 'netease.original', 'netease.playlists'],
  qq: ['qq.recommend', 'qq.official', 'qq.classic', 'qq.love', 'qq.ktv', 'qq.top', 'qq.new', 'qq.singers'],
  bilibili: ['bilibili.ranking'],
  kugou: ['kugou.tops', 'kugou.hot', 'kugou.short', 'kugou.top500', 'kugou.playlists'],
};
const EXPECTED_REFERERS = {
  netease: 'https://music.163.com/',
  qq: 'https://y.qq.com/',
  bilibili: 'https://www.bilibili.com/',
  kugou: 'https://www.kugou.com/',
  kuwo: 'https://www.kuwo.cn/',
  migu: 'https://music.migu.cn/',
  soda: 'https://music.douyin.com/',
  fivesing: 'https://5sing.kugou.com/',
};

function discoverGroups() {
  return defaultRegistry.toClientPayload()
    .filter((p) => Array.isArray(p.homeSections) && p.homeSections.length > 0)
    .map((p) => ({ plat: p.id, secs: p.homeSections.map((s) => s.sec) }));
}

test('发现页只列出有分区的四家，且分区顺序与旧布局一致', () => {
  const groups = discoverGroups();
  assert.deepEqual(groups.map((g) => g.plat), ['netease', 'qq', 'bilibili', 'kugou']);
  for (const g of groups) assert.deepEqual(g.secs, EXPECTED_SECTIONS[g.plat]);
  const src = read('src/renderer/app/stores/discover.ts');
  assert.doesNotMatch(src, /DISCOVER_SECTIONS/);
  assert.match(src, /homeSections/);
});

test('播放来源页经 get-platforms 下发，取值与旧渲染层表一致', () => {
  const map = Object.fromEntries(defaultRegistry.toClientPayload().map((p) => [p.id, p.playReferer]));
  assert.deepEqual(map, EXPECTED_REFERERS);
});

test('酷我/咪咕/5sing/汽水没有榜单或歌单实现，发现页不能给它们编分区', () => {
  const chartFns = ['getTopList', 'getRecommendPlaylists', 'getRanking', 'getCategoryPlaylists', 'getNewSongs'];
  for (const file of ['kuwo.js', 'migu.js', 'fivesing.js', 'soda.js']) {
    const src = read(`src/api/platforms/${file}`);
    for (const fn of chartFns) {
      assert.doesNotMatch(src, new RegExp(`\\b${fn}\\s*:`), `${file} 不应声明 ${fn}`);
    }
  }
  for (const id of ['kuwo', 'migu', 'fivesing', 'soda']) {
    assert.deepEqual(defaultRegistry.get(id).homeSections || [], []);
    assert.match(read(`src/api/platforms/${id}.js`), /\bsearch\s*:/);
  }
  const view = read('src/renderer/app/views/DiscoverView.vue');
  assert.doesNotMatch(view, /暂无榜单和歌单/);
  // 平台筛选项的文案由语言包提供（name / nameEn），实现在 store 里
  assert.match(read('src/renderer/app/stores/search.ts'), /search\.platforms/);
});

test('发现页 tab 只渲染有分区的平台', () => {
  const view = read('src/renderer/app/views/DiscoverView.vue');
  assert.match(view, /v-for="id in discoverPlatformIds"/);
  assert.doesNotMatch(view, /暂无榜单和歌单/);
});
