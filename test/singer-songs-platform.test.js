/**
 * 歌手歌曲要按歌手所属平台取：酷狗歌手的 id 是纯数字，
 * 不带平台时按 mid 形状猜会先打到网易云的同号歌手，列表就成了别人的歌。
 */
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');
const { getSingerSongs } = require('../src/main/ipc/search/domain/singer');
const { normalizeArgs } = require('../src/shared/ipcContract');

test('给了平台就把平台传下去；没给仍走原来的猜测', async () => {
  const calls = [];
  const api = { getSingerSongs: async (...args) => { calls.push(args); return [{ id: '1' }]; } };
  await getSingerSongs({ api, singerMid: '3520', limit: 50, platform: 'kugou' });
  await getSingerSongs({ api, singerMid: '3520', limit: 50 });
  assert.deepEqual(calls[0], ['3520', 50, 'kugou']);
  assert.deepEqual(calls[1], ['3520', 50]);
});

test('IPC 契约收第三个参数 platform', () => {
  const r = normalizeArgs('get-singer-songs', ['3520', 50, 'kugou']);
  assert.equal(r.ok, true);
  assert.equal(r.args[2], 'kugou');
});

test('搜索页歌手详情和发现页热门歌手都带上平台', () => {
  assert.match(read('src/renderer/app/stores/search.ts'), /call<unknown>\('getSingerSongs', d\.id, 50, d\.source \|\| ''\)/);
  assert.match(read('src/renderer/app/stores/discover.ts'), /call\('getSingerSongs', ref\.id, limit, ref\.source \|\| ''\)/);
});
