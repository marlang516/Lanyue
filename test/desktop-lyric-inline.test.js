/**
 * 桌面歌词内联脚本的纯判定。HTML 仍留着拷贝，这里钉住模块和那份拷贝是同一套决定。
 */
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const HTML = fs.readFileSync(path.join(ROOT, 'src/renderer/desktop-lyric.html'), 'utf8');

async function load() {
  const route = await import('../src/renderer/app/core/desktopLyricInline.js');
  const motion = await import('../src/renderer/app/core/lyricMotion.js');
  const dust = await import('../src/renderer/app/core/coverParticles.js');
  return { route, motion, dust };
}

/** 内联 locate 的二分，原样搬过来当对照，不进生产代码。 */
function inlineLocate(lyrics, currentTime) {
  if (!lyrics.length) return -1;
  let lo = 0;
  let hi = lyrics.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (lyrics[mid].t <= currentTime) lo = mid + 1;
    else hi = mid;
  }
  return lo - 1;
}

function inlineProject(anchorTime, anchorMs, now, rate) {
  return anchorTime + ((now - anchorMs) / 1000) * (rate || 1);
}

test('二分 locate 与内联循环、activeLineIndex 同一行号', async () => {
  const { route, motion } = await load();
  const lines = [
    { t: 1, text: '甲' },
    { t: 2, text: '乙' },
    { t: 2, text: '空' },
    { t: 5, text: '丙' },
  ];
  const times = [-1, 0, 1, 1.5, 2, 2.0001, 4.999, 5, 99, Number.NaN];
  for (const t of times) {
    const step = route.stepDesktopLocate(lines, t, 99);
    assert.strictEqual(step.curIdx, inlineLocate(lines, t), `t=${t}`);
    assert.strictEqual(step.curIdx, motion.activeLineIndex(lines, t));
    assert.strictEqual(step.paint, 'render');
  }
  const same = route.stepDesktopLocate(lines, 2, 2);
  assert.strictEqual(same.curIdx, 2);
  assert.strictEqual(same.paint, 'highlight');
  assert.deepStrictEqual(route.stepDesktopLocate([], 3, -1), { curIdx: -1, paint: 'none' });
  assert.deepStrictEqual(route.stepDesktopLocate([], 3, 4), { curIdx: -1, paint: 'render' });
  assert.deepStrictEqual(route.stepDesktopLocate(null, 3, -1), { curIdx: -1, paint: 'none' });

  const long = Array.from({ length: 1000 }, (_, i) => ({ t: i * 0.37, text: String(i) }));
  for (let i = 0; i < long.length; i += 17) {
    const t = long[i].t;
    assert.strictEqual(route.stepDesktopLocate(long, t, -1).curIdx, inlineLocate(long, t));
    assert.strictEqual(motion.activeLineIndex(long, t + 0.01), inlineLocate(long, t + 0.01));
  }
});

test('舞台时钟按锚点外推，暂停和不在舞台上停住', async () => {
  const { route } = await load();
  assert.strictEqual(route.projectStageClock(10, 1000, 1500, 1), inlineProject(10, 1000, 1500, 1));
  assert.strictEqual(route.projectStageClock(10, 1000, 1500, 2), 11);
  assert.strictEqual(route.projectStageClock(10, 1000, 1500, 0), inlineProject(10, 1000, 1500, 0));
  assert.strictEqual(route.projectStageClock(10, 1000, 1500, Number.NaN), 10.5);
  assert.strictEqual(route.projectStageClock(10, 1000, 1800, -1), inlineProject(10, 1000, 1800, -1));
  assert.strictEqual(route.shouldRunStageClock(true, true), true);
  assert.strictEqual(route.shouldRunStageClock(true, false), false);
  assert.strictEqual(route.shouldRunStageClock(false, true), false);

  const lines = [{ t: 0, text: '甲' }, { t: 4, text: '乙' }];
  const armed = route.applyDesktopLyricPacket(route.createDesktopLyricClock(), {
    stage: true,
    playing: true,
    rate: 2,
    currentTime: 1,
    lyrics: lines,
  }, 1000);
  assert.strictEqual(armed.clockArmed, true);
  assert.strictEqual(armed.anchorMs, 1000);
  assert.strictEqual(armed.anchorTime, 1);
  assert.strictEqual(armed.curIdx, 0);
  assert.strictEqual(armed.paint, 'render');

  const later = route.advanceDesktopLyricClock(armed, 1500);
  assert.strictEqual(later.currentTime, 2);
  assert.strictEqual(later.curIdx, 0);
  assert.strictEqual(later.paint, 'highlight');

  const paused = route.applyDesktopLyricPacket(later, {
    playing: false,
    currentTime: 2,
  }, 1600);
  assert.strictEqual(paused.clockArmed, false);
  assert.strictEqual(paused.anchorTime, 2);
  assert.strictEqual(paused.anchorMs, 1600);
  const held = route.advanceDesktopLyricClock(paused, 5000);
  assert.strictEqual(held.currentTime, 2);
  assert.strictEqual(held.curIdx, paused.curIdx);

  const offStage = route.applyDesktopLyricPacket(armed, { stage: false, playing: true }, 1700);
  assert.strictEqual(offStage.stage, false);
  assert.strictEqual(offStage.clockArmed, false);
  assert.strictEqual(offStage.touchedClock, true);
  assert.strictEqual(offStage.anchorMs, armed.anchorMs, '关掉舞台不重锚');
  const still = route.advanceDesktopLyricClock(offStage, 9000);
  assert.strictEqual(still.currentTime, offStage.currentTime);
});

test('频谱抽样不碰歌词时钟，微尘包只跟整包状态', async () => {
  const { route, dust } = await load();
  const lines = [{ t: 0, text: '甲' }, { t: 3, text: '乙' }];
  const base = route.applyDesktopLyricPacket(null, {
    stage: true,
    playing: true,
    currentTime: 1,
    lyrics: lines,
    coverParticles: true,
  }, 500);
  assert.strictEqual(base.publishDust, true);
  assert.strictEqual(base.replacedLyrics, true);
  assert.strictEqual(base.touchedClock, true);
  assert.strictEqual(base.curIdx, 0);

  const sample = route.applyDesktopLyricPacket(base, { spectrum: [0.2, 0.4], playing: false, rate: 4 }, 800);
  assert.strictEqual(sample.spectrumOnly, true);
  assert.strictEqual(sample.publishSpectrum, true);
  assert.strictEqual(sample.publishDust, false);
  assert.strictEqual(sample.touchedClock, false);
  assert.strictEqual(sample.replacedLyrics, false);
  assert.strictEqual(sample.lyrics, base.lyrics);
  assert.strictEqual(sample.lyricSig, base.lyricSig);
  assert.strictEqual(sample.currentTime, base.currentTime);
  assert.strictEqual(sample.curIdx, base.curIdx);
  assert.strictEqual(sample.playing, base.playing);
  assert.strictEqual(sample.rate, base.rate);
  assert.strictEqual(sample.anchorMs, base.anchorMs);
  assert.strictEqual(route.isSpectrumSample({ spectrum: [0.1] }), true);
  assert.strictEqual(route.isSpectrumSample({ spectrum: [] }), true);
  assert.strictEqual(route.isSpectrumSample({ spectrum: [0.1], playing: false }), true);
  assert.strictEqual(route.isSpectrumSample({ spectrum: [0.1], stage: null }), true);
  assert.strictEqual(route.isSpectrumSample({ spectrum: [0.1], lyrics: null }), true);
  assert.strictEqual(route.isSpectrumSample({ spectrum: [0.1], currentTime: 1 }), false);
  assert.strictEqual(route.isSpectrumSample({ spectrum: [0.1], currentTime: Number.NaN }), false);
  assert.strictEqual(route.isSpectrumSample({ spectrum: [0.1], stage: false }), false);
  assert.strictEqual(route.isSpectrumSample({ spectrum: [0.1], lyrics: [] }), false);
  assert.strictEqual(route.isSpectrumSample({ spectrum: 'no' }), false);
  assert.strictEqual(route.isSpectrumSample(null), false);
  assert.strictEqual(route.publishesCoverDust({ spectrum: [0.2] }), false);
  assert.strictEqual(route.publishesCoverDust({ stage: true, coverParticles: false, currentTime: 1 }), true);
  assert.strictEqual(route.publishesCoverDust(null), false);

  const again = route.applyDesktopLyricPacket(base, {
    lyrics: lines.slice(),
    currentTime: 1,
    coverParticles: true,
    stage: true,
  }, 900);
  assert.strictEqual(again.replacedLyrics, false);
  assert.strictEqual(again.lyrics, base.lyrics);
  assert.strictEqual(again.curIdx, 0);
  assert.strictEqual(again.paint, 'highlight');

  const empty = route.applyDesktopLyricPacket(null, null, 0);
  assert.strictEqual(empty.dropped, true);
  assert.strictEqual(empty.publishSpectrum, false);
  assert.strictEqual(empty.publishDust, false);
  const timeOnly = route.applyDesktopLyricPacket(null, { currentTime: 2 }, 0);
  assert.strictEqual(timeOnly.touchedClock, false);
  assert.strictEqual(timeOnly.currentTime, 2);
  assert.strictEqual(timeOnly.clockArmed, false);

  const packets = [
    null,
    {},
    { stage: true },
    { coverParticles: true },
    { stage: true, coverParticles: true },
    { stage: false, coverParticles: true },
    { stage: 1, coverParticles: 1 },
  ];
  for (const packet of packets) {
    assert.strictEqual(
      route.coverDustCanvasHidden(packet),
      !dust.readDesktopCoverDust(packet).visible,
      JSON.stringify(packet),
    );
  }
});

test('换轨签名没变不换数组，速率 0 不覆盖', async () => {
  const { route, motion } = await load();
  const lines = [{ t: 1, text: '甲' }, { t: 2, text: '乙' }];
  const sig = motion.desktopTrackSignature(lines);
  const kept = route.assignDesktopLyrics(lines, sig, 1, lines.map((line) => ({ ...line })));
  assert.strictEqual(kept.replaced, false);
  assert.strictEqual(kept.lyrics, lines);
  assert.strictEqual(kept.curIdx, 1);
  const changed = route.assignDesktopLyrics(lines, sig, 1, [{ t: 1, text: '丙' }]);
  assert.strictEqual(changed.replaced, true);
  assert.strictEqual(changed.curIdx, -2);
  assert.strictEqual(changed.lyricSig, motion.desktopTrackSignature(changed.lyrics));
  const cleared = route.assignDesktopLyrics(lines, sig, 3, []);
  assert.strictEqual(cleared.replaced, true);
  assert.deepStrictEqual(cleared.lyrics, []);
  assert.strictEqual(cleared.curIdx, -2);

  const clock = route.applyDesktopLyricPacket(route.createDesktopLyricClock(), {
    stage: true,
    playing: true,
    rate: 1.5,
    currentTime: 0,
  }, 0);
  assert.strictEqual(clock.rate, 1.5);
  const ignoreZero = route.applyDesktopLyricPacket(clock, { rate: 0, currentTime: 0 }, 10);
  assert.strictEqual(ignoreZero.rate, 1.5);
  const stepped = route.advanceDesktopLyricClock(ignoreZero, 1010);
  assert.strictEqual(stepped.currentTime, inlineProject(0, 10, 1010, 1.5));
});

test('内联脚本仍留着同一套判定，本轮不改 HTML', () => {
  assert.match(HTML, /function desktopTrackSignature/);
  assert.match(HTML, /function locate\(/);
  assert.match(HTML, /function stageClock\(/);
  assert.match(HTML, /function isSpectrumSample\(/);
  assert.match(HTML, /function publishCoverDust\(/);
  assert.match(HTML, /Array\.isArray\(data\.spectrum\)/);
  assert.match(HTML, /typeof data\.currentTime !== 'number'/);
  assert.match(HTML, /typeof data\.stage !== 'boolean'/);
  assert.match(HTML, /!data\.lyrics/);
  assert.match(HTML, /stageAnchorTime \+ \(\(now - stageAnchorMs\) \/ 1000\) \* \(stageRate \|\| 1\)/);
  assert.match(HTML, /!\(packet\.stage && packet\.coverParticles\)/);
  assert.match(HTML, /script-src 'self' 'sha256-/);
});
