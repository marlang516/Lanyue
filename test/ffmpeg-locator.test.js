/**
 * 单元测试：utils/ffmpegLocator.js —— ffmpeg 定位器
 *
 * 跑：npm test
 *
 * 转码功能整体删除后，原 utils/audioConvert.js 里只剩「定位 ffmpeg」这一块
 * 还有活着的调用方（utils/audioProbe.js 用它推导 ffprobe 路径），因此拆成
 * 独立的 ffmpegLocator.js。本文件只覆盖定位器本身 + 接线守卫
 * （audioProbe 是否还指着已删模块）。
 *
 * ffprobe 路径推导（ffprobePathFrom）的用例在 test/audio-probe.test.js，
 * 那边测的是纯函数，本文件不重复。
 */

const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const {
  FFMPEG_CANDIDATES,
  FFMPEG_MISS_TTL,
  _probeFfmpeg,
  findFfmpeg,
  ffmpegAvailable,
  _resetFfmpegCacheForTest,
} = require('../src/utils/ffmpegLocator');

const ROOT = path.resolve(__dirname, '..');
const readSrc = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

// ── 候选与常量 ─────────────────────────────────────────

test('候选列表与缓存 TTL 保持原值（探测口径不能被顺手改掉）', () => {
  assert.ok(Array.isArray(FFMPEG_CANDIDATES) && FFMPEG_CANDIDATES.length > 0, '候选列表不能为空');
  assert.strictEqual(FFMPEG_CANDIDATES[0], 'ffmpeg', '第一个候选必须是 PATH 裸名');
  assert.ok(FFMPEG_CANDIDATES.some((c) => /ffmpeg\.exe$/i.test(c)), '应覆盖 Windows 常见安装位置');
  assert.strictEqual(FFMPEG_MISS_TTL, 30 * 1000, '探测失败的冷却窗口应为 30s');
});

// ── ffmpeg 探测 ────────────────────────────────────────

test('_probeFfmpeg: 不存在的命令返回 false 且不抛错', async () => {
  _resetFfmpegCacheForTest();
  const bogus = path.join(os.tmpdir(), `musicdl-nope-${process.pid}.exe`);
  assert.strictEqual(await _probeFfmpeg(bogus), false);
});

test('findFfmpeg: 返回可用命令或 null，且结果被缓存', async () => {
  _resetFfmpegCacheForTest();

  const first = await findFfmpeg();
  assert.ok(
    first === null || typeof first === 'string',
    `应返回路径字符串或 null，实际: ${JSON.stringify(first)}`
  );

  const t0 = Date.now();
  const second = await findFfmpeg();
  const elapsed = Date.now() - t0;

  assert.strictEqual(second, first, '缓存命中后结果必须一致');
  assert.ok(elapsed < 20, `二次调用应命中缓存立即返回，实际耗时 ${elapsed}ms`);
});

test('findFfmpeg: 全程不调用 child_process 同步 API', async () => {
  _resetFfmpegCacheForTest();

  const cp = require('child_process');
  const syncNames = ['spawnSync', 'execSync', 'execFileSync'];
  const originals = {};
  const called = [];
  for (const n of syncNames) {
    originals[n] = cp[n];
    cp[n] = function guardedSync(...args) {
      called.push(n);
      return originals[n].apply(cp, args);
    };
  }
  try {
    await findFfmpeg();
  } finally {
    for (const n of syncNames) cp[n] = originals[n];
  }

  assert.deepStrictEqual(
    called, [],
    `ffmpeg 探测出现同步进程调用（会冻结 UI 线程）: ${called.join(', ')}`
  );
});

test('_resetFfmpegCacheForTest: 重置后可重新探测（模拟用户新装了 ffmpeg）', async () => {
  _resetFfmpegCacheForTest();
  const a = await findFfmpeg();
  _resetFfmpegCacheForTest();
  const b = await findFfmpeg();
  assert.strictEqual(a, b, '同一台机器上两次探测结果应一致');
});

test('ffmpegAvailable: 与 findFfmpeg 的结论一致（且是布尔值）', async () => {
  _resetFfmpegCacheForTest();
  const avail = await ffmpegAvailable();
  assert.strictEqual(typeof avail, 'boolean', 'ffmpegAvailable 应返回布尔值');
  assert.strictEqual(avail, !!(await findFfmpeg()), '可用性判定必须与 findFfmpeg 同源');
});

// ── 接线守卫 ───────────────────────────────────────────

test('接线：audioProbe 走 ffmpegLocator，不再引用已删的转码引擎', () => {
  const probe = readSrc('src/utils/audioProbe.js');
  assert.match(probe, /require\('\.\/ffmpegLocator'\)/, 'audioProbe 必须从定位器取 findFfmpeg');
  assert.ok(!probe.includes('audioConvert'), 'audioProbe 不得再引用已删的 audioConvert');
});

test('接线：src/ 下没有任何文件再 require 已删的转码引擎', () => {
  assert.ok(
    !fs.existsSync(path.join(ROOT, 'src', 'utils', 'audioConvert.js')),
    'audioConvert.js 应已删除'
  );

  // 只认真正的 require 调用；注释里提到旧模块名不算引用。
  const requireOld = /require\(\s*['"][^'"]*audioConvert[^'"]*['"]\s*\)/;
  const hits = [];
  const walk = (dir) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) { walk(full); continue; }
      if (!entry.name.endsWith('.js')) continue;
      if (requireOld.test(fs.readFileSync(full, 'utf8'))) {
        hits.push(path.relative(ROOT, full).split(path.sep).join('/'));
      }
    }
  };
  walk(path.join(ROOT, 'src'));
  assert.deepStrictEqual(hits, [], `src/ 下仍有文件 require audioConvert：${hits.join(', ')}`);
});

test('接线：audioProbe 默认解析路径（不注入 ffprobe）能跑通，不抛异常', async () => {
  const { probeAudioFile } = require('../src/utils/audioProbe');
  const r = await probeAudioFile(
    path.join(os.tmpdir(), `musicdl-no-ffprobe-${process.pid}.flac`),
    { timeoutMs: 3000 },
  );
  assert.ok(r && typeof r === 'object', '应返回结果对象而不是抛错');
  assert.ok(
    typeof r.error === 'string' && r.error.length > 0,
    `文件不存在时应落到 error 结构，实际: ${JSON.stringify(r)}`
  );
});
