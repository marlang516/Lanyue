/**
 * 长稳 Soak 判据的纯函数守卫（FR-F3）。
 * 判定逻辑一旦放松（例如把稳态增长阈值调大、漏判 audio 池堆积），
 * 长稳报告就会变成「永远绿」的装饰品。这里离线钉住口径。
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const { parseArgs, computeVerdict, formatCsv, MODES, AUDIO_POOL_CAP, GROWTH_RATIO_CAP } = require('../scripts/soak-player.cjs');

function mkSample(i, rss = 100 * 1048576, audio = 1) {
  return {
    tSec: i * 30,
    mainRss: rss,
    rendererHeap: 40 * 1048576,
    audioElements: audio,
    activeTimers: 3,
    eventListeners: 20,
    pageErrors: 0,
    switches: i,
    fullscreenToggles: 0,
  };
}

test('parseArgs：三种模式预设与显式覆盖', () => {
  assert.deepStrictEqual(
    { d: MODES.smoke.durationMin, i: MODES.smoke.intervalSec },
    { d: 5, i: 30 },
  );
  assert.equal(MODES.full.durationMin, 120);
  assert.equal(MODES.nightly.durationMin, 240);
  const a = parseArgs(['--mode', 'smoke', '--duration', '7', '--interval', '10']);
  assert.equal(a.durationMin, 7);
  assert.equal(a.intervalSec, 10);
  assert.throws(() => parseArgs(['--mode', 'unknown']), /未知 --mode/);
});

test('computeVerdict：稳态无增长且 audio 池受控 → PASS', () => {
  const samples = Array.from({ length: 9 }, (_, i) => mkSample(i, 100 * 1048576 + i * 1000, 1));
  const v = computeVerdict(samples);
  assert.equal(v.ok, true);
  assert.equal(v.insufficientSamples, false);
  assert.equal(v.maxAudio, 1);
  assert.ok(v.growthRatio < 0.001);
  assert.deepEqual(v.reasons, []);
});

test('computeVerdict：稳态 RSS 增长超阈值 → FAIL', () => {
  // 首条热身 100MB，中段 ~100MB，末段 ~150MB（+50% > 30%）
  const samples = [mkSample(0, 100 * 1048576)]
    .concat(Array.from({ length: 4 }, (_, i) => mkSample(i + 1, 100 * 1048576)))
    .concat(Array.from({ length: 4 }, (_, i) => mkSample(i + 5, 150 * 1048576)));
  const v = computeVerdict(samples);
  assert.equal(v.ok, false);
  assert.ok(v.growthRatio > GROWTH_RATIO_CAP);
  assert.match(v.reasons.join('|'), /稳态增长/);
});

test('computeVerdict：audio 元素池堆积超过上限 → FAIL（即使内存平稳）', () => {
  const samples = Array.from({ length: 12 }, (_, i) => mkSample(i, 100 * 1048576, i + 1));
  const v = computeVerdict(samples);
  assert.equal(v.ok, false);
  assert.ok(v.maxAudio > AUDIO_POOL_CAP);
  assert.match(v.reasons.join('|'), /audio/);
});

test('computeVerdict：pageerror 非零 → FAIL', () => {
  const samples = Array.from({ length: 6 }, (_, i) => mkSample(i));
  const v = computeVerdict(samples, { pageErrors: 1 });
  assert.equal(v.ok, false);
  assert.match(v.reasons.join('|'), /未捕获异常/);
});

test('computeVerdict：样本不足时诚实标注 insufficientSamples，不假装已证长稳', () => {
  const v = computeVerdict([mkSample(0), mkSample(1)]);
  assert.equal(v.ok, true);
  assert.equal(v.insufficientSamples, true);
  assert.equal(v.growthRatio, null);
});

test('formatCsv：表头与列数一致，每样本一行', () => {
  const samples = [mkSample(0), mkSample(1)];
  const lines = formatCsv(samples).trim().split(/\r?\n/);
  assert.equal(lines.length, 3);
  assert.equal(lines[0].split(',').length, lines[1].split(',').length);
});

test('bench.js --json 输出可机读且全部基准项可执行', () => {
  const { execFileSync } = require('node:child_process');
  const path = require('node:path');
  const out = execFileSync(process.execPath, [path.join(__dirname, '..', 'scripts', 'bench.js'), '--json'], {
    encoding: 'utf8',
    maxBuffer: 5 * 1024 * 1024,
  });
  const j = JSON.parse(out);
  assert.ok(j.results.length >= 6, '至少 6 条核心纯函数基准');
  assert.ok(j.results.every((r) => r.error == null && Number.isFinite(r.ms) && r.ms >= 0));
});
