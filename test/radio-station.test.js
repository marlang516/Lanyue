/**
 * 场景电台 + 搜索预设（按曲风/场景）
 *
 * 三层守卫：
 *   1. 纯函数：预设表本身、去重挑歌、取歌游标轮换、队列归属判定；
 *   2. store：开台 / 续播 / 换台丢弃迟到响应 / 结束电台（假 IPC，不触网）；
 *   3. 接线：导航与 App.vue 视图映射、player 队尾续播钩子、搜索页预设、i18n。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { register } from 'node:module';
import { fileURLToPath } from 'node:url';

register(new URL('./esm-ts-resolve.mjs', import.meta.url).href, {
  parentURL: import.meta.url,
});

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (rel) => readFileSync(path.join(ROOT, rel), 'utf8').replace(/\r\n/g, '\n');

const {
  GENRE_PRESETS,
  SCENE_PRESETS,
  RADIO_PRESETS,
  findPreset,
  presetQuery,
  advanceRadioCursor,
  currentRadioQuery,
  pickRadioSongs,
  queueHasRadioSongs,
} = await import('../src/renderer/app/core/radioPresets.ts');

const zh = JSON.parse(read('src/renderer/app/core/lang/zh.json'));
const en = JSON.parse(read('src/renderer/app/core/lang/en.json'));

function song(id, source = 'netease', title = `歌${id}`) {
  return { id, source, title, artist: '歌手', album: '专辑', duration: 180000 };
}

/* ── 1. 预设表与纯函数 ─────────────────────────────────────── */

test('预设表：曲风/场景齐备、id 唯一、每个都有检索词与图标', () => {
  assert.ok(GENRE_PRESETS.length >= 8);
  assert.ok(SCENE_PRESETS.length >= 6);
  assert.equal(RADIO_PRESETS.length, GENRE_PRESETS.length + SCENE_PRESETS.length);
  // LANY-8 点名的场景/曲风要落进预设表
  for (const id of ['guofeng', 'cantonese', 'sleep', 'commute', 'workout', 'nostalgia', 'cafe', 'focus']) {
    assert.ok(RADIO_PRESETS.some((p) => p.id === id), '缺少预设 ' + id);
  }
  const ids = RADIO_PRESETS.map((p) => p.id);
  assert.equal(new Set(ids).size, ids.length, '预设 id 不能重复');
  for (const p of RADIO_PRESETS) {
    assert.ok(['genre', 'scene'].includes(p.kind), p.id + ' kind 非法');
    assert.ok(Array.isArray(p.keywords) && p.keywords.length >= 2, p.id + ' 至少要 2 个检索词');
    assert.ok(p.keywords.every((k) => typeof k === 'string' && k.trim()), p.id + ' 检索词不能为空');
    assert.equal(p.labelKey, 'radio.preset.' + p.id);
    assert.equal(typeof zh[p.labelKey], 'string', 'zh 缺词条 ' + p.labelKey);
    assert.equal(typeof en[p.labelKey], 'string', 'en 缺词条 ' + p.labelKey);
    assert.ok(zh[p.labelKey].trim() && en[p.labelKey].trim());
  }
  for (const p of GENRE_PRESETS) assert.equal(p.kind, 'genre');
  for (const p of SCENE_PRESETS) assert.equal(p.kind, 'scene');
  // 图标名必须真实存在于 Icon.vue 路径表，否则按钮会渲染成空 svg
  const iconVue = read('src/renderer/app/components/common/Icon.vue');
  for (const p of RADIO_PRESETS) {
    assert.match(iconVue, new RegExp("\\b'?" + p.icon + "'?:\\s*[\\[']"), p.id + ' 的图标未收录：' + p.icon);
  }
});

test('findPreset / presetQuery：未知 id 返回 null，预设词取第一个检索词', () => {
  assert.equal(findPreset('sleep').id, 'sleep');
  assert.equal(findPreset('nope'), null);
  assert.equal(findPreset(''), null);
  assert.equal(findPreset(null), null);
  assert.equal(presetQuery(findPreset('sleep')), '助眠');
  assert.equal(presetQuery(null), '');
});

test('取歌游标：先轮换全部关键词，再翻页', () => {
  let cur = { kw: 0, page: 1 };
  const preset = findPreset('pop');
  assert.equal(currentRadioQuery(preset, cur).keyword, preset.keywords[0]);
  cur = advanceRadioCursor(cur, preset.keywords.length);
  assert.deepEqual(cur, { kw: 1, page: 1 });
  cur = advanceRadioCursor(cur, preset.keywords.length);
  assert.deepEqual(cur, { kw: 2, page: 1 });
  cur = advanceRadioCursor(cur, preset.keywords.length);
  assert.deepEqual(cur, { kw: 0, page: 2 });
  assert.equal(currentRadioQuery(preset, cur).page, 2);
  assert.deepEqual(currentRadioQuery(null, cur), { keyword: '', page: 1 });
});

test('挑歌：按 source:id 去重、丢弃缺字段条目、尊重上限、保持顺序', () => {
  const seen = new Set(['1:netease']);
  const incoming = [
    song('1'),                     // 已见过
    { title: '没有 id' },          // 缺 id/source
    song('2'),
    song('2'),                     // 批内重复
    song('3', 'qq'),
    song('4'),
  ];
  const { songs, keys } = pickRadioSongs(seen, incoming, 2);
  assert.deepEqual(songs.map((s) => s.id), ['2', '3']);
  assert.deepEqual(keys, ['2:netease', '3:qq']);
  assert.equal(songs[0].artist, '歌手');
  assert.deepEqual(pickRadioSongs(seen, 'not-array', 5), { songs: [], keys: [] });
  assert.deepEqual(pickRadioSongs(seen, incoming, 0).songs, []);
});

test('队列归属：队列里还有电台的歌才算仍拥有队列', () => {
  const keys = ['1:netease', '2:netease'];
  assert.equal(queueHasRadioSongs(keys, [song('9'), song('2')]), true);
  assert.equal(queueHasRadioSongs(keys, [song('9')]), false);
  assert.equal(queueHasRadioSongs([], [song('1')]), false);
  assert.equal(queueHasRadioSongs(keys, null), false);
});

/* ── 2. store 行为（假 IPC） ───────────────────────────────── */

globalThis.window = globalThis;
const calls = [];
let replyFor = () => ({ songs: [] });
globalThis.window.musicAPI = {
  async searchMusic(keyword, source, page) {
    calls.push({ keyword, source, page });
    return replyFor(keyword, source, page);
  },
};

const { radio, startRadio, stopRadio, refillRadio, radioOwnsQueue, radioPreset } =
  await import('../src/renderer/app/stores/radio.ts');

const realRandom = Math.random;
function resetAll() {
  stopRadio();
  calls.length = 0;
  replyFor = () => ({ songs: [] });
  Math.random = () => 0; // 随机起点固定为第一个检索词
}

test('开台：用预设首个检索词向全部平台搜一轮，去重后成为电台曲目', async () => {
  resetAll();
  try {
    replyFor = () => ({
      songs: [song('a'), song('b'), song('a'), { title: '缺字段' }],
    });
    const ok = await startRadio('sleep');
    assert.equal(ok, true);
    assert.equal(radio.activeId, 'sleep');
    assert.equal(radio.activeKind, 'scene');
    assert.equal(radio.loading, false);
    assert.equal(radio.error, '');
    assert.deepEqual(radio.songs.map((s) => s.id), ['a', 'b']);
    assert.equal(calls.length, 1);
    assert.deepEqual(calls[0], { keyword: '助眠', source: 'all', page: 1 });
    assert.equal(radioPreset().id, 'sleep');
    assert.equal(radioOwnsQueue(radio.songs), true);
    assert.equal(radioOwnsQueue([song('z')]), false);
  } finally {
    resetAll();
  }
});

test('没搜到歌：开台返回 false 并给出可读错误', async () => {
  resetAll();
  try {
    replyFor = () => ({ songs: [] });
    const ok = await startRadio('sleep');
    assert.equal(ok, false);
    assert.equal(radio.activeId, 'sleep');
    assert.equal(radio.loading, false);
    assert.ok(radio.error); // translate 在单测里回传 key，也是非空可读提示
    assert.deepEqual(radio.songs, []);
  } finally {
    resetAll();
  }
});

test('续播：轮换到下一组关键词，只追加没见过的歌', async () => {
  resetAll();
  try {
    replyFor = (kw) => (kw === '助眠'
      ? { songs: [song('a'), song('b')] }
      : { songs: [song('b'), song('c'), song('d')] });
    assert.equal(await startRadio('sleep'), true);
    const fresh = await refillRadio();
    assert.deepEqual(fresh.map((s) => s.id), ['c', 'd']);
    assert.deepEqual(radio.songs.map((s) => s.id), ['a', 'b', 'c', 'd']);
    assert.equal(calls.at(-1).keyword, '轻音乐');
    assert.equal(calls.length, 2);
  } finally {
    resetAll();
  }
});

test('换台：迟到的旧台搜索结果必须丢弃，不能覆盖新台', async () => {
  resetAll();
  try {
    let releasePop;
    const popGate = new Promise((resolve) => { releasePop = resolve; });
    replyFor = (kw) => {
      if (kw === '华语流行') return popGate.then(() => ({ songs: [song('old')] }));
      return Promise.resolve({ songs: [song('new')] });
    };
    const p1 = startRadio('pop');
    const p2 = startRadio('rock');
    assert.equal(await p2, true);
    releasePop();
    assert.equal(await p1, false);
    assert.equal(radio.activeId, 'rock');
    assert.deepEqual(radio.songs.map((s) => s.id), ['new']);
    assert.equal(radio.loading, false);
  } finally {
    resetAll();
  }
});

test('结束电台：状态清空，旧队列不再被认作电台队列', async () => {
  resetAll();
  try {
    replyFor = () => ({ songs: [song('a')] });
    await startRadio('rain');
    const stationSongs = radio.songs.slice();
    stopRadio();
    assert.equal(radio.activeId, '');
    assert.equal(radio.activeKind, '');
    assert.deepEqual(radio.songs, []);
    assert.equal(radioPreset(), null);
    assert.equal(radioOwnsQueue(stationSongs), false);
    assert.deepEqual(await refillRadio(), []);
  } finally {
    Math.random = realRandom;
  }
});

/* ── 3. 静态接线 ──────────────────────────────────────────── */

test('接线：导航项、App.vue 视图映射与 RadioView 文件都在', () => {
  const ui = read('src/renderer/app/stores/ui.ts');
  const app = read('src/renderer/app/App.vue');
  const view = read('src/renderer/app/views/RadioView.vue');
  assert.match(ui, /\{\s*id:\s*'radio',\s*label:\s*'nav\.radio'/);
  assert.match(ui, /command\('go-radio'/);
  assert.match(app, /import RadioView from '\.\/views\/RadioView\.vue'/);
  assert.match(app, /ui\.view === 'radio'/);
  assert.match(view, /startRadio\(/);
  assert.match(view, /playFromList\(radio\.songs/);
  assert.match(view, /refillRadio\(/);
  assert.match(view, /stopRadio\(/);
});

test('接线：player 在队尾（自动播完或手动下一首）经电台续歌', () => {
  const player = read('src/renderer/app/stores/player.ts');
  assert.match(player, /from '\.\/radio'/, 'player 必须引入电台 store');
  assert.match(player, /radioOwnsQueue\(player\.queue\)/, '续播前必须确认队列仍属于电台');
  assert.match(player, /const fresh = await refillRadio\(\)/, '队尾必须从电台续歌');
});

test('接线：搜索页接入曲风/场景预设并提供电台入口', () => {
  const search = read('src/renderer/app/views/SearchView.vue');
  assert.match(search, /GENRE_PRESETS/);
  assert.match(search, /SCENE_PRESETS/);
  assert.match(search, /presetQuery/);
  assert.match(search, /openRadio/);
  assert.match(search, /setView\('radio'\)/);
});

test('i18n：电台与预设词条中英齐备且占位符一致', () => {
  const keys = [
    'nav.radio', 'cmd.keys.goRadio',
    'search.preset.genre', 'search.preset.scene', 'search.preset.openRadio',
    'radio.title', 'radio.subtitle', 'radio.genre', 'radio.scene', 'radio.badge',
    'radio.songCount', 'radio.shuffle', 'radio.more', 'radio.adding', 'radio.stop',
    'radio.empty', 'radio.tuned', 'radio.added', 'radio.refillEmpty', 'radio.stopped',
  ];
  const ph = (s) => [...String(s).matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort().join(',');
  for (const k of keys) {
    assert.equal(typeof zh[k], 'string', 'zh 缺词条 ' + k);
    assert.equal(typeof en[k], 'string', 'en 缺词条 ' + k);
    assert.ok(zh[k].trim() && en[k].trim());
    assert.equal(ph(zh[k]), ph(en[k]), '占位符不一致 ' + k);
  }
});
