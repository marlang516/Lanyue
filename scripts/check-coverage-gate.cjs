'use strict';

/**
 * 覆盖率基线防倒退门禁（FR-A3）
 *
 * 规则（PRD FR-A3）：
 *   1. 全仓 `src/**` 行覆盖率不得低于首测基线（基线实测后写入 coverage-baseline.json）；
 *   2. 核心纯逻辑模块（urlGuard / webdavGrants / dataMigration / crossSourceAggregate /
 *      ipcContract）行覆盖率 ≥ 90%；
 *   3. 任一阈值不达标 → 退出码非 0，并逐条列出低于阈值的文件。
 *
 * 为什么用内置 --experimental-test-coverage 而不是 c8/nyc：
 *   本仓零新增 devDependency 的纪律优先，Node 22 自带覆盖率输出足够；`--test-coverage-include=src/**`
 *   把统计面限制在仓库自身源码（不混入 test 文件、node_modules 与宿主环境文件），
 *   跨机器/跨 runner 口径一致。
 *
 * 为什么不在 `npm run verify` 里：
 *   覆盖率要跑一遍全量单测（分钟级），离线秒级 verify 链会因此变慢；
 *   它作为独立 CI job（.github/workflows/ci.yml 的 coverage-gate）运行，
 *   本地需要时 `npm run test:coverage:gate` 手动跑。
 *
 * 用法：
 *   node scripts/check-coverage-gate.cjs                # 自己跑全量单测+覆盖率并判定
 *   node scripts/check-coverage-gate.cjs --report f.txt # 只解析已有覆盖率报告（自测/复现）
 */

const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');
const { parseTap } = require('./ci-doctor.cjs');

const ROOT = path.resolve(__dirname, '..');
const BASELINE_FILE = path.join(__dirname, 'coverage-baseline.json');
/** 单测失败时的完整日志（`.artifacts/` 已在 .gitignore 里） */
const FAILURE_LOG = path.join(ROOT, '.artifacts', 'coverage-gate-failure.log');
const MAX_FAILURES_SHOWN = 5;

/** 与 package.json test:coverage 同口径的测试面（不进入 quarantine 豁免目录） */
const TEST_ARGS = [
  '--test',
  '--test-concurrency=4',
  '--experimental-test-coverage',
  '--test-coverage-include=src/**',
  'test/*.test.js',
  'test/!(quarantine)/**/*.test.js',
];

/**
 * 解析 Node 内置覆盖率报告表（形如 `#   urlGuard.js  | 96.99 | 84.40 | 97.50 | ...`）。
 * 只认带数值覆盖率的数据行与 `# all files` 汇总行；目录树辅助行忽略。
 * Node 24 的 spec 报告器把每行前缀写成 `ℹ `（Node 22 是 `# `），两种都要认，
 * 否则本机 Node 24 跑出来的报告会被判成「找不到覆盖率表」。
 * @param {string} text
 * @returns {{ overall: number|null, files: Record<string, number> }}
 */
function parseCoverageReport(text) {
  const src = String(text || '');
  const files = {};
  let overall = null;
  for (const rawLine of src.split(/\r?\n/)) {
    const prefix = /^\s*(?:#|ℹ)\s?/.exec(rawLine);
    if (!prefix) continue;
    const line = rawLine.slice(prefix[0].length).trim();
    const all = /^all files\s*\|\s*([\d.]+)\s*\|/.exec(line);
    if (all) {
      overall = Number(all[1]);
      continue;
    }
    // 文件名列只含基名（目录层级在单独行），故首列取到第一个 | 前的 token
    const m = /^([^\s|]+\.(?:js|mjs|cjs|ts))\s*\|\s*([\d.]+)\s*\|/.exec(line);
    if (m) files[m[1]] = Number(m[2]);
  }
  return { overall: Number.isFinite(overall) ? overall : null, files };
}

/**
 * 读取并校验基线配置（fail-closed：缺字段/空核心清单都视为配置坏掉）。
 * @param {string} [file]
 */
function readBaseline(file) {
  const target = file || BASELINE_FILE;
  const raw = JSON.parse(fs.readFileSync(target, 'utf8'));
  if (!raw || typeof raw !== 'object') throw new Error('coverage-baseline.json 不是对象');
  const overallLineMin = Number(raw.overallLineMin);
  const coreLineMin = Number(raw.coreLineMin);
  const coreFiles = Array.isArray(raw.coreFiles) ? raw.coreFiles.filter((x) => typeof x === 'string' && x) : [];
  if (!Number.isFinite(overallLineMin) || overallLineMin <= 0 || overallLineMin > 100) {
    throw new Error('coverage-baseline.json: overallLineMin 必须是 (0,100] 内的数字');
  }
  if (!Number.isFinite(coreLineMin) || coreLineMin <= 0 || coreLineMin > 100) {
    throw new Error('coverage-baseline.json: coreLineMin 必须是 (0,100] 内的数字');
  }
  if (!coreFiles.length) throw new Error('coverage-baseline.json: coreFiles 不能为空');
  return { overallLineMin, coreLineMin, coreFiles };
}

/**
 * 判定覆盖率是否达标（纯函数，供单测）。
 * @param {{ overall: number|null, files: Record<string, number> }} report
 * @param {{ overallLineMin: number, coreLineMin: number, coreFiles: string[] }} baseline
 * @returns {{ ok: boolean, errors: string[], overall: number|null, core: Array<{file:string,line:number|null,min:number,ok:boolean}> }}
 */
function evaluateCoverage(report, baseline) {
  const errors = [];
  const overall = report && Number.isFinite(report.overall) ? report.overall : null;
  if (overall === null) {
    errors.push('覆盖率输出里缺少 "# all files" 汇总行（覆盖率报告未生成？）');
  } else if (overall < baseline.overallLineMin) {
    errors.push(`全仓 src 行覆盖率 ${overall}% 低于基线 ${baseline.overallLineMin}%（基线防倒退：疑有未覆盖新增代码或删了测试）`);
  }

  const files = (report && report.files) || {};
  const core = [];
  for (const file of baseline.coreFiles) {
    const line = typeof files[file] === 'number' ? files[file] : null;
    if (line === null) {
      core.push({ file, line: null, min: baseline.coreLineMin, ok: false });
      errors.push(`核心模块 ${file} 未出现在覆盖率报告中（文件改名/被排除/未被执行？）`);
      continue;
    }
    const ok = line >= baseline.coreLineMin;
    core.push({ file, line, min: baseline.coreLineMin, ok });
    if (!ok) {
      errors.push(`核心模块 ${file} 行覆盖率 ${line}% 低于门槛 ${baseline.coreLineMin}%`);
    }
  }
  return { ok: errors.length === 0, errors, overall, core };
}

/**
 * 从单测输出里抽出失败用例摘要（用例名 + 首行错误）。
 * 兼容 TAP（CI 非 TTY 下 Node 默认）与 spec 报告器的 `✖ 用例名 (1.2ms)` 行；全绿时返回空数组。
 * @param {string} text
 * @returns {Array<{name: string, detail: string}>}
 */
function summarizeFailures(text) {
  const src = String(text || '');
  const out = [];
  for (const f of parseTap(src).failures) {
    const detail = String(f.error || '').split(/\r?\n/).map((l) => l.trim()).find(Boolean) || f.culprit || '';
    out.push({ name: f.name, detail: detail.slice(0, 160) });
  }
  if (out.length) return out;
  const lines = src.split(/\r?\n/);
  // spec 报告器把失败用例先混在进度里打一遍，再在 `✖ failing tests:` 段落里带堆栈重打一遍：
  // 优先读后者，并按用例名去重（进度里那遍后面跟的是 ℹ 汇总行，不是错误信息）。
  const failingStart = lines.findIndex((l) => /^\s*✖ failing tests:\s*$/.test(l));
  const seen = new Set();
  for (let i = failingStart >= 0 ? failingStart : 0; i < lines.length; i++) {
    // 只认带耗时后缀的用例行，避开 `✖ failing tests:` 这类标题行
    const m = /^\s*[✖✗]\s+(.+?)\s+\([\d.]+m?s\)\s*$/.exec(lines[i]);
    if (!m || seen.has(m[1])) continue;
    seen.add(m[1]);
    const next = (lines[i + 1] || '').trim();
    const isDetail = next && !/^(ℹ|at |✖)/.test(next);
    out.push({ name: m[1], detail: isDetail ? next.slice(0, 160) : '' });
  }
  return out;
}

/**
 * 失败摘要的收尾格式：最多列 MAX_FAILURES_SHOWN 条用例名与首行错误，其余指向完整日志。
 * 解析不到用例行时退回输出尾部 15 行（进程崩溃/超时也看得见）。
 * @param {string} text
 * @returns {string[]}
 */
function formatFailureSummary(text) {
  const failures = summarizeFailures(text);
  if (!failures.length) {
    return [
      '  输出里没解析到失败用例行（可能不是断言失败，而是进程崩溃/超时），输出尾部 15 行：',
      String(text || '').split(/\r?\n/).slice(-15).join('\n'),
    ];
  }
  const lines = ['  失败用例 ' + failures.length + ' 条'
    + (failures.length > MAX_FAILURES_SHOWN ? '（只列前 ' + MAX_FAILURES_SHOWN + ' 条）：' : '：')];
  for (const f of failures.slice(0, MAX_FAILURES_SHOWN)) {
    lines.push('  ✗ ' + f.name + (f.detail ? '\n      ' + f.detail : ''));
  }
  return lines;
}

/**
 * 把单测完整输出落到本地文件，控制台只留摘要（不刷屏）。
 * @param {string} output
 * @returns {string|null} 成功时的相对路径；写失败返回 null（不能盖住真正的失败原因）
 */
function writeFailureLog(output) {
  try {
    fs.mkdirSync(path.dirname(FAILURE_LOG), { recursive: true });
    fs.writeFileSync(FAILURE_LOG, String(output || ''), 'utf8');
    return path.relative(ROOT, FAILURE_LOG);
  } catch (e) {
    console.error('  （完整日志写入失败：' + (e && e.message ? e.message : e) + '）');
    return null;
  }
}

/**
 * 跑一遍全量单测并产出覆盖率文本（同步，输出可能很大，buffer 给到 64MiB）。
 * @returns {{ status: number|null, output: string }}
 */
function runCoverage() {
  const r = spawnSync(process.execPath, TEST_ARGS, {
    cwd: ROOT,
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
  });
  return {
    status: r.status,
    output: `${r.stdout || ''}${r.stderr || ''}`,
  };
}

/**
 * CLI 入口。
 * @param {string[]} argv
 * @returns {number} 退出码
 */
function main(argv) {
  let reportText;
  const idx = argv.indexOf('--report');
  if (idx >= 0) {
    const file = argv[idx + 1];
    if (!file) {
      console.error('✗ --report 缺文件路径');
      return 2;
    }
    reportText = fs.readFileSync(path.resolve(file), 'utf8');
  } else {
    console.log('[coverage-gate] 运行全量单测并收集 src/** 行覆盖率（分钟级）...');
    const r = runCoverage();
    if (r.status !== 0) {
      // 单测自己红了不是覆盖率问题：打印失败用例摘要，完整日志落盘供翻（覆盖率表在输出尾部，只截尾部只会看到它）
      console.error('✗ 单测运行失败（退出码 ' + r.status + '），覆盖率判定中止');
      for (const line of formatFailureSummary(r.output)) console.error(line);
      const logRel = writeFailureLog(r.output);
      if (logRel) console.error('  完整日志：' + logRel);
      return 1;
    }
    reportText = r.output;
  }

  let baseline;
  try {
    baseline = readBaseline();
  } catch (e) {
    console.error('✗ 基线配置无效：' + (e && e.message ? e.message : e));
    return 2;
  }
  const report = parseCoverageReport(reportText);
  if (report.overall === null && Object.keys(report.files).length === 0) {
    console.error('✗ 输出里找不到覆盖率报告表（--experimental-test-coverage 是否被关掉？）');
    return 1;
  }
  const v = evaluateCoverage(report, baseline);
  console.log(`[coverage-gate] 全仓 src 行覆盖率: ${v.overall === null ? '缺失' : v.overall + '%'}（基线下限 ${baseline.overallLineMin}%）`);
  for (const c of v.core) {
    console.log(`  ${c.ok ? 'PASS' : 'FAIL'} ${c.file}: ${c.line === null ? '缺失' : c.line + '%'}（门槛 ≥${c.min}%）`);
  }
  if (!v.ok) {
    console.error('✗ 覆盖率门禁未通过：');
    for (const e of v.errors) console.error('  - ' + e);
    return 1;
  }
  console.log('✓ 覆盖率基线门禁通过');
  return 0;
}

module.exports = {
  TEST_ARGS,
  BASELINE_FILE,
  FAILURE_LOG,
  summarizeFailures,
  formatFailureSummary,
  writeFailureLog,
  parseCoverageReport,
  readBaseline,
  evaluateCoverage,
  runCoverage,
  main,
};

if (require.main === module) process.exit(main(process.argv.slice(2)));
