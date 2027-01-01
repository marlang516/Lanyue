'use strict';

/**
 * FR-A3：覆盖率基线防倒退门禁的守卫与自测
 *
 * 钉四件事：
 *   1. 解析器认得 Node 内置覆盖率报告表（# all files 汇总 + 每文件行%）；
 *   2. 判定器对「整体低于基线 / 核心模块低于 90% / 核心文件缺失 / 无汇总行」都真的会红
 *      （带否定对照，避免写成恒真式）；
 *   3. 基线配置与实际相符：核心模块清单里的每个名字在 src 下有唯一落点、门槛为 90、
 *      基线不高于首测实测值；
 *   4. 接线：ci.yml 有 coverage-gate 独立 job 调 npm run test:coverage:gate；
 *      该门禁不进离线 verify 链（避免拖慢本地验证）。
 */

const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

const {
  parseCoverageReport,
  readBaseline,
  evaluateCoverage,
  summarizeFailures,
  formatFailureSummary,
} = require('../scripts/check-coverage-gate.cjs');

const SAMPLE = `
# start of coverage report
# --------------------------------
# file             | line % | branch % | funcs % | uncovered lines
# --------------------------------
# src              |        |          |         |
#  utils           |        |          |         |
#   urlGuard.js    |  96.99 |    84.40 |   97.50 | 387
#  main            |        |          |         |
#   webdavGrants.js | 100.00 |    90.48 |  100.00 |
#   dataMigration.js | 97.60 |    87.50 |  100.00 | 55-60
#   crossSourceAggregate.js | 100.00 |    95.54 |  100.00 |
#  shared          |        |          |         |
#   ipcContract.js |  99.31 |    90.74 |  100.00 | 467-470
# --------------------------------
# all files        |  75.77 |    79.83 |   62.83 |
# --------------------------------
# end of coverage report
`;

const BASELINE = {
  overallLineMin: 75,
  coreLineMin: 90,
  coreFiles: ['urlGuard.js', 'webdavGrants.js', 'dataMigration.js', 'crossSourceAggregate.js', 'ipcContract.js'],
};

test('parseCoverageReport：解析 all files 与各文件行覆盖率（忽略目录/表头行）', () => {
  const r = parseCoverageReport(SAMPLE);
  assert.equal(r.overall, 75.77);
  assert.equal(r.files['urlGuard.js'], 96.99);
  assert.equal(r.files['webdavGrants.js'], 100);
  assert.equal(r.files['dataMigration.js'], 97.6);
  assert.equal(r.files['crossSourceAggregate.js'], 100);
  assert.equal(r.files['ipcContract.js'], 99.31);
  assert.ok(!('src' in r.files) && !('utils' in r.files), '目录辅助行不许当成文件覆盖率');
});

test('parseCoverageReport：Node 24 spec 报告器的 ℹ 前缀覆盖率表同样解析得出', () => {
  const prefixed = SAMPLE.split('\n').map((l) => 'ℹ ' + l.replace(/^#\s?/, '')).join('\n');
  const r = parseCoverageReport(prefixed);
  assert.equal(r.overall, 75.77, 'ℹ 前缀的 all files 行必须认出来（Node 24 本机跑门禁才会绿）');
  assert.equal(r.files['urlGuard.js'], 96.99);
  assert.equal(r.files['ipcContract.js'], 99.31);
});

test('parseCoverageReport：没有报告表的输出解析为空（不是假绿）', () => {
  const r = parseCoverageReport('TAP version 13\n# tests 10\n# pass 10\n');
  assert.equal(r.overall, null);
  assert.deepEqual(r.files, {});
});

test('evaluateCoverage：全部达标时通过并返回各核心模块判定', () => {
  const v = evaluateCoverage(parseCoverageReport(SAMPLE), BASELINE);
  assert.equal(v.ok, true);
  assert.deepEqual(v.errors, []);
  assert.equal(v.overall, 75.77);
  assert.equal(v.core.length, 5);
  assert.ok(v.core.every((c) => c.ok));
});

test('evaluateCoverage：整体低于基线 → 失败并列出基线差值', () => {
  const report = parseCoverageReport(SAMPLE.replace('75.77', '74.10'));
  const v = evaluateCoverage(report, BASELINE);
  assert.equal(v.ok, false);
  assert.ok(v.errors.some((e) => /74\.1% 低于基线 75%/.test(e)), v.errors.join('\n'));
});

test('evaluateCoverage：核心模块低于 90% → 失败并点名该文件（否定对照）', () => {
  const report = parseCoverageReport(SAMPLE.replace('96.99', '89.99'));
  const v = evaluateCoverage(report, BASELINE);
  assert.equal(v.ok, false);
  const hit = v.errors.find((e) => /urlGuard\.js 行覆盖率 89\.99% 低于门槛 90%/.test(e));
  assert.ok(hit, 'urlGuard 89.99% 必须被门槛拦下:\n' + v.errors.join('\n'));
  assert.equal(v.core.find((c) => c.file === 'urlGuard.js').ok, false);
  // 否定对照：只差 0.01 但改成 90.00 就应通过
  assert.equal(evaluateCoverage(parseCoverageReport(SAMPLE.replace('96.99', '90.00')), BASELINE).ok, true);
});

test('evaluateCoverage：核心文件从报告消失 / 缺 all files 行 → 一律 fail-closed', () => {
  const missingCore = parseCoverageReport(SAMPLE.replace(/#\s+ipcContract\.js.*\n/, ''));
  const v1 = evaluateCoverage(missingCore, BASELINE);
  assert.equal(v1.ok, false);
  assert.ok(v1.errors.some((e) => /ipcContract\.js 未出现在覆盖率报告中/.test(e)));

  const noSummary = parseCoverageReport(SAMPLE.replace(/# all files.*\n/, ''));
  const v2 = evaluateCoverage(noSummary, BASELINE);
  assert.equal(v2.ok, false);
  assert.ok(v2.errors.some((e) => /缺少 "# all files" 汇总行/.test(e)));
});

// 失败输出样本：TAP 的 not ok 在头部，覆盖率表在尾部（原来只截尾部 40 行，只能看到覆盖率表）
const TAP_FAILURE = [
  'TAP version 13',
  '# Subtest: 解析器认得覆盖率报告表',
  'ok 1 - 解析器认得覆盖率报告表',
  '# Subtest: 并发下载时不该丢任务',
  'not ok 2 - 并发下载时不该丢任务',
  '  ---',
  '  duration_ms: 12.5',
  "  type: 'test'",
  "  location: 'test/download.test.js:42:1'",
  "  failureType: 'testCodeFailure'",
  '  error: |-',
  '    Expected values to be strictly equal:',
  '    3 !== 2',
  "  code: 'ERR_ASSERTION'",
  '  ...',
  '1..3',
  '# tests 3',
  '# pass 1',
  '# fail 1',
].join('\n') + SAMPLE;

test('summarizeFailures：TAP 失败时给出用例名与首行错误（覆盖率表不冒名顶替）', () => {
  const f = summarizeFailures(TAP_FAILURE);
  assert.equal(f.length, 1);
  assert.equal(f[0].name, '并发下载时不该丢任务');
  assert.match(f[0].detail, /Expected values to be strictly equal/, '摘要要带错误首行，便于不回日志就能定位');

  const summary = formatFailureSummary(TAP_FAILURE).join('\n');
  assert.match(summary, /✗ 并发下载时不该丢任务/, '控制台摘要必须点名失败用例（不再是尾部覆盖率表）');
  assert.match(summary, /失败用例 1 条/);
  assert.ok(!/all files/.test(summary), '摘要不许把覆盖率表当失败详情刷出来');
});

test('summarizeFailures：spec 报告器的 ✖ 行同样认得，且跳过标题行', () => {
  const spec = [
    '✖ failing tests:',
    '',
    'test at test/download.test.js:42:1',
    '✖ 并发下载时不该丢任务 (12.5ms)',
    '  Expected values to be strictly equal:',
    '  3 !== 2',
    '',
  ].join('\n');
  const f = summarizeFailures(spec);
  assert.equal(f.length, 1);
  assert.equal(f[0].name, '并发下载时不该丢任务');
  assert.match(f[0].detail, /Expected values to be strictly equal/);
});

test('summarizeFailures：spec 报告器里同一用例出现两遍只留一条，且取带堆栈的那条', () => {
  const spec = [
    '✖ 并发下载时不该丢任务 (12.5ms)',
    'ℹ tests 3',
    'ℹ fail 1',
    '',
    '✖ failing tests:',
    '',
    'test at test/download.test.js:42:1',
    '✖ 并发下载时不该丢任务 (12.5ms)',
    '  Expected values to be strictly equal:',
    '  3 !== 2',
    '',
  ].join('\n');
  const f = summarizeFailures(spec);
  assert.equal(f.length, 1, '进度段与失败段各打一遍，不许算成两条失败');
  assert.match(f[0].detail, /Expected values to be strictly equal/);
});

test('summarizeFailures：全绿输出返回空数组（不误报）', () => {
  const green = ['TAP version 13', 'ok 1 - 用例甲', 'ok 2 - 用例乙', '1..2', '# tests 2', '# pass 2'].join('\n') + SAMPLE;
  assert.deepEqual(summarizeFailures(green), []);
  assert.deepEqual(summarizeFailures(''), []);
});

test('基线配置与实际仓库对齐：核心模块在 src 下唯一落点、门槛=90、基线不高于实测值', () => {
  const b = readBaseline();
  assert.equal(b.coreLineMin, 90, 'FR-A3 要求核心纯逻辑模块行覆盖率 ≥90%');
  assert.deepEqual(
    [...b.coreFiles].sort(),
    ['crossSourceAggregate.js', 'dataMigration.js', 'ipcContract.js', 'urlGuard.js', 'webdavGrants.js'],
    '核心模块清单必须与 PRD FR-A3 点名的五个模块一致',
  );
  const allSrcFiles = [];
  (function walk(dir) {
    for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
      const p = path.join(dir, ent.name);
      if (ent.isDirectory()) walk(p);
      else if (/\.(js|mjs|cjs|ts)$/.test(ent.name)) allSrcFiles.push(ent.name);
    }
  })(path.join(ROOT, 'src'));
  for (const name of b.coreFiles) {
    const hits = allSrcFiles.filter((n) => n === name);
    assert.equal(hits.length, 1, `${name} 在 src 下应恰好 1 个落点（覆盖率表按基名匹配），实际 ${hits.length} 个`);
  }
  const raw = JSON.parse(read('scripts/coverage-baseline.json'));
  assert.ok(Number.isFinite(raw.measuredOverallLine), '基线文件必须记录首测实测值');
  assert.ok(b.overallLineMin <= raw.measuredOverallLine,
    '门槛不得高于首测实测值（否则首跑必红，等于假配置）');
  assert.ok(raw.measuredOverallLine - b.overallLineMin <= 3,
    '门槛离实测值太远会放过真实倒退，基线须邻近首测值');
});

test('接线守卫：CI 独立 job 跑覆盖率门禁，且不拖慢离线 verify 链', () => {
  const ci = read('.github/workflows/ci.yml').replace(/\r\n/g, '\n');
  assert.match(ci, /^ {2}coverage-gate:\s*$/m, 'ci.yml 缺少独立的 coverage-gate job');
  const jobStart = ci.indexOf('  coverage-gate:');
  const nextJob = ci.indexOf('\n  build-smoke:', jobStart);
  const job = ci.slice(jobStart, nextJob > jobStart ? nextJob : undefined);
  assert.match(job, /npm run test:coverage:gate/, 'coverage-gate job 必须执行覆盖率门禁脚本');
  assert.match(job, /runs-on: windows-latest/, '覆盖率门禁应与单测同平台（Windows）以保持口径一致');
  assert.match(job, /\.artifacts\/coverage-gate-failure\.log/, '单测失败日志要能在 CI 里作为 artifact 拿到');

  // 发版流水线同样要跑 coverage-gate（与 CI 对齐，不许发版放过覆盖率倒退）
  const rel = read('.github/workflows/release.yml').replace(/\r\n/g, '\n');
  assert.match(rel, /^ {2}coverage-gate:\s*$/m, 'release.yml 缺少独立的 coverage-gate job');
  const relJob = rel.slice(rel.indexOf('  coverage-gate:'), rel.indexOf('\n  build:', rel.indexOf('  coverage-gate:')));
  assert.match(relJob, /npm run test:coverage:gate/, 'release.yml 的 coverage-gate job 必须执行覆盖率门禁脚本');
  assert.match(relJob, /runs-on: windows-latest/, 'release.yml 的 coverage-gate 应与 CI 同平台');

  const scripts = JSON.parse(read('package.json')).scripts;
  assert.equal(scripts['test:coverage:gate'], 'node scripts/check-coverage-gate.cjs');
  assert.ok(!/coverage/.test(scripts.verify || ''), '覆盖率门禁不得塞进离线 verify 链（分钟级，太慢）');
});
