'use strict';

/**
 * UI P0 与响应式骨架防回归守卫。
 * 只钉关键不变量（进度条底轨定位、层级、Cookie 脱敏、断点存在），不写死易碎 DOM 结构。
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const APP = path.join(__dirname, '..', 'src', 'renderer', 'app');
const read = (...p) => fs.readFileSync(path.join(APP, ...p), 'utf8');

test('两处进度条轨道均定位撑满底轨，避免底轨 ::before 跑偏消失', () => {
  for (const file of [
    ['components', 'player', 'PlayerBar.vue'],
    ['views', 'NowPlayingView.vue'],
  ]) {
    const src = read(...file);
    assert.match(src, /\.track\s*\{[^}]*position:\s*relative/, `${file.join('/')} 的 .track 必须定位`);
    assert.match(src, /\.track::before\s*\{[^}]*left:\s*0;\s*right:\s*0/, `${file.join('/')} 底轨必须左右撑满`);
  }
});

test('全屏播放页播放模式图标随 player.mode 变化，不写死 repeat', () => {
  const src = read('views', 'NowPlayingView.vue');
  assert.match(src, /MODE_ICON:\s*Readonly<Record<PlayMode, string>>/);
  assert.match(src, /:name="modeIcon"/);
  assert.doesNotMatch(src, /<Icon name="repeat"/);
});

test('播放队列抽屉层级高于全屏歌词层，保证全屏态队列可达', () => {
  const drawer = read('components', 'player', 'PlayQueueDrawer.vue');
  assert.match(drawer, /z-index:\s*calc\(var\(--z-modal\)\s*\+\s*1\)/);
  const tokens = read('styles', 'tokens.css');
  assert.match(tokens, /--z-modal:\s*120/);
});

test('账号页只显示脱敏 Cookie 片段，兑现界面安全承诺', () => {
  const src = read('views', 'SettingsView.vue');
  assert.match(src, /function maskCookie\(/);
  assert.match(src, /\{\{\s*maskCookie\(settings\.cookies\[p\.id\]\)\s*\}\}/);
  assert.doesNotMatch(src, /\{\{\s*settings\.cookies\[p\.id\]\s*\}\}/);
});

test('响应式骨架覆盖全局令牌与主要视图的最小窗 900×600 断点', () => {
  const files = [
    'styles/tokens.css',
    'views/DiscoverView.vue',
    'views/SearchView.vue',
    'views/DownloadView.vue',
    'views/LibraryView.vue',
    'views/PlaylistView.vue',
    'views/SettingsView.vue',
  ];
  for (const f of files) {
    assert.match(read(f), /@media\s*\(max-width:\s*(?:1100|920)px\)/, `${f} 必须含窄窗断点`);
  }
  assert.match(read('views', 'PlaylistView.vue'), /\.head\s*\{\s*flex-wrap:\s*wrap/);
  assert.match(read('views', 'PlaylistView.vue'), /\.htx\s*\{\s*flex:\s*1\s+1\s+100%/);
});
