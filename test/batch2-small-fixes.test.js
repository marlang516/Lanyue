/**
 * 第 2 批小修的守卫：本地曲库无损筛选的码率单位、加入歌单不落错歌单、
 * 下载进度迟到不改回终态、搜索历史下拉、专辑详情标题。
 */
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

test('本地曲库筛选按 kbps 比较码率（主进程给的是 bps）', () => {
  const src = read('src/renderer/app/stores/library.ts');
  assert.match(src, /const kbps = \(Number\(s\.bitrate\) \|\| 0\) \/ 1000;/);
  assert.doesNotMatch(src, /Number\(s\.bitrate\) >= 900/);
  assert.doesNotMatch(src, /Number\(s\.bitrate\) >= 320/);
  // 列表显示仍按 bps 除 1000，单位口径一致
  assert.match(read('src/renderer/app/components/data/LocalSongTable.vue'), /s\.bitrate \/ 1000/);
});

test('加入歌单：名字对不上不再落到第一个歌单', () => {
  const src = read('src/renderer/app/stores/playlist.ts');
  assert.doesNotMatch(src, /\|\| targets\[0\];/);
  assert.match(src, /pl\.chooseMissing/);
  for (const lang of ['zh', 'en']) {
    const json = JSON.parse(read(`src/renderer/app/core/lang/${lang}.json`));
    assert.ok(json['pl.chooseMissing'], `${lang} 缺 pl.chooseMissing`);
  }
});

test('下载进度迟到：完成 / 失败的任务不被改回下载中', () => {
  const src = read('src/renderer/app/stores/download.ts');
  assert.match(src, /item\.status === 'done' \|\| item\.status === 'error'\)\) return;/);
  assert.match(src, /item\.status === 'pending'\) item\.status = 'downloading'/);
});

test('搜索历史下拉跟着输入框走，专辑详情带专辑名', () => {
  const view = read('src/renderer/app/views/SearchView.vue');
  assert.match(view, /showHistory && search\.history\.length && !kwInput\.trim\(\)/);
  assert.match(view, /openAlbum\(a\.mid, a\.source \|\| search\.source \|\| 'qq', String\(a\.title \|\| ''\)\)/);
  assert.match(read('src/renderer/app/stores/search.ts'), /name: name \|\| '', source, loading: true/);
});
