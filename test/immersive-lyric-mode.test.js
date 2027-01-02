/**
 * 沉浸歌词第二种模式：「星尘舞台」。
 *
 * 钉住六件事：
 *   1. 模式判据（lyrics | starlight，脏值回落纯歌词）住在 shared/lyricLook.mjs；
 *   2. 偏好键 immersiveLyricMode 在读写白名单里，store 读写并持久化；
 *   3. 设置页与全屏页都提供切换入口，全屏页两种模式二选一且原有纯歌词未回归；
 *   4. 星尘舞台的画面计划：暂停 / 减弱动效静止一帧、投射时便宜档；
 *   5. 纯函数画面：星场确定性、暂停不推进、深色 lighter / 浅色柔化、封面取色；
 *   6. 桌面歌词链路不读新模式，三语词条齐全。
 */
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8').replace(/\r\n/g, '\n');

const { ALLOWED_PREF_KEYS, READABLE_PREF_KEYS } = require('../src/main/ipc/prefs');

const lookMod = () => import('../src/shared/lyricLook.mjs');
const stageMod = () => import('../src/renderer/app/core/starlightStage.js');

test('模式判据：只认 lyrics / starlight，默认纯歌词', async () => {
  const look = await lookMod();
  assert.deepEqual([...look.IMMERSIVE_LYRIC_MODES], ['lyrics', 'starlight']);
  assert.equal(look.IMMERSIVE_LYRIC_MODE_DEFAULT, 'lyrics');
  assert.equal(look.normalizeImmersiveLyricMode('lyrics'), 'lyrics');
  assert.equal(look.normalizeImmersiveLyricMode('starlight'), 'starlight');
  assert.equal(look.normalizeImmersiveLyricMode('vinyl'), 'lyrics');
  assert.equal(look.normalizeImmersiveLyricMode(''), 'lyrics');
  assert.equal(look.normalizeImmersiveLyricMode(null), 'lyrics');
  assert.equal(look.normalizeImmersiveLyricMode(undefined), 'lyrics');
});

test('偏好键 immersiveLyricMode 在读写白名单里', () => {
  assert.ok(ALLOWED_PREF_KEYS.has('immersiveLyricMode'), '未进写白名单');
  assert.ok(READABLE_PREF_KEYS.has('immersiveLyricMode'), '未进读白名单');
});

test('歌词 store：读取并持久化沉浸模式，启动时加载', () => {
  const src = read('src/renderer/app/stores/lyrics.ts');
  assert.match(src, /getPrefString\('immersiveLyricMode', IMMERSIVE_LYRIC_MODE_DEFAULT\)/);
  assert.match(src, /setPref\('immersiveLyricMode', lyricLook\.immersiveMode\)/);
  assert.match(src, /export async function setImmersiveLyricMode/);
  assert.match(src, /immersiveMode:\s*IMMERSIVE_LYRIC_MODE_DEFAULT/);
  assert.match(src, /lyricLook\.immersiveMode = normalizeImmersiveLyricMode\(mode\)/);
  assert.match(read('src/renderer/app/App.vue'), /loadLyricLook\(\)/);
});

test('设置页：沉浸歌词模式分段开关接线', () => {
  const view = read('src/renderer/app/views/SettingsView.vue');
  assert.match(view, /id: 'lyrics'/);
  assert.match(view, /id: 'starlight'/);
  assert.match(view, /@click="setImmersiveLyricMode\(opt\.id\)"/);
  assert.match(view, /lyricLook\.immersiveMode === opt\.id/);
  assert.match(view, /t\('settings\.playback\.immersiveMode'\)/);
});

test('全屏页：顶部按钮切换模式，两种模式二选一，纯歌词原有结构仍在', () => {
  const now = read('src/renderer/app/views/NowPlayingView.vue');
  assert.match(now, /lyricLook\.immersiveMode === 'starlight'/);
  assert.match(now, /setImmersiveLyricMode\(isStarlight\.value \? 'lyrics' : 'starlight'\)/);
  assert.match(now, /data-immersive-toggle/);
  assert.match(now, /:aria-pressed="isStarlight"/);
  assert.match(now, /StarlightStage/);
  assert.match(now, /v-if="isStarlight" class="starlight-wrap"/);
  assert.match(now, /<section v-else class="ly">\s*<LyricsPane \/>\s*<\/section>/);
  // 纯歌词模式仍是满屏 LyricsPane，未被新模式的布局包住。
  assert.match(now, /<section class="ly">\s*<LyricsPane \/>\s*<\/section>/);
  // 不透明基底与原有层级约定未动
  assert.match(now, /\.now\s*\{[^}]*background:\s*var\(--bg\)/);
  assert.match(now, /CoverDustLayer/);
  assert.match(now, /SpectrumAtmosphereLayer/);
});

test('全屏页：唱片元素随播放旋转，暂停与减弱动效时静止，光晕取封面色', () => {
  const now = read('src/renderer/app/views/NowPlayingView.vue');
  assert.match(now, /class="disc" :class="\{ spinning: player\.playing \}"/);
  assert.match(now, /animation-play-state: paused;/);
  assert.match(now, /\.disc\.spinning \{ animation-play-state: running; \}/);
  assert.match(now, /@media \(prefers-reduced-motion: reduce\) \{\s*\.disc \{ animation: none; \}/);
  assert.match(now, /--star-a/);
  assert.match(now, /--star-b/);
  assert.match(now, /track-title/);
  assert.match(now, /@media \(max-width: 980px\), \(max-height: 640px\)/);
  assert.match(now, /\[data-theme="dark"\] \.stage-starlight \.ly/);
});

test('全屏页：歌词沿用字号 / 字体 / 逐字高亮，并叠舞台光晕', () => {
  const pane = read('src/renderer/app/components/player/LyricsPane.vue');
  assert.match(pane, /lyricStageStyle, lyricLookStyle/);
  assert.match(pane, /--lyric-scale/);
  const now = read('src/renderer/app/views/NowPlayingView.vue');
  assert.match(now, /\.stage-starlight \.ly :deep\(\.line\)/);
  assert.match(now, /\.stage-starlight \.ly :deep\(\.word\.active \.pass\)/);
});

test('星尘舞台组件：Canvas 2D、画布层不拦指针、生命周期接全', () => {
  const vue = read('src/renderer/app/components/player/StarlightStage.vue');
  assert.match(vue, /<canvas ref="canvas" class="starlight-canvas" aria-hidden="true" \/>/);
  assert.match(vue, /\.starlight-canvas\s*\{[^}]*pointer-events:\s*none/);
  assert.match(vue, /prefers-reduced-motion: reduce/);
  assert.match(vue, /copySoundingFrequency\(\)/);
  assert.match(vue, /ResizeObserver/);
  assert.match(vue, /document\.addEventListener\('visibilitychange', onVisibility\)/);
  assert.match(vue, /document\.removeEventListener\('visibilitychange', onVisibility\)/);
  assert.match(vue, /emit\('palette',/);
  assert.match(vue, /paletteFromPixels\(/);
  // dpr 封顶 1.5：改缓冲区那段搬进共用的 backingContext，数值与传参仍钉在这里
  assert.match(vue, /STARLIGHT_MAX_DPR = 1\.5/);
  assert.match(vue, /backingContext\(el, cssW, cssH, STARLIGHT_MAX_DPR\)/);
  // 暂停 / 减弱动效时不占逐帧循环
  assert.match(vue, /if \(!plan\.animate\) \{[\s\S]*?draw\(now\);\s*return;/);
});

test('星尘舞台计划：关掉不可见、暂停静止、减弱动效静止、投射便宜档', async () => {
  const { starlightPlan, STARLIGHT_FULL_STARS, STARLIGHT_CHEAP_STARS } = await stageMod();
  const off = starlightPlan({ enabled: false, playing: true });
  assert.equal(off.visible, false);
  assert.equal(off.tier, 'off');
  assert.equal(off.count, 0);

  const playing = starlightPlan({ enabled: true, playing: true });
  assert.equal(playing.visible, true);
  assert.equal(playing.tier, 'full');
  assert.equal(playing.animate, true);
  assert.equal(playing.count, STARLIGHT_FULL_STARS);
  assert.equal(playing.frameMs, 16);

  const paused = starlightPlan({ enabled: true, playing: false });
  assert.equal(paused.visible, true, '暂停时画面还在，只是不动');
  assert.equal(paused.animate, false);

  const reduced = starlightPlan({ enabled: true, playing: true, reducedMotion: true });
  assert.equal(reduced.visible, true);
  assert.equal(reduced.animate, false, '减弱动效下不跑逐帧循环');

  const cheap = starlightPlan({ enabled: true, playing: true, projecting: true });
  assert.equal(cheap.tier, 'cheap');
  assert.equal(cheap.count, STARLIGHT_CHEAP_STARS);
  assert.ok(cheap.count < playing.count);
  assert.ok(cheap.frameMs >= 200);
});

test('星场确定性：同 seed 同星场，暂停一步都不动', async () => {
  const { createStarfield, stepStarfield } = await stageMod();
  const a = createStarfield(12, 7);
  const b = createStarfield(12, 7);
  assert.equal(a.stars.length, 12);
  assert.deepEqual(a.stars, b.stars);

  const before = a.stars.map((s) => ({ x: s.x, y: s.y }));
  stepStarfield(a, 1000, 16, 0.8, false);
  assert.deepEqual(a.stars.map((s) => ({ x: s.x, y: s.y })), before, '暂停时星不动');

  stepStarfield(a, 1000, 16, 0.8, true);
  const moved = a.stars.some((s, i) => s.y !== before[i].y || s.x !== before[i].x);
  assert.ok(moved, '播放时星要动');
  for (const s of a.stars) {
    assert.ok(s.x >= -0.05 && s.x <= 1.05, `x 越界：${s.x}`);
    assert.ok(s.y >= -0.03 && s.y <= 1.05, `y 越界：${s.y}`);
  }
});

test('能量：频段平均归一到 0..1，暂停呼吸为 0', async () => {
  const { energyFromBands, fallbackEnergy } = await stageMod();
  assert.equal(energyFromBands([]), 0);
  assert.equal(energyFromBands(null), 0);
  assert.equal(energyFromBands([0, 0, 0]), 0);
  assert.equal(energyFromBands([1, 0]), 0.5);
  assert.ok(energyFromBands([5, 5]) <= 1);
  assert.equal(fallbackEnergy({ playing: false, seconds: 3 }), 0);
  const e = fallbackEnergy({ playing: true, seconds: 0.7, accent: 1 });
  assert.ok(e > 0 && e <= 1);
});

test('封面取色：抬饱和成霓虹双色，灰度 / 空像素回落品牌极光', async () => {
  const { paletteFromPixels, normalizePalette, cssRgb, DEFAULT_STARLIGHT_PALETTE } = await stageMod();
  const fallback = normalizePalette(null);
  assert.deepEqual(fallback.a, [...DEFAULT_STARLIGHT_PALETTE.a]);
  assert.deepEqual(fallback.b, [...DEFAULT_STARLIGHT_PALETTE.b]);

  // 12 个偏暖红像素 + 4 个偏蓝像素
  const px = [];
  for (let i = 0; i < 12; i++) px.push(200, 70, 60, 255);
  for (let i = 0; i < 4; i++) px.push(40, 90, 220, 255);
  const p = paletteFromPixels(px);
  assert.notDeepEqual(p, fallback);
  for (const rgb of [p.a, p.b]) {
    assert.equal(rgb.length, 3);
    for (const v of rgb) assert.ok(v >= 0 && v <= 255);
  }
  const [pr, pg, pb] = p.a;
  assert.ok(Math.max(pr, pg, pb) - Math.min(pr, pg, pb) > 90, '取出的主色必须是高饱和霓虹');

  const gray = [];
  for (let i = 0; i < 8; i++) gray.push(120, 120, 120, 255);
  assert.deepEqual(paletteFromPixels(gray), fallback, '无彩色封面回落默认');

  assert.equal(cssRgb([10, 20, 30], 0.5), 'rgba(10, 20, 30, 0.500)');
});

test('画面：深色叠 lighter、浅色柔化压暗，清屏后按星数落笔', async () => {
  const { createStarfield, paintStarfield, DEFAULT_STARLIGHT_PALETTE } = await stageMod();
  function fakeCtx() {
    const calls = [];
    return {
      calls,
      globalAlpha: 1,
      globalCompositeOperation: 'source-over',
      fillStyle: '',
      clearRect(...a) { calls.push(['clearRect', ...a]); },
      fillRect(...a) { calls.push(['fillRect', this.globalCompositeOperation, this.globalAlpha, ...a]); },
      save() { calls.push(['save']); },
      restore() { calls.push(['restore', this.globalCompositeOperation]); },
      beginPath() {},
      arc(...a) { calls.push(['arc', ...a]); },
      fill() {},
      createRadialGradient() {
        return { addColorStop() {} };
      },
    };
  }
  const field = createStarfield(30, 5);
  const dark = fakeCtx();
  const paintedDark = paintStarfield(dark, field, 800, 600, {
    nowMs: 1200, energy: 0.6, palette: DEFAULT_STARLIGHT_PALETTE, dark: true, animate: true,
  });
  assert.ok(paintedDark > 0 && paintedDark <= 30);
  assert.ok(dark.calls.some((c) => c[0] === 'clearRect'));
  assert.ok(dark.calls.some((c) => c[0] === 'fillRect' && c[1] === 'lighter'), '深色走 lighter 叠光');

  const light = fakeCtx();
  const paintedLight = paintStarfield(light, field, 800, 600, {
    nowMs: 1200, energy: 0.6, palette: DEFAULT_STARLIGHT_PALETTE, dark: false, animate: true,
  });
  assert.ok(paintedLight > 0);
  assert.ok(!light.calls.some((c) => c[0] === 'fillRect' && c[1] === 'lighter'), '浅色不用 lighter 叠亮');
  const darkStar = dark.calls.find((c) => c[0] === 'fillRect' && c[1] === 'lighter' && c[2] < 1);
  const lightStar = light.calls.find((c) => c[0] === 'fillRect' && c[1] === 'source-over' && c[2] < 1);
  assert.ok(darkStar && lightStar, '两版都应该画到星');
  assert.ok(lightStar[2] < darkStar[2], '浅色版要柔化');

  const empty = fakeCtx();
  assert.equal(paintStarfield(empty, createStarfield(0, 1), 400, 300, { dark: true }), 0);
  assert.equal(paintStarfield(fakeCtx(), field, 0, 0, { dark: true }), 0);
});

test('桌面歌词链路不读沉浸模式：原有版式与载荷不变', () => {
  const output = read('src/renderer/app/core/outputSync.ts');
  assert.doesNotMatch(output, /immersiveMode|starlight/i);
  const desktop = read('src/renderer/desktop-lyric.js');
  assert.doesNotMatch(desktop, /immersiveMode|starlight/i);
  assert.match(read('src/renderer/app/views/SettingsView.vue'), /setDesktopLyricLayout/);
});

test('三语词条齐全，英文不含中文', () => {
  const keys = [
    'player.toLyricsMode', 'player.toStarlightMode',
    'settings.playback.immersiveMode', 'settings.playback.immersiveModeHint',
    'settings.playback.immersiveModeLyrics', 'settings.playback.immersiveModeStarlight',
  ];
  const zh = JSON.parse(read('src/renderer/app/core/lang/zh.json'));
  const en = JSON.parse(read('src/renderer/app/core/lang/en.json'));
  const hant = JSON.parse(read('src/renderer/app/core/lang/zh-Hant.json'));
  for (const k of keys) {
    for (const pack of [zh, en, hant]) {
      assert.equal(typeof pack[k], 'string', `缺词条 ${k}`);
      assert.ok(pack[k].trim().length > 0, `空词条 ${k}`);
    }
    assert.doesNotMatch(en[k], /[\u4e00-\u9fff]/, `英文词条混入中文：${k}`);
  }
  assert.notEqual(zh['settings.playback.immersiveModeLyrics'], hant['settings.playback.immersiveModeLyrics']);
});
