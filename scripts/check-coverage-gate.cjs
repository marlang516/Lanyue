'use strict';

/**
 * 覆盖率基线防倒退门禁（FR-A3）
 *
 * 规则（PRD FR-A3）：
 *   1. 全仓 `src/**` 行覆盖率不得低于首测基线（基线实测后写入 coverage-baseline.json）；
 *   2. 核心纯逻辑模块行覆盖率 ≥ 90%：PRD FR-A3 点名的 urlGuard / webdavGrants /
 *      dataMigration / crossSourceAggregate / ipcContract，以及 P2-3 实测扩容的
 *      realpathContain / krcCodec / syncMerge / queueNav（均要求基名在 src 下唯一）；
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

const ROOT = path.resolve(__dirname, '..');
const BASELINE_FILE = path.join(__dirname, 'coverage-baseline.json');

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
 * 解析 Node 内置覆盖率报告表（Node 22 行首为 `#`，Node 24 TAP 输出为 `ℹ`，
 * 形如 `ℹ   urlGuard.js  | 96.99 | 84.40 | 97.50 | ...`）。
 * 只认带数值覆盖率的数据行与 `all files` 汇总行；目录树辅助行忽略。
 * @param {string} text
 * @returns {{ overall: number|null, files: Record<string, number> }}
 */
function parseCoverageReport(text) {
  const src = String(text || '');
  const files = {};
  let overall = null;
  for (const rawLine of src.split(/\r?\n/)) {
    // 真实 reporter 前缀：Node 22 = "# "，Node 24 = "ℹ "（统一剥掉一个前缀再 trim）
    const pref = /^(?:#|ℹ)\s?/.exec(rawLine);
    if (!pref) continue;
    const line = rawLine.slice(pref[0].length).trim();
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
    errors.push('覆盖率输出里缺少 "all files" 汇总行（覆盖率报告未生成？）');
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
 * 覆盖率子进程的 cwd：取项目根的真实路径。
 *
 * 实测 Node v24.15.0 + Windows：`--test-coverage-include` 的 glob 是对**真实路径**匹配的；
 * 当项目目录经过 junction/符号链接（例如 ~/.minimax → D:\Moved\...）时，以链接路径作
 * cwd 会让 `src/**` 匹配不到任何文件，报告退化成只有 `all files | 100.00` 的空表；
 * 解析成真实路径后再启动，Node 22/24 都能得到与基线同口径的结果。
 */
function resolveCoverageCwd() {
  try { return fs.realpathSync.native(ROOT); } catch (_e) { return ROOT; }
}

/**
 * 跑一遍全量单测并产出覆盖率文本（同步，输出可能很大，buffer 给到 64MiB）。
 * @returns {{ status: number|null, output: string }}
 */
function runCoverage() {
  const r = spawnSync(process.execPath, TEST_ARGS, {
    cwd: resolveCoverageCwd(),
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
      // 单测自己红了不是覆盖率问题：打印尾部便于定位（例如 429/超时/断言失败）
      console.error('✗ 单测运行失败（退出码 ' + r.status + '），覆盖率判定中止：');
      console.error(r.output.split(/\r?\n/).slice(-40).join('\n'));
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
  parseCoverageReport,
  readBaseline,
  evaluateCoverage,
  resolveCoverageCwd,
  runCoverage,
  main,
};

if (require.main === module) process.exit(main(process.argv.slice(2)));
