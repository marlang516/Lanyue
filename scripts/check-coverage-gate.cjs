'use strict';

/**
 * 覆盖率基线防倒退门禁（FR-A3）
 *
 * 规则（PRD FR-A3）：
 *   1. 全仓 `src/**` 行覆盖率不得低于首测基线（基线实测后写入 coverage-baseline.json）；
 *   2. 核心纯逻辑模块（urlGuard / webdavGrants / dataMigration / crossSourceAggregate /
 *      ipcContract）行覆盖率 ≥ 90%；
 *   3. 观察名单（watchFiles：player.ts / settings.ts / outputSync.ts 等大头模块）必须出现在
 *      报告里且不低于各自下限——大文件不能悄悄从报告里消失；
 *   4. 报告里出现的 src 文件数不得低于 minMeasuredFiles（整批测试没跑起来时不能假绿）；
 *   5. 任一阈值不达标 → 退出码非 0，并逐条列出低于阈值的文件。
 *
 * 统计口径（为什么数字是诚实的，以及它不衡量什么）：
 *   - 用 Node 内置 `--experimental-test-coverage` + `--test-coverage-include=src/**`，
 *     零新增 devDependency；覆盖对象是仓库自身源码，不混入 test、node_modules、宿主环境文件。
 *   - **子进程覆盖率由 Node 自己合并**：`node --test` 给每个测试子进程设 `NODE_V8_COVERAGE`，
 *     子进程再 `spawnSync` 出来的 runner 继承同一目录，测试结束时统一汇总。实测 Node 22.24 与
 *     Node 26.13：只跑 `test/player-gapless.test.js`（靠 spawnSync 起 runner）时报告里就有
 *     `src/renderer/app/stores/player.ts`。所以 16 个 `test/*.runner.js` 并不构成盲区
 *     （回归守卫见 test/coverage-gate.test.js 的「子进程 runner 覆盖率进报告」一条）。
 *   - **分母只包含被测试加载过的文件**：Node 内置覆盖率按已加载模块计分（Node 22 没有
 *     `--test-coverage-include-all`），从未被 `import`/`require` 的源文件既不在分子也不在分母。
 *     因此 77.97% 描述的是「被加载的 218 个文件」，不是全部 295 个 src 源文件：未加载的 31 个
 *     `.vue` 单文件组件（node --test 编译不了模板）与 46 个只在 Electron 主进程/独立窗口里
 *     跑的脚本（preload、tray、ipc 装配等）不计入。门禁每次运行都会打印这条账目
 *     （N / 总数、未加载按 .vue 与脚本分开计数），避免把 78% 误读成全仓覆盖率。
 *   - 文件身份按**报告里的目录树还原成仓库相对路径**（例如 src/main/ipc/prefs.js 与
 *     src/utils/prefs.js 不再被按基名合并），基线里的 coreFiles / watchFiles 都写全路径。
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

/** 计入「src 源文件」账目的文件：可执行源码与 .vue（.d.ts 只是类型声明，不算） */
const SOURCE_EXT = /\.(js|mjs|cjs|ts|vue)$/;
const CODE_FILE = /\.(js|mjs|cjs|ts|vue)$/;

/**
 * 解析 Node 内置覆盖率报告表（TAP 的 `#` 前缀与 spec reporter 的 `ℹ` 前缀都认）。
 * 表是带缩进的目录树：目录行只有缩进与名字，文件行第一列是 `名字 | 行% | 分支% | 函数% | 未覆盖行`。
 * 用缩进栈把文件还原成仓库相对路径（报告最顶层是 `src`）。
 * @param {string} text
 * @returns {{ overall: number|null, files: Record<string, number> }}
 */
function parseCoverageReport(text) {
  const src = String(text || '');
  const files = {};
  const stack = [];
  let overall = null;
  for (const rawLine of src.split(/\r?\n/)) {
    const prefix = /^\s*(?:#|ℹ)\s?/.exec(rawLine);
    if (!prefix) continue;
    const body = rawLine.slice(prefix[0].length);
    if (!body.includes('|')) continue;
    const cell = body.slice(0, body.indexOf('|'));
    const name = cell.trim();
    if (!name || name === 'file') continue;
    if (name === 'all files') {
      const m = /\|\s*([\d.]+)\s*\|/.exec(body);
      if (m) overall = Number(m[1]);
      continue;
    }
    const indent = cell.length - cell.trimStart().length;
    stack.length = indent;
    if (CODE_FILE.test(name)) {
      const rel = [...stack.slice(0, indent).filter(Boolean), name].join('/');
      const m = /\|\s*([\d.]+)\s*\|/.exec(body);
      if (m) files[rel] = Number(m[1]);
    } else {
      stack[indent] = name;
    }
  }
  return { overall: Number.isFinite(overall) ? overall : null, files };
}

/**
 * 列出 src 下计入统计账目的源文件（排除 .d.ts）。
 * @param {string} [root]
 * @returns {Array<{ rel: string, kind: 'vue'|'script' }>}
 */
function listSourceFiles(root) {
  const base = root || ROOT;
  const out = [];
  (function walk(dir) {
    for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
      const p = path.join(dir, ent.name);
      if (ent.isDirectory()) walk(p);
      else if (SOURCE_EXT.test(ent.name) && !/\.d\.ts$/.test(ent.name)) {
        out.push({
          rel: path.relative(base, p).split(path.sep).join('/'),
          kind: ent.name.endsWith('.vue') ? 'vue' : 'script',
        });
      }
    }
  })(path.join(base, 'src'));
  return out;
}

/**
 * 统计账目：报告里出现的文件 vs src 下全部源文件。
 * 未加载的文件不在 Node 内置覆盖率的分母里，必须显式报出来，避免把报告里那个百分比当成全仓百分比。
 * @param {Array<{ rel: string, kind: 'vue'|'script' }>} sourceFiles
 * @param {Record<string, number>} reportFiles
 */
function summarizeScope(sourceFiles, reportFiles) {
  const seen = reportFiles || {};
  const measured = [];
  const unloaded = [];
  for (const f of sourceFiles) {
    if (Object.prototype.hasOwnProperty.call(seen, f.rel)) measured.push(f);
    else unloaded.push(f);
  }
  return {
    total: sourceFiles.length,
    measured,
    unloaded,
    unloadedVue: unloaded.filter((f) => f.kind === 'vue'),
    unloadedScript: unloaded.filter((f) => f.kind !== 'vue'),
  };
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
  for (const f of coreFiles) {
    if (!f.includes('/')) throw new Error(`coverage-baseline.json: coreFiles 要写仓库相对路径（含目录），收到 ${f}`);
  }
  const watchFiles = {};
  const rawWatch = raw.watchFiles && typeof raw.watchFiles === 'object' ? raw.watchFiles : {};
  for (const [rel, cfg] of Object.entries(rawWatch)) {
    const lineMin = Number(cfg && cfg.lineMin);
    const measuredLine = Number(cfg && cfg.measuredLine);
    if (!rel.includes('/')) throw new Error(`coverage-baseline.json: watchFiles 要写仓库相对路径，收到 ${rel}`);
    if (!Number.isFinite(lineMin) || lineMin <= 0 || lineMin > 100) {
      throw new Error(`coverage-baseline.json: watchFiles.${rel}.lineMin 必须是 (0,100] 内的数字`);
    }
    if (!Number.isFinite(measuredLine) || measuredLine <= 0 || measuredLine > 100) {
      throw new Error(`coverage-baseline.json: watchFiles.${rel}.measuredLine 必须是 (0,100] 内的数字`);
    }
    if (lineMin > measuredLine) {
      throw new Error(`coverage-baseline.json: watchFiles.${rel}.lineMin ${lineMin}% 高于实测 ${measuredLine}%（否则首跑必红）`);
    }
    watchFiles[rel] = { lineMin, measuredLine };
  }
  const minMeasuredFiles = Number(raw.minMeasuredFiles);
  if (!Number.isFinite(minMeasuredFiles) || minMeasuredFiles <= 0) {
    throw new Error('coverage-baseline.json: minMeasuredFiles 必须是正整数');
  }
  return { overallLineMin, coreLineMin, coreFiles, watchFiles, minMeasuredFiles };
}

/**
 * 判定覆盖率是否达标（纯函数，供单测）。
 * @param {{ overall: number|null, files: Record<string, number> }} report
 * @param {{ overallLineMin: number, coreLineMin: number, coreFiles: string[], watchFiles?: Record<string, {lineMin:number}>, minMeasuredFiles?: number }} baseline
 * @param {{ measuredCount?: number }} [scope] 传入时校验报告里 src 文件数下限
 * @returns {{ ok: boolean, errors: string[], overall: number|null, core: Array<{file:string,line:number|null,min:number,ok:boolean}>, watch: Array<{file:string,line:number|null,min:number,ok:boolean}> }}
 */
function evaluateCoverage(report, baseline, scope) {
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

  const watch = [];
  for (const [file, cfg] of Object.entries(baseline.watchFiles || {})) {
    const line = typeof files[file] === 'number' ? files[file] : null;
    if (line === null) {
      watch.push({ file, line: null, min: cfg.lineMin, ok: false });
      errors.push(`观察名单 ${file} 未出现在覆盖率报告中（大文件不能静默从统计里消失）`);
      continue;
    }
    const ok = line >= cfg.lineMin;
    watch.push({ file, line, min: cfg.lineMin, ok });
    if (!ok) {
      errors.push(`观察名单 ${file} 行覆盖率 ${line}% 低于下限 ${cfg.lineMin}%`);
    }
  }

  if (scope && Number.isFinite(scope.measuredCount) && Number.isFinite(baseline.minMeasuredFiles)) {
    if (scope.measuredCount < baseline.minMeasuredFiles) {
      errors.push(`报告里的 src 文件只有 ${scope.measuredCount} 个，低于下限 ${baseline.minMeasuredFiles}（大批测试没跑起来？）`);
    }
  }
  return { ok: errors.length === 0, errors, overall, core, watch };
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
  let sourceFiles;
  const idx = argv.indexOf('--report');
  if (idx >= 0) {
    const file = argv[idx + 1];
    if (!file) {
      console.error('✗ --report 缺文件路径');
      return 2;
    }
    reportText = fs.readFileSync(path.resolve(file), 'utf8');
    sourceFiles = listSourceFiles(ROOT);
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
    sourceFiles = listSourceFiles(ROOT);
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
  const scope = summarizeScope(sourceFiles, report.files);
  const v = evaluateCoverage(report, baseline, { measuredCount: scope.measured.length });
  console.log(`[coverage-gate] 全仓 src 行覆盖率: ${v.overall === null ? '缺失' : v.overall + '%'}（基线下限 ${baseline.overallLineMin}%）`);
  console.log(`[coverage-gate] 口径: 报告内 ${scope.measured.length}/${scope.total} 个 src 源文件（${v.overall === null ? '缺失' : v.overall + '%'} 只衡量这 ${scope.measured.length} 个；` +
    `未加载 ${scope.unloaded.length} 个 = ${scope.unloadedVue.length} 个 .vue + ${scope.unloadedScript.length} 个只在 Electron 主进程/独立窗口里跑的脚本，两边都不进分母）`);
  for (const c of v.core) {
    console.log(`  ${c.ok ? 'PASS' : 'FAIL'} ${c.file}: ${c.line === null ? '缺失' : c.line + '%'}（门槛 ≥${c.min}%）`);
  }
  for (const c of v.watch) {
    console.log(`  ${c.ok ? 'PASS' : 'FAIL'} ${c.file}: ${c.line === null ? '缺失' : c.line + '%'}（观察名单下限 ≥${c.min}%）`);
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
  listSourceFiles,
  summarizeScope,
  readBaseline,
  evaluateCoverage,
  runCoverage,
  main,
};

if (require.main === module) process.exit(main(process.argv.slice(2)));
