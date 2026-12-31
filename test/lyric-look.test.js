/**
 * 歌词外观（字号 / 字体）+ 桌面歌词版式（单行 / 双行 / 滚动）。
 *
 * 判定住在 src/shared/lyricLook.mjs（纯函数，可单测）；设置页、全屏歌词页、
 * outputSync 与桌面歌词窗都读同一份。这里钉住：
 *   1. 字号/字体/版式的归一化与钳制（脏值不进样式）；
 *   2. 三个偏好键在读写白名单里，渲染层有读写调用点；
 *   3. 设置页 / 全屏歌词 / 输出同步 / 桌面歌词窗四处的接线；
 *   4. 桌面歌词窗 A-/A+ 经主进程转发给主窗口（新 IPC 通道）；
 *   5. 中英文词条齐全。
 */
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const ROOT = path.join(__dirname, '..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8').replace(/\r\n/g, '\n');

const { ALLOWED_PREF_KEYS, READABLE_PREF_KEYS } = require('../src/main/ipc/prefs');
const { CHANNELS, EVENTS, channelsFor } = require('../src/shared/ipcContract');

const LOOK_URL = pathToFileURL(path.join(ROOT, 'src/shared/lyricLook.mjs')).href;

test('字号按 5% 档吸附并钳在 75–160，脏值回落默认', async () => {
  const look = await import(LOOK_URL);
  assert.equal(look.normalizeLyricFontSize(100), 100);
  assert.equal(look.normalizeLyricFontSize(85), 85);
  assert.equal(look.normalizeLyricFontSize(120), 120);
  assert.equal(look.normalizeLyricFontSize(78), 80, '78 吸附到最近的 5% 档');
  assert.equal(look.normalizeLyricFontSize(101), 100);
  assert.equal(look.normalizeLyricFontSize(500), 160);
  assert.equal(look.normalizeLyricFontSize(-20), 75);
  assert.equal(look.normalizeLyricFontSize(0), 75);
  assert.equal(look.normalizeLyricFontSize('abc'), 100);
  assert.equal(look.normalizeLyricFontSize(NaN), 100);
  assert.equal(look.normalizeLyricFontSize(undefined), 100);
});

test('字体族与桌面歌词版式只接受白名单，未知值回落默认', async () => {
  const look = await import(LOOK_URL);
  for (const id of look.LYRIC_FONT_FAMILIES) {
    assert.equal(look.normalizeLyricFontFamily(id), id);
    assert.ok(look.lyricFontStack(id).length > 0, `${id} 必须有可用的字体栈`);
  }
  assert.equal(look.normalizeLyricFontFamily('comic-sans'), 'default');
  assert.equal(look.normalizeLyricFontFamily(null), 'default');
  assert.equal(look.lyricFontStack('unknown'), look.lyricFontStack('default'));

  for (const id of ['single', 'double', 'scroll']) {
    assert.equal(look.normalizeDesktopLyricLayout(id), id);
  }
  assert.equal(look.normalizeDesktopLyricLayout('triple'), 'scroll');
  assert.equal(look.normalizeDesktopLyricLayout(undefined), 'scroll');
});

test('桌面歌词像素：基准 28px × 百分比，钳在控制条范围内', async () => {
  const look = await import(LOOK_URL);
  assert.equal(look.desktopLyricFontPx(100), 28);
  assert.equal(look.desktopLyricFontPx(140), 39);
  assert.equal(look.desktopLyricFontPx(75), 21);
  assert.equal(look.desktopLyricFontPx(160), 45);
  for (const v of [1, 75, 100, 160, 9999, -5]) {
    const px = look.desktopLyricFontPx(v);
    assert.ok(px >= 16 && px <= 52, `px 越界：${v} → ${px}`);
  }
});

test('桌面歌词 A-/A+ 一次一档，到边界停住', async () => {
  const look = await import(LOOK_URL);
  assert.equal(look.stepLyricFontSize(100, 'up'), 105);
  assert.equal(look.stepLyricFontSize(100, 'down'), 95);
  assert.equal(look.stepLyricFontSize(160, 'up'), 160);
  assert.equal(look.stepLyricFontSize(75, 'down'), 75);
  assert.equal(look.stepLyricFontSize(158, 'up'), 160, '先吸附再钳制');
});

test('三个歌词外观偏好键在读写白名单里', () => {
  for (const k of ['lyricFontScale', 'lyricFontFamily', 'desktopLyricLayout']) {
    assert.ok(ALLOWED_PREF_KEYS.has(k), `${k} 未进写白名单`);
    assert.ok(READABLE_PREF_KEYS.has(k), `${k} 未进读白名单`);
  }
  assert.ok(!ALLOWED_PREF_KEYS.has('lyricFontSize'),
    '旧层的 lyricFontSize 已被点名清除，新键用 lyricFontScale 不占旧名');
});

test('歌词 store 读写三键并对外暴露设置函数', () => {
  const src = read('src/renderer/app/stores/lyrics.ts');
  assert.match(src, /getPrefNumber\('lyricFontScale'/);
  assert.match(src, /getPrefString\('lyricFontFamily'/);
  assert.match(src, /getPrefString\('desktopLyricLayout'/);
  assert.match(src, /setPref\('lyricFontScale'/);
  assert.match(src, /setPref\('lyricFontFamily'/);
  assert.match(src, /setPref\('desktopLyricLayout'/);
  assert.match(src, /export async function setLyricFontSize/);
  assert.match(src, /export async function setLyricFontFamily/);
  assert.match(src, /export async function setDesktopLyricLayout/);
  assert.match(src, /export async function stepLyricFontSize/);
  const app = read('src/renderer/app/App.vue');
  assert.match(app, /loadLyricLook\(\)/, '启动时必须加载歌词外观偏好');
});

test('设置页：字号档位 / 字体 / 桌面歌词版式三组控件接线', () => {
  const view = read('src/renderer/app/views/SettingsView.vue');
  for (const id of ['single', 'double', 'scroll']) {
    assert.match(view, new RegExp(`id: '${id}'`), `缺少桌面歌词版式 ${id}`);
  }
  for (const id of ['default', 'sans', 'serif', 'kai', 'round']) {
    assert.match(view, new RegExp(`id: '${id}'`), `缺少字体族 ${id}`);
  }
  assert.match(view, /@click="setLyricFontSize\(opt\.value\)"/);
  assert.match(view, /@click="setLyricFontFamily\(opt\.id\)"/);
  assert.match(view, /@click="setDesktopLyricLayout\(opt\.id\)"/);
  assert.match(view, /lyricLook\.fontSize === opt\.value/);
  assert.match(view, /lyricLook\.fontFamily === opt\.id/);
  assert.match(view, /lyricLook\.desktopLayout === opt\.id/);
  assert.match(view, /:style="\{ fontFamily: lyricFontPreview\(opt\.id\) \}"/);
});

test('全屏歌词页：字号缩放与字体族接到舞台样式', () => {
  const pane = read('src/renderer/app/components/player/LyricsPane.vue');
  assert.match(pane, /import \{ lyrics, lyricLook, setOffset \}/);
  assert.match(pane, /lyricFontStack\(lyricLook\.fontFamily\)/);
  assert.match(pane, /'--lyric-scale': String\(lyricLook\.fontSize \/ 100\)/);
  assert.match(pane, /:style="\[lyricStageStyle, lyricLookStyle\]"/);
  assert.match(pane, /--lyric-scale: 1;/);
  assert.match(pane, /font-size: calc\(clamp\(var\(--fs-hero\), 6\.4vw, 4\.75rem\) \* var\(--lyric-scale, 1\)\)/);
  assert.match(pane, /lyricLook\.fontSize, \(\) => lyricLook\.fontFamily/);
});

test('输出同步：桌面歌词载荷带字号 / 字体栈 / 版式，并接收 A-/A+ 事件', () => {
  const src = read('src/renderer/app/core/outputSync.ts');
  assert.match(src, /fontSize: desktopLyricFontPx\(lyricLook\.fontSize\)/);
  assert.match(src, /fontFamily: lyricLook\.fontFamily/);
  assert.match(src, /fontStack: lyricFontStack\(lyricLook\.fontFamily\)/);
  assert.match(src, /lyricLayout: lyricLook\.desktopLayout/);
  assert.match(src, /on\('onDesktopLyricFontStep'/);
  assert.match(src, /stepLyricFontSize\(/);
  assert.match(src, /\[lyricLook\.fontSize, lyricLook\.fontFamily, lyricLook\.desktopLayout\]/,
    '偏好变化要即时推给桌面歌词窗');
});

test('桌面歌词窗：滚动容器 + 三种版式 CSS + 字体栈应用', () => {
  const html = read('src/renderer/desktop-lyric.html');
  const js = read('src/renderer/desktop-lyric.js');
  assert.match(html, /id="lyricScroll"/);
  assert.match(html, /id="lyricTrack"/);
  for (const layout of ['single', 'double', 'scroll']) {
    assert.ok(html.includes(`data-lyric-layout="${layout}"`), `缺少版式样式 ${layout}`);
  }
  assert.match(html, /\.scroll-line\.cur/);
  assert.match(html, /--dl-row-h/);
  assert.match(js, /LYRIC_LAYOUTS = \['single', 'double', 'scroll'\]/);
  assert.match(js, /function applyLayout\(/);
  assert.match(js, /function applyFontFamily\(/);
  assert.match(js, /function syncScrollTrack\(/);
  assert.match(js, /function ensureScrollRows\(/);
  assert.match(js, /data\.lyricLayout/);
  assert.match(js, /data\.fontStack/);
  assert.match(js, /miniAPI\.send\('desktop-lyric-font-step', 'up'\)/);
  assert.match(js, /miniAPI\.send\('desktop-lyric-font-step', 'down'\)/);
  assert.doesNotMatch(js, /fontSize = Math\.min\(52, fontSize \+ 2\)/,
    'A-/A+ 不再只改本地字号，必须回传主窗口统一落偏好');
});

test('桌面歌词 A-/A+ 的 IPC：契约声明 + 主进程转发给主窗口', () => {
  const ch = CHANNELS['desktop-lyric-font-step'];
  assert.ok(ch, '缺少 desktop-lyric-font-step 通道');
  assert.ok(new Set(channelsFor('secondary', 'send')).has('desktop-lyric-font-step'));
  assert.ok(new Set(channelsFor('main', 'send')).has('desktop-lyric-font-step'));
  assert.ok(new Set(channelsFor('main', 'receive')).has('desktop-lyric-font-step'));
  assert.equal(EVENTS.onDesktopLyricFontStep, 'desktop-lyric-font-step');

  const win = read('src/main/ipc/window.js');
  assert.match(win, /on\('desktop-lyric-font-step', \(_, dir\) => \{/);
  assert.match(win, /main\.webContents\.send\('desktop-lyric-font-step', dir === 'down' \? 'down' : 'up'\)/);
});

test('中英文词条齐全且两侧一致', () => {
  const zh = JSON.parse(read('src/renderer/app/core/lang/zh.json'));
  const en = JSON.parse(read('src/renderer/app/core/lang/en.json'));
  const keys = [
    'settings.playback.desktopLayoutDouble',
    'settings.playback.desktopLayoutScroll',
    'settings.playback.desktopLayoutSingle',
    'settings.playback.desktopLyricLayout',
    'settings.playback.desktopLyricLayoutHint',
    'settings.playback.lyricFontDefault',
    'settings.playback.lyricFontFamily',
    'settings.playback.lyricFontKai',
    'settings.playback.lyricFontRound',
    'settings.playback.lyricFontSans',
    'settings.playback.lyricFontSerif',
    'settings.playback.lyricFontSize',
    'settings.playback.lyricSizeHuge',
    'settings.playback.lyricSizeLarge',
    'settings.playback.lyricSizeNormal',
    'settings.playback.lyricSizeSmall',
    'settings.playback.lyricStyle',
    'settings.playback.lyricStyleHint',
  ];
  for (const k of keys) {
    assert.ok(typeof zh[k] === 'string' && zh[k], `zh 缺词条 ${k}`);
    assert.ok(typeof en[k] === 'string' && en[k], `en 缺词条 ${k}`);
    assert.doesNotMatch(en[k], /[\u4e00-\u9fff]/, `en 词条含中文：${k}`);
  }
});
