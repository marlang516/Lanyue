/**
 * 舞台频谱氛围：叠在现有播放舞台、全屏歌词和舞台投桌面上的一层淡频谱。
 *
 * 默认关。关掉、暂停、停播都不画。打开且正在出声时，只读播放槽上
 * 已经接好的 analyser，不另建捕获。这一层不接指针。
 */

'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { register } = require('node:module');
const { pathToFileURL } = require('node:url');

// wire.ts 内部写的是无后缀相对 import，node --test 不走 Vite，解析不到；
// 复用仓库既有钩子补扩展名，不改生产模块的引用写法。
register(pathToFileURL(path.join(__dirname, 'esm-ts-resolve.mjs')).href, {
  parentURL: pathToFileURL(__filename).href,
});

const ROOT = path.join(__dirname, '..');
const { readSettingsStore } = require('./helpers/settingsStoreSource.js');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

test('关掉或没在播时，舞台、全屏和桌面都不出频谱', async () => {
  const { spectrumAtmospherePlan } = await import(
    '../src/renderer/app/core/spectrumAtmosphere.js'
  );
  for (const surface of ['main', 'fullscreen', 'desktop']) {
    const off = spectrumAtmospherePlan({
      enabled: false,
      playing: true,
      projecting: true,
      surface,
    });
    assert.equal(off.visible, false, surface);
    assert.equal(off.tier, 'off', surface);
    assert.equal(off.blocksPointer, false, surface);
    const paused = spectrumAtmospherePlan({
      enabled: true,
      playing: false,
      projecting: true,
      surface,
    });
    assert.equal(paused.visible, false, `${surface} paused`);
    assert.equal(paused.animate, false, `${surface} paused`);
  }
});

test('正在出声时舞台出现淡频谱，不挡住歌词和指针', async () => {
  const { spectrumAtmospherePlan, SPECTRUM_ALPHA_CAP } = await import(
    '../src/renderer/app/core/spectrumAtmosphere.js'
  );
  const plan = spectrumAtmospherePlan({
    enabled: true,
    playing: true,
    projecting: false,
    surface: 'main',
  });
  assert.equal(plan.visible, true);
  assert.equal(plan.tier, 'full');
  assert.ok(plan.count > 0);
  assert.equal(plan.blocksPointer, false);
  assert.equal(plan.obstructsLyrics, false);
  assert.ok(SPECTRUM_ALPHA_CAP <= 0.2);

  const disc = read('src/renderer/app/views/DiscoverView.vue');
  const layer = read('src/renderer/app/components/player/SpectrumAtmosphereLayer.vue');
  const playing = disc.slice(
    disc.indexOf('class="stage ly-card"'),
    disc.indexOf('class="stage ly-card idle"'),
  );
  assert.match(playing, /SpectrumAtmosphereLayer/);
  assert.match(playing, /v-if="player\.spectrumAtmosphere"/);
  assert.match(playing, /surface="main"/);
  const layerAt = playing.indexOf('SpectrumAtmosphereLayer');
  const lyricsAt = playing.indexOf('class="lyrics"');
  assert.ok(layerAt >= 0 && lyricsAt > layerAt, '频谱画在歌词之前');
  assert.match(layer, /pointer-events:\s*none/);
  assert.match(layer, /z-index:\s*0/);
  assert.match(layer, /aria-hidden="true"/);
  assert.match(layer, /data-spectrum-atmosphere/);
  assert.doesNotMatch(layer, /stepLyricPerformance/);
  assert.doesNotMatch(layer, /retainLyricTrack/);
});

test('全屏歌词页叠同一层，歌词和控制条仍在上面', async () => {
  const { spectrumAtmospherePlan } = await import(
    '../src/renderer/app/core/spectrumAtmosphere.js'
  );
  const plan = spectrumAtmospherePlan({
    enabled: true,
    playing: true,
    projecting: false,
    surface: 'fullscreen',
  });
  assert.equal(plan.visible, true);
  assert.equal(plan.blocksPointer, false);
  assert.equal(plan.obstructsLyrics, false);

  const now = read('src/renderer/app/views/NowPlayingView.vue');
  const pane = read('src/renderer/app/components/player/LyricsPane.vue');
  assert.match(now, /SpectrumAtmosphereLayer/);
  assert.match(now, /v-if="player\.spectrumAtmosphere"/);
  assert.match(now, /surface="fullscreen"/);
  assert.doesNotMatch(pane, /SpectrumAtmosphereLayer|spectrumAtmosphere|data-spectrum-atmosphere/);
  const layerAt = now.indexOf('SpectrumAtmosphereLayer');
  const lyricsAt = now.indexOf('<LyricsPane');
  const controlsAt = now.indexOf('class="ctr ly-card"');
  assert.ok(layerAt >= 0 && lyricsAt > layerAt && controlsAt > layerAt);
});

test('舞台投桌面沿用现有窗：不改壁纸，关闭钮仍可点，频谱不接指针', async () => {
  const { spectrumAtmospherePlan, shouldPaintSpectrum } = await import(
    '../src/renderer/app/core/spectrumAtmosphere.js'
  );
  const { STAGE_FULL_FRAME_MS, STAGE_PROJECTED_FRAME_MS } = await import(
    '../src/renderer/app/core/lyricMotion.js'
  );
  const desk = spectrumAtmospherePlan({
    enabled: true,
    playing: true,
    projecting: true,
    surface: 'desktop',
  });
  const main = spectrumAtmospherePlan({
    enabled: true,
    playing: true,
    projecting: true,
    surface: 'main',
  });
  assert.equal(desk.visible, true);
  assert.equal(desk.tier, 'full');
  assert.equal(desk.blocksPointer, false);
  assert.equal(desk.frameMs, STAGE_FULL_FRAME_MS);
  assert.equal(main.tier, 'cheap');
  assert.equal(main.frameMs, STAGE_PROJECTED_FRAME_MS);
  assert.equal(spectrumAtmospherePlan({
    enabled: true, playing: true, projecting: false, surface: 'desktop',
  }).visible, false);
  assert.equal(shouldPaintSpectrum(-1, 0, main), true);
  assert.equal(shouldPaintSpectrum(0, main.frameMs - 1, main), false);
  assert.equal(shouldPaintSpectrum(0, main.frameMs, main), true);

  // FR-C2 后脚本外置：页面 + 脚本合并审阅
  const html = read('src/renderer/desktop-lyric.html') + '\n' + read('src/renderer/desktop-lyric.js');
  const win = read('src/main/ipc/window.js');
  assert.match(html, /id="stageSpectrum"/);
  assert.match(html, /pointer-events:\s*none/);
  assert.match(html, /id="stageClose"/);
  assert.match(html, /aria-label="关闭舞台投桌面"/);
  assert.match(html, /desktop-stage-hit/);
  assert.match(html, /pointer-events:\s*auto/);
  assert.doesNotMatch(html, /setWallpaper|SystemParametersInfo|IDesktopWallpaper/);
  assert.doesNotMatch(html, /new BrowserWindow|window\.open\s*\(/);
  assert.doesNotMatch(win, /desktop-spectrum\.html/);
  assert.equal(fs.existsSync(path.join(ROOT, 'src/renderer/desktop-spectrum.html')), false);

  const handlerAt = html.indexOf("window.miniAPI.on('desktop-lyric-data'");
  assert.ok(handlerAt > 0);
  const handler = html.slice(handlerAt, handlerAt + 1800);
  const sampleAt = handler.indexOf('isSpectrumSample');
  const clockAt = handler.indexOf('armStageClock');
  assert.ok(sampleAt > -1 && clockAt > sampleAt, '频谱抽样先返回，不能重置桌面歌词时钟');
  const earlyEnd = handler.indexOf('return;', sampleAt);
  const early = handler.slice(sampleAt, earlyEnd);
  assert.doesNotMatch(early, /lyrics\s*=/);
  assert.doesNotMatch(early, /lyricSig\s*=/);
  assert.doesNotMatch(early, /innerHTML/);
});

test('频谱抽样不改已经建好的歌词轨', async () => {
  const motion = await import('../src/renderer/app/core/lyricMotion.js');
  const atmosphere = await import('../src/renderer/app/core/spectrumAtmosphere.js');
  const items = [
    { t: 0, text: '甲' },
    { t: 4, text: '乙' },
  ];
  const clock = () => 0;
  const first = motion.stepLyricPerformance({
    sourceKey: 'stage-spectrum-track',
    playing: true,
    items,
    duration: 8,
    nowMs: 0,
    budgetMs: 1000,
    clock,
  });
  const kept = atmosphere.foldSpectrumFrame(
    { enabled: true, projecting: true, playing: true, bands: [0.2] },
    { spectrum: [0.1, 0.4] },
  );
  assert.equal(kept.playing, true);
  assert.equal(kept.projecting, true);
  assert.deepEqual(kept.bands, [0.1, 0.4]);
  assert.equal(kept.plan.visible, true);
  assert.equal(kept.plan.blocksPointer, false);
  const paused = atmosphere.foldSpectrumFrame(kept, {
    playing: false,
    spectrumAtmosphere: true,
    stage: true,
  });
  assert.equal(paused.plan.visible, false);
  const again = motion.stepLyricPerformance({
    sourceKey: 'stage-spectrum-track',
    playing: true,
    items,
    duration: 8,
    nowMs: 0,
    budgetMs: 1000,
    clock,
  });
  assert.equal(again.track, first.track);
  assert.equal(again.track.lines[0].text, '甲');
  assert.equal(again.track.lines[1].text, '乙');
});

test('字节收成很淡的柱，静音是 0，画上去不盖住中段歌词', async () => {
  const {
    shapeBands,
    followBands,
    mixFrequencyChunks,
    paintSpectrumAtmosphere,
    SPECTRUM_ALPHA_CAP,
  } = await import('../src/renderer/app/core/spectrumAtmosphere.js');
  assert.deepEqual(shapeBands(new Uint8Array(128), 8), new Array(8).fill(0));
  assert.deepEqual(shapeBands(null, 4), [0, 0, 0, 0]);
  const loud = shapeBands(new Uint8Array(128).fill(255), 4);
  assert.equal(loud.length, 4);
  assert.ok(loud.every((v) => v > 0 && v < 1), `满幅也不该画满，实得 ${loud.join(',')}`);
  const quiet = new Uint8Array(128);
  quiet.fill(255, 0, 32);
  const tilted = shapeBands(quiet, 4);
  assert.ok(tilted[0] > tilted[3], '前段更响时第一柱更高');

  const into = new Uint8Array(4);
  assert.equal(mixFrequencyChunks([
    { bytes: [0, 100, 0, 0], weight: 1 },
    { bytes: [0, 0, 50, 0], weight: 1 },
  ], into), true);
  assert.deepEqual(Array.from(into), [0, 50, 25, 0]);
  assert.equal(mixFrequencyChunks([], into), false);

  const followed = followBands([0, 0], [1, 0], 0.5);
  assert.ok(followed[0] > 0 && followed[0] < 1);
  assert.equal(followed[1], 0);

  const fills = [];
  const ctx = {
    globalAlpha: 1,
    fillStyle: '',
    clearRect() {},
    fillRect(x, y, w, h) {
      fills.push({ alpha: this.globalAlpha, fillStyle: this.fillStyle, x, y, w, h });
    },
  };
  const painted = paintSpectrumAtmosphere(ctx, [1, 0, 0.4], 200, 100);
  assert.ok(painted > 0);
  assert.ok(fills.length > 0);
  for (const fill of fills) {
    assert.ok(fill.alpha <= SPECTRUM_ALPHA_CAP, `透明度 ${fill.alpha} 超过上限`);
    assert.equal(fill.fillStyle, 'rgb(255, 248, 236)');
    assert.ok(fill.y >= 100 * 0.6, '频谱只落在下沿，不铺进歌词中段');
  }
  fills.length = 0;
  assert.equal(paintSpectrumAtmosphere(ctx, [0, 0, 0], 200, 100), 0);
  assert.equal(fills.length, 0);
});

test('偏好默认关，设置里的开关写进同一套播放设置', () => {
  const player = read('src/renderer/app/stores/player.ts');
  const settings = read('src/renderer/app/views/SettingsView.vue');
  const settingsStore = readSettingsStore();
  const prefs = read('src/shared/prefSchema.mjs');
  const src = read('src/renderer/app/core/spectrumAtmosphere.js');
  assert.match(player, /spectrumAtmosphere:\s*false/);
  assert.match(player, /SPECTRUM_ATMOSPHERE_PREF_KEY/);
  assert.match(player, /setSpectrumAtmosphere/);
  assert.match(settingsStore, /changeSpectrumAtmosphere/);
  assert.match(settingsStore, /setSpectrumAtmosphere/);
  const playback = settings.slice(
    settings.indexOf("settings.tab === 'playback'"),
    settings.indexOf("settings.tab === 'download'"),
  );
  // 顺序按 i18n 键断：文案在语言包里，界面上的先后由模板里的调用顺序决定。
  const dustAt = playback.indexOf('settings.playback.coverDust');
  const spectrumAt = playback.indexOf('settings.playback.stageSpectrum');
  const speedAt = playback.indexOf('settings.playback.speed');
  assert.ok(dustAt > 0 && spectrumAt > dustAt && speedAt > spectrumAt, '开关挨着封面微尘');
  assert.match(playback, /changeSpectrumAtmosphere\(false\)/);
  assert.match(playback, /changeSpectrumAtmosphere\(true\)/);
  assert.match(prefs, /spectrumAtmosphere:/);
  assert.match(src, /'spectrumAtmosphere'/);
});

test('只读现有播放槽的 analyser，不另开捕获', async () => {
  const { createAudibleSlots } = await import('../src/renderer/app/core/wire.ts');
  const atmosphere = read('src/renderer/app/core/spectrumAtmosphere.js');
  const player = read('src/renderer/app/stores/player.ts');
  const output = read('src/renderer/app/stores/player/audioOutput.ts');
  const layer = read('src/renderer/app/components/player/SpectrumAtmosphereLayer.vue');
  assert.doesNotMatch(atmosphere, /createAnalyser|createMediaElementSource|AudioContext|WASAPI|getDisplayMedia|loopback|computeBars/);
  assert.doesNotMatch(player + output, /createAnalyser|WASAPI|getDisplayMedia|loopback/);
  assert.doesNotMatch(layer, /createAnalyser|WASAPI|getDisplayMedia|loopback/);
  assert.match(player + output, /copyFrequency/);
  assert.match(layer, /copySoundingFrequency/);

  let analysers = 0;
  let reads = 0;
  const el = {
    id: 'live',
    volume: 1,
    muted: false,
    src: 'stream://live',
    pause() {},
    load() {},
    removeAttribute() {},
  };
  const slots = createAudibleSlots({
    audioContextFactory() {
      return {
        state: 'running',
        destination: { id: 'dest' },
        resume() { return Promise.resolve(); },
        createMediaElementSource() { return { connect() {} }; },
        createGain() { return { gain: { value: 1 }, connect() {} }; },
        createBiquadFilter() {
          return { type: '', frequency: { value: 0 }, Q: { value: 1 }, connect() {} };
        },
        createAnalyser() {
          analysers += 1;
          return {
            fftSize: 256,
            frequencyBinCount: 128,
            smoothingTimeConstant: 0,
            connect() {},
            getByteFrequencyData(target) {
              reads += 1;
              target.fill(200);
            },
          };
        },
      };
    },
  });
  const buf = new Uint8Array(128);
  assert.equal(slots.copyFrequency('live', buf), false);
  assert.equal(slots.attach('live', el), true);
  assert.equal(slots.copyFrequency('live', buf), true);
  assert.equal(slots.copyFrequency('live', buf), true);
  assert.equal(analysers, 1, '同一元素只建图里已有的那一个 analyser');
  assert.equal(reads, 2);
  assert.equal(buf[0], 200);
  assert.equal(buf[127], 200);
});

/**
 * 最小画布：默认缓冲区 300×150，CSS 盒另给。
 * fillRect 按 setTransform 的缩放写入像素，用来断言奶油色真的落进缓冲区。
 * @param {{ clientWidth?: number, clientHeight?: number, parentWidth?: number, parentHeight?: number }} box
 */
function fakeSpectrumCanvas(box) {
  const cssW = box.clientWidth || 0;
  const cssH = box.clientHeight || 0;
  let bw = 300;
  let bh = 150;
  let data = new Uint8ClampedArray(bw * bh * 4);
  let scaleX = 1;
  let scaleY = 1;
  function alloc() {
    data = new Uint8ClampedArray(Math.max(1, bw) * Math.max(1, bh) * 4);
  }
  const ctx = {
    globalAlpha: 1,
    fillStyle: '',
    setTransform(a, _b, _c, d) {
      scaleX = Number(a) || 1;
      scaleY = Number(d) || 1;
    },
    clearRect() { data.fill(0); },
    fillRect(x, y, w, h) {
      const m = /^rgb\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)\s*\)$/.exec(String(this.fillStyle));
      const r = m ? Number(m[1]) : 0;
      const g = m ? Number(m[2]) : 0;
      const b = m ? Number(m[3]) : 0;
      const a = Math.max(0, Math.min(255, Math.round((Number(this.globalAlpha) || 0) * 255)));
      const x0 = Math.max(0, Math.floor(x * scaleX));
      const y0 = Math.max(0, Math.floor(y * scaleY));
      const x1 = Math.min(bw, Math.ceil((x + w) * scaleX));
      const y1 = Math.min(bh, Math.ceil((y + h) * scaleY));
      for (let yy = y0; yy < y1; yy++) {
        for (let xx = x0; xx < x1; xx++) {
          const i = (yy * bw + xx) * 4;
          data[i] = r;
          data[i + 1] = g;
          data[i + 2] = b;
          data[i + 3] = a;
        }
      }
    },
  };
  const canvas = {
    clientWidth: cssW,
    clientHeight: cssH,
    hidden: false,
    attrs: {},
    parentElement: box.parentWidth
      ? { clientWidth: box.parentWidth, clientHeight: box.parentHeight || 0 }
      : null,
    get width() { return bw; },
    set width(v) { bw = Number(v) || 0; alloc(); },
    get height() { return bh; },
    set height(v) { bh = Number(v) || 0; alloc(); },
    getContext() { return ctx; },
    setAttribute(name, value) { this.attrs[name] = value; },
    pixels() { return data; },
  };
  return canvas;
}

function creamPixelCount(canvas) {
  const data = canvas.pixels();
  let n = 0;
  for (let i = 0; i < data.length; i += 4) {
    if (data[i + 3] > 0
      && data[i] === 255
      && data[i + 1] === 248
      && data[i + 2] === 236) n += 1;
  }
  return n;
}

test('主舞台画布按版面改缓冲区，并把奶油色写进像素', async () => {
  const { paintSpectrumCanvas, shapeBands, SPECTRUM_ALPHA_CAP } = await import(
    '../src/renderer/app/core/spectrumAtmosphere.js'
  );
  const canvas = fakeSpectrumCanvas({ clientWidth: 298, clientHeight: 521 });
  assert.equal(canvas.width, 300);
  assert.equal(canvas.height, 150);
  const bands = shapeBands(new Uint8Array(128).fill(255), 16);
  const painted = paintSpectrumCanvas(canvas, bands);
  assert.ok(painted > 0);
  assert.equal(canvas.width, 298);
  assert.equal(canvas.height, 521);
  assert.ok(creamPixelCount(canvas) > 0, '缓冲区里应有非空奶油像素');
  const data = canvas.pixels();
  let maxA = 0;
  for (let i = 3; i < data.length; i += 4) if (data[i] > maxA) maxA = data[i];
  assert.ok(maxA > 0 && maxA <= Math.round(SPECTRUM_ALPHA_CAP * 255) + 1);
});

test('画布自身还没布局时，用父级舞台的尺寸改缓冲区', async () => {
  const { paintSpectrumCanvas, shapeBands } = await import(
    '../src/renderer/app/core/spectrumAtmosphere.js'
  );
  const canvas = fakeSpectrumCanvas({
    clientWidth: 0,
    clientHeight: 0,
    parentWidth: 298,
    parentHeight: 521,
  });
  const painted = paintSpectrumCanvas(canvas, shapeBands(new Uint8Array(128).fill(255), 16));
  assert.ok(painted > 0);
  assert.equal(canvas.width, 298);
  assert.equal(canvas.height, 521);
  assert.ok(creamPixelCount(canvas) > 0);
});

test('减弱动效仍画出频谱，只是不再做缓动', async () => {
  const { spectrumAtmospherePlan } = await import(
    '../src/renderer/app/core/spectrumAtmosphere.js'
  );
  for (const surface of ['main', 'fullscreen', 'desktop']) {
    const plan = spectrumAtmospherePlan({
      enabled: true,
      playing: true,
      projecting: true,
      reducedMotion: true,
      surface,
    });
    assert.equal(plan.visible, true, surface);
    assert.equal(plan.animate, false, surface);
    assert.ok(plan.count > 0, surface);
    assert.equal(plan.blocksPointer, false, surface);
  }
});

test('动画帧不回调时，定时器仍会把频谱画上去', async () => {
  const { scheduleSpectrumFrame } = await import(
    '../src/renderer/app/core/spectrumAtmosphere.js'
  );
  let paintedAt = -1;
  let cancelled = 0;
  /** @type {(() => void) | null} */
  let later = null;
  const handle = scheduleSpectrumFrame(
    { tier: 'full', frameMs: 16, visible: true },
    (now) => { paintedAt = now; },
    {
      requestFrame() { return 7; },
      cancelFrame() { cancelled += 1; },
      timeout(cb) { later = cb; return 9; },
      clearTimer() {},
      now: () => 120,
      hidden: () => false,
    },
  );
  assert.equal(paintedAt, -1);
  assert.equal(typeof later, 'function');
  later();
  assert.equal(paintedAt, 120);
  assert.equal(cancelled, 1);
  handle.cancel();
});

test('桌面抽样不等动画帧，直接把柱画进已改大小的画布', async () => {
  const { mountDesktopSpectrum, shapeBands } = await import(
    '../src/renderer/app/core/spectrumAtmosphere.js'
  );
  const canvas = fakeSpectrumCanvas({ clientWidth: 298, clientHeight: 521 });
  canvas.hidden = true;
  let frames = 0;
  const slot = mountDesktopSpectrum(canvas, {
    requestFrame() { frames += 1; return 1; },
    cancelFrame() {},
    timeout() { return 0; },
    clearTimer() {},
  });
  const bands = shapeBands(new Uint8Array(128).fill(255), 16);
  const plan = slot.apply({
    spectrumAtmosphere: true,
    stage: true,
    playing: true,
    spectrum: bands,
  });
  assert.equal(plan.visible, true);
  assert.equal(canvas.hidden, false);
  assert.equal(canvas.width, 298, '不能停在默认 300');
  assert.equal(canvas.height, 521, '不能停在默认 150');
  assert.ok(creamPixelCount(canvas) > 0, '抽样到达时就该有奶油像素，不能等动画帧');
  assert.equal(frames, 1, '平滑帧仍可预约，但不作为第一笔的前提');
  slot.destroy();
});

test('打开舞台频谱时顺着正在出声的播放槽抄一帧，不另建节点', () => {
  const player = read('src/renderer/app/stores/player.ts');
  const layer = read('src/renderer/app/components/player/SpectrumAtmosphereLayer.vue');
  const fn = player.slice(player.indexOf('export function setSpectrumAtmosphere'));
  assert.match(fn, /primeSoundingAnalyser/);
  assert.match(player, /function primeSoundingAnalyser/);
  assert.match(player, /copySoundingFrequency\(\)/);
  assert.match(layer, /paintSpectrumCanvas/);
  assert.match(layer, /scheduleSpectrumFrame/);
  assert.doesNotMatch(layer, /if \(plan\.animate\) draw/);
  assert.doesNotMatch(layer, /createAnalyser|WASAPI|getDisplayMedia|loopback/);
});

test('打包进桌面页的是同一套频谱，不另开窗口', () => {
  const { runPostbuild } = require('../scripts/postbuild');
  const os = require('node:os');
  const { spawnSync } = require('node:child_process');
  const appRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'stage-spectrum-dist-'));
  const dist = path.join(appRoot, 'dist');
  try {
    runPostbuild({ root: ROOT, dist });
    const html = fs.readFileSync(path.join(dist, 'renderer', 'desktop-lyric.html'), 'utf8');
    const js = fs.readFileSync(path.join(dist, 'renderer', 'desktop-lyric.js'), 'utf8');
    assert.match(js, /function spectrumAtmospherePlan/);
    assert.match(js, /__spectrumAtmosphereApi/);
    assert.match(html, /id="stageSpectrum"/);
    assert.doesNotMatch(js, /^export /m);
    assert.equal(fs.existsSync(path.join(dist, 'renderer', 'desktop-spectrum.html')), false);
    assert.ok(html.includes('<script src="./desktop-lyric.js"></script>'), '桌面页应引用外置脚本');
    const file = path.join(appRoot, 'desk.js');
    fs.writeFileSync(file, js);
    const checked = spawnSync(process.execPath, ['--check', file], { encoding: 'utf8' });
    assert.equal(checked.status, 0, checked.stderr || checked.stdout);
  } finally {
    fs.rmSync(appRoot, { recursive: true, force: true });
  }
});
