'use strict';

/** P1/P2 UI 打磨防回归守卫：钉关键不变量，不写死易碎 DOM */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const APP = path.join(__dirname, '..', 'src', 'renderer', 'app');
const read = (...p) => fs.readFileSync(path.join(APP, ...p), 'utf8');

test('次要文字满足 WCAG AA 对比度，极小字号 ≥11px', () => {
  const tokens = read('styles', 'tokens.css');
  assert.match(tokens, /:root\s*\{[\s\S]*?--ink-3:\s*#677085/);
  assert.match(tokens, /\[data-theme="dark"\]\s*\{[\s\S]*?--ink-3:\s*#8492b0/);
  assert.match(tokens, /--fs-2xs:\s*11px/);
});

test('布尔设置统一为分段开关，「关」态不再误用主渐变', () => {
  const src = read('views', 'SettingsView.vue');
  assert.match(src, /ly-seg toggle/);
  assert.match(src, /changeHeartbeat\(false\)/);
  assert.match(src, /changeHeartbeat\(true\)/);
  assert.doesNotMatch(src, /:class="\{ 'ly-btn-primary': !/);
});

test('歌单空态有专用提示和跳转搜索入口，SongTable 支持自定义 emptyHint', () => {
  const table = read('components', 'data', 'SongTable.vue');
  assert.match(table, /emptyHint\?: string/);
  assert.match(table, /\{\{ emptyHint \|\| t\('common\.emptySongsHint'\) \}\}/);
  const playlist = read('views', 'PlaylistView.vue');
  assert.match(playlist, /:empty-hint="t\('pl\.emptySongsHint'\)"/);
  assert.match(playlist, /setView\('search'\)/);
});

test('无死样式、无双绑事件、无重复卡片表面声明', () => {
  assert.doesNotMatch(read('views', 'DiscoverView.vue'), /:deep\(\.ly-row\)/);
  assert.doesNotMatch(read('views', 'DiscoverView.vue'), /:deep\(\.ly-card:hover\)/);
  assert.doesNotMatch(read('views', 'SearchView.vue'), /@dblclick="onAlbumRow/);
  assert.doesNotMatch(read('views', 'LibraryView.vue'), /backdrop-filter: blur\(var\(--glass-blur\)\)/);
  assert.doesNotMatch(read('views', 'RecentView.vue'), /backdrop-filter: blur\(var\(--glass-blur\)\)/);
  assert.match(read('views', 'RecentView.vue'), /ly-accent-text/);
});

test('播放条：封面形态稳定、窄屏静音可用、低频工具收进更多菜单', () => {
  const bar = read('components', 'player', 'PlayerBar.vue');
  assert.match(bar, /toggleMute/);
  assert.match(bar, /player\.unmute/);
  assert.match(bar, /more-menu/);
  assert.match(bar, /player\.desktopStage/);
  assert.doesNotMatch(bar, /\.thumb\.live img \{ animation: spin/);
  assert.doesNotMatch(bar, /border-radius: 50%; \}/);
  assert.match(read('components', 'shell', 'CommandPalette.vue'), /t\('shell\.commandMove'\)/);
});

test('下载排序图标统一箭头语言，封面容器有加载中渐变占位', () => {
  const dl = read('views', 'DownloadView.vue');
  assert.match(dl, /name="chevron-double-up"/);
  assert.match(dl, /name="chevron-up"/);
  assert.doesNotMatch(dl, /class="flip"/);
  const icons = read('components', 'common', 'Icon.vue');
  assert.match(icons, /'chevron-up':/);
  assert.match(icons, /'chevron-double-up':/);
  for (const f of [
    ['components', 'data', 'SongTable.vue'],
    ['views', 'DownloadView.vue'],
    ['views', 'SearchView.vue'],
  ]) {
    assert.match(read(...f), /linear-gradient\(135deg, var\(--glass-2\), var\(--accent-soft\)\)/);
  }
});
