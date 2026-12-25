'use strict';

/** 全屏歌词页必须自带不透明基底，防止封面未加载时透出主界面造成文字重叠 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const src = fs.readFileSync(
  path.join(__dirname, '..', 'src', 'renderer', 'app', 'views', 'NowPlayingView.vue'),
  'utf8',
);

test('全屏歌词页 .now 有不透明背景基底，不依赖封面图加载', () => {
  const now = /\.now\s*\{([^}]*)\}/.exec(src);
  assert.ok(now, '缺少 .now 样式块');
  assert.match(now[1], /background:\s*var\(--bg\)/, '.now 必须使用不透明的主题背景色作为基底');
});
