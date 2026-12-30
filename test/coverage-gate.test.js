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
  resolveCoverageCwd,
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

// Node v24.15.0 真实 reporter 输出形态（行首为 "ℹ "；目录树为逐级缩进的绝对路径）
const SAMPLE_NODE24 = `
ℹ start of coverage report
ℹ ------------------------------------------------------------------------------------------------
ℹ file                                            | line % | branch % | funcs % | uncovered lines
ℹ ------------------------------------------------------------------------------------------------
ℹ D:                                              |
ℹ  Moved                                          |
ℹ   DevData                                       |
ℹ    .minimax                                     |
ℹ     sessions                                    |
ℹ      mvs_6da4510061304d639ee723ac4dac09a5       |
ℹ       workspace                                 |
ℹ        lanyue-src                               |
ℹ         Lanyue-main                             |
ℹ          src                                    |
ℹ           utils                                 |
ℹ            naming.js                            |  98.25 |    79.07 |   95.24 | 273-275 319-321
ℹ          test                                   |
ℹ           naming.test.js                        | 100.00 |   100.00 |  100.00 |
ℹ ------------------------------------------------------------------------------------------------
ℹ all files                                       |  99.00 |    84.62 |   97.96 |
ℹ ------------------------------------------------------------------------------------------------
ℹ end of coverage report
`;

test('parseCoverageReport：解析 Node 24 真实 ℹ 前缀报告（目录树行忽略、文件与汇总准确）', () => {
  const r = parseCoverageReport(SAMPLE_NODE24);
  assert.equal(r.overall, 99);
  assert.equal(r.files['naming.js'], 98.25);
  assert.equal(r.files['naming.test.js'], 100);
  assert.ok(!('D:' in r.files) && !('src' in r.files) && !('utils' in r.files), '目录辅助行不许当成文件覆盖率');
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
  assert.ok(v2.errors.some((e) => /缺少 "all files" 汇总行/.test(e)));
});

test('基线配置与实际仓库对齐：核心模块在 src 下唯一落点、门槛=90、基线不高于实测值', () => {
  const b = readBaseline();
  assert.equal(b.coreLineMin, 90, 'FR-A3 要求核心纯逻辑模块行覆盖率 ≥90%');
  const prdFive = ['crossSourceAggregate.js', 'dataMigration.js', 'ipcContract.js', 'urlGuard.js', 'webdavGrants.js'];
  for (const name of prdFive) {
    assert.ok(b.coreFiles.includes(name), `核心清单不得移除 PRD FR-A3 点名的 ${name}`);
  }
  assert.deepEqual(
    [...b.coreFiles].sort(),
    [
      'crossSourceAggregate.js', 'dataMigration.js', 'ipcContract.js', 'krcCodec.js',
      'queueNav.ts', 'realpathContain.js', 'syncMerge.js', 'urlGuard.js', 'webdavGrants.js',
    ],
    '核心清单 = PRD FR-A3 五个模块 + P2-3 实测扩容的四个纯逻辑模块（实测均 ≥99%）',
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

test('真实 reporter 输出：当前 Node 的报告能被解析，且真实路径 cwd 下 include=src/** 生效', () => {
  const { spawnSync } = require('node:child_process');
  const cwd = resolveCoverageCwd();
  assert.equal(cwd, fs.realpathSync.native(ROOT), 'resolveCoverageCwd 必须返回项目根真实路径');
  // 父级 node --test 会给测试文件注入 NODE_TEST_CONTEXT=child-v8；若子进程继承它，
  // Node 24 会把嵌套的 --test 判成递归调用并跳过所有测试文件（只打印 Warning）。
  // 这里要独立跑一次真实 reporter，必须还原成干净的运行环境。
  const env = { ...process.env };
  delete env.NODE_TEST_CONTEXT;
  const r = spawnSync(process.execPath, [
    '--test', '--test-concurrency=2', '--experimental-test-coverage',
    '--test-coverage-include=src/**', 'test/naming.test.js',
  ], { cwd, env, encoding: 'utf8', timeout: 60000, maxBuffer: 32 * 1024 * 1024 });
  const out = `${r.stdout || ''}${r.stderr || ''}`;
  assert.equal(r.status, 0, `子进程失败：${out.slice(-500)}`);
  const report = parseCoverageReport(out);
  assert.ok(Number.isFinite(report.overall), `真实报告未解析出 all files 汇总行：${out.slice(-500)}`);
  assert.ok(typeof report.files['naming.js'] === 'number', '真实报告未解析出 naming.js（include 在当前 Node/路径下可能失效）');
  assert.equal(typeof report.files['naming.test.js'], 'undefined', 'include=src/** 时不应统计测试文件');
});

test('接线守卫：CI 独立 job 跑覆盖率门禁，且不拖慢离线 verify 链', () => {
  const ci = read('.github/workflows/ci.yml').replace(/\r\n/g, '\n');
  assert.match(ci, /^ {2}coverage-gate:\s*$/m, 'ci.yml 缺少独立的 coverage-gate job');
  const jobStart = ci.indexOf('  coverage-gate:');
  const nextJob = ci.indexOf('\n  build-smoke:', jobStart);
  const job = ci.slice(jobStart, nextJob > jobStart ? nextJob : undefined);
  assert.match(job, /npm run test:coverage:gate/, 'coverage-gate job 必须执行覆盖率门禁脚本');
  assert.match(job, /runs-on: windows-latest/, '覆盖率门禁应与单测同平台（Windows）以保持口径一致');

  const scripts = JSON.parse(read('package.json')).scripts;
  assert.equal(scripts['test:coverage:gate'], 'node scripts/check-coverage-gate.cjs');
  assert.ok(!/coverage/.test(scripts.verify || ''), '覆盖率门禁不得塞进离线 verify 链（分钟级，太慢）');
});
