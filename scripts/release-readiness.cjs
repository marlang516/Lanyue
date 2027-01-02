'use strict';

/**
 * G-P3 发布就绪判据 / beta 灰度巡检（PRD Phase 3 运营收尾）
 *
 * 把「可对外宣称工业级」的判定线从口号变成可执行、可注入、可留档的判据：
 *   1. beta 灰度 ≥48h → 观察期内 0 个 P0/P1、0 起回滚 → 才允许晋升 stable；
 *   2. 近 30 次 CI 运行 flaky 洗绿率 < 5%（重跑仅失败文件且有计数，由接线守卫钉住）；
 *   3. 发版前 quarantine 巡检自动化提醒（隔离用例为空也要提醒，不产生门禁盲区）；
 *   4. 连续 2 个正式版本走通上述节奏 + 成熟度矩阵复评（人工登记，未登记一律 PENDING，不虚报）。
 *
 * 设计纪律（与仓库既有门禁一致）：
 *   - 纯函数判定 + 注入式时钟/数据，单测不出网、不 sleep；
 *   - fail-closed：数据缺失、样本不足、接线被拆，一律不算通过；
 *   - `--scope beta` 只看可自动化的前三项，用来单独回答「本版 beta 灰度能否晋升」；
 *   - 默认退出码 1 表示「闸门未放行」（不是脚本坏了），`--advisory` 用于定时巡检只留报告不红灯。
 *
 * 用法：
 *   node scripts/release-readiness.cjs --online                     # 用 gh 拉真实 GitHub 数据
 *   node scripts/release-readiness.cjs --data snapshot.json --at 2026-12-28T08:00:00Z
 *   node scripts/release-readiness.cjs --online --scope beta --json --out report.json
 */

const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');

const ROOT = path.resolve(__dirname, '..');
const LEDGER_FILE = path.join(ROOT, 'docs', 'process', 'RELEASE-LEDGER.json');
const CI_WORKFLOW = path.join(ROOT, '.github', 'workflows', 'ci.yml');
const READINESS_WORKFLOW = path.join(ROOT, '.github', 'workflows', 'release-readiness.yml');
const QUARANTINE_DIR = path.join(ROOT, 'test', 'quarantine');

const REPO = 'marlang516/Lanyue';
const CI_WORKFLOW_ID = 'ci.yml';
const OBSERVATION_HOURS = 48;
const FLAKY_MAX_RATE = 0.05;
const CI_SAMPLE_SIZE = 30;
const PATROL_MAX_DAYS = 90;
const PROMOTION_STREAK = 2;
const MATURITY_MIN_M4 = 8;
const SHORTBOARD_DIMS = ['分支门禁', 'UI E2E', '发布信任', '数据迁移', '诊断闭环'];
const P0P1_LABEL = /(^|[:：/\s-])(p0|p1)(\b|$)/i;
const P0P1_TITLE = /\[(p0|p1)\]|^(p0|p1)[:：\s]/i;

/** @param {unknown} v @returns {number|null} */
function toTime(v) {
  if (typeof v === 'number') return Number.isFinite(v) ? v : null;
  if (typeof v !== 'string') return null;
  const t = Date.parse(v);
  return Number.isFinite(t) ? t : null;
}

/** @param {number|string} from @param {number|string} to @returns {number|null} */
function hoursBetween(from, to) {
  const a = toTime(from);
  const b = toTime(to);
  if (a === null || b === null) return null;
  return (b - a) / 3600000;
}

/**
 * P0/P1 判定：标签名或标题前缀；只认明确的严重度标记，不做语义猜测。
 * @param {{title?: string, labels?: Array<string|{name?: string}>}} issue
 * @returns {boolean}
 */
function isP0P1(issue) {
  const labels = Array.isArray(issue && issue.labels) ? issue.labels : [];
  for (const l of labels) {
    const name = typeof l === 'string' ? l : (l && l.name);
    if (typeof name === 'string' && P0P1_LABEL.test(name.trim())) return true;
  }
  return typeof (issue && issue.title) === 'string' && P0P1_TITLE.test(issue.title.trim());
}

/**
 * beta 灰度窗口判定（判据 1 的可自动化部分）。
 * @param {{beta?: {tag_name?: string, published_at?: string}, now: number|string, issues?: any[], rollbacks?: any[]}} input
 */
function evaluateBetaWindow(input) {
  const { beta, now, issues, rollbacks } = input || {};
  const errors = [];
  const tag = beta && typeof beta.tag_name === 'string' ? beta.tag_name : null;
  const publishedAt = beta && beta.published_at;
  const hours = hoursBetween(publishedAt, now);
  const observedIssues = (Array.isArray(issues) ? issues : []).filter(
    (i) => i && !i.pull_request && isP0P1(i),
  );
  const observedRollbacks = Array.isArray(rollbacks) ? rollbacks : [];

  if (!tag || hours === null) {
    errors.push('缺少 beta Release 的 tag_name / published_at（无法核算观察窗口）');
  } else {
    if (hours < 0) errors.push(`beta 发布时间晚于评估时刻（${hours.toFixed(2)}h），数据不可信`);
    else if (hours < OBSERVATION_HOURS) {
      errors.push(`${tag} 灰度观察 ${hours.toFixed(2)}h < ${OBSERVATION_HOURS}h（还差 ${(OBSERVATION_HOURS - hours).toFixed(2)}h）`);
    }
  }
  if (observedIssues.length) {
    errors.push(`观察期内有 ${observedIssues.length} 条 P0/P1 反馈：${observedIssues.map((i) => `#${i.number || '?'}`).join(', ')}`);
  }
  if (observedRollbacks.length) errors.push(`观察期内有 ${observedRollbacks.length} 起回滚/撤回`);
  return {
    status: errors.length ? 'BLOCKED' : 'PASS',
    tag,
    hours,
    remainingHours: hours === null || hours >= OBSERVATION_HOURS ? 0 : OBSERVATION_HOURS - hours,
    p0p1: observedIssues.map((i) => ({ number: i.number || null, title: i.title || '' })),
    rollbacks: observedRollbacks.length,
    errors,
  };
}

/**
 * 近 30 次 CI 运行 flaky 洗绿率（判据 2，2026-12-28 经主理人拍板修订口径）。
 *
 * PRD 原意是消除「CI 单测 3 次自动重试静默洗绿且无计数」，如今 ci.yml 已有
 * attempt-N.tap.txt 逐轮落盘 + ci-doctor 归因与计数（接线守卫钉住）。run 级
 * `gh run rerun --failed` 是人工显式重跑、有留痕，与静默洗绿性质不同，故：
 *   - 已在台账 `manualReruns` 登记理由的 run 不计入 flaky 洗绿率，但**必在报告中逐条披露**；
 *   - 任何 run_attempt > 1 却未登记的 run 一律按洗绿计入（fail-closed，防静默豁免）；
 *   - 少于 30 次已完成样本不判绿。
 * @param {Array<{id?: number, run_attempt?: number, conclusion?: string|null, status?: string}>} runs
 * @param {{wiringOk?: boolean, wiringErrors?: string[], manualRerunIds?: number[]}} [wiring]
 */
function evaluateFlakyRate(runs, wiring) {
  // GitHub 的 runs 列表会含进行中的 run（发版/合并后尤其常见）。它们没有结论，
  // 既不能算洗绿也不能算绿本身；口径取「最近 30 次已完成运行」，不足 30 次不判绿。
  const raw = Array.isArray(runs) ? runs : [];
  const completed = raw.filter((r) => r && (!r.status || r.status === 'completed'));
  const list = completed.slice(0, CI_SAMPLE_SIZE);
  const manualIds = new Set((wiring && Array.isArray(wiring.manualRerunIds) ? wiring.manualRerunIds : [])
    .map((x) => Number(x)).filter(Number.isFinite));
  const errors = [];
  if (list.length < CI_SAMPLE_SIZE) {
    errors.push(`CI 已完成样本仅 ${list.length} 次，不足近 ${CI_SAMPLE_SIZE} 次（不足以判定洗绿率）`);
  }
  const reruns = list.filter((r) => r && Number(r.run_attempt) > 1);
  const manualReruns = reruns.filter((r) => manualIds.has(Number(r.id)));
  const washed = reruns.filter((r) => !manualIds.has(Number(r.id)) && r.conclusion === 'success');
  const rate = list.length ? washed.length / list.length : null;
  if (rate !== null && !(rate < FLAKY_MAX_RATE)) {
    errors.push(`flaky 洗绿率 ${(rate * 100).toFixed(2)}% ≥ ${(FLAKY_MAX_RATE * 100).toFixed(0)}%`);
  }
  if (wiring && wiring.wiringOk === false) {
    for (const e of wiring.wiringErrors || []) errors.push(e);
  }
  return {
    status: errors.length ? 'BLOCKED' : 'PASS',
    sample: list.length,
    washed: washed.map((r) => r.id),
    manualReruns: manualReruns.map((r) => r.id),
    rate,
    errors,
  };
}

/**
 * 发版前 quarantine 巡检（Phase 3 运营项）。
 * 目录为空是「无隔离用例」，仍需打印提醒；非空则要求最近一次巡检 ≤90 天且结果通过。
 * @param {{files?: string[], lastPatrolAt?: string|null, lastPatrolOk?: boolean, now: number|string}} input
 */
function evaluateQuarantine(input) {
  const { files, lastPatrolAt, lastPatrolOk, now } = input || {};
  const list = Array.isArray(files) ? files.filter((f) => /\.(test|quarantine)\.(js|cjs|mjs)$/.test(f)) : [];
  const errors = [];
  let status = 'PASS';
  let detail = '无隔离用例（发版前仍执行 node --test "test/quarantine/*.test.js" 确认）';
  if (list.length) {
    const days = lastPatrolAt ? (hoursBetween(lastPatrolAt, now) || 0) / 24 : null;
    if (days === null) {
      status = 'BLOCKED';
      errors.push(`存在 ${list.length} 条隔离用例但无巡检登记（lastPatrolAt 缺失）`);
      detail = `${list.length} 条隔离用例待巡检`;
    } else if (days > PATROL_MAX_DAYS || lastPatrolOk !== true) {
      status = 'BLOCKED';
      errors.push(`隔离用例最近巡检 ${days.toFixed(1)} 天前 / 结果未通过（上限 ${PATROL_MAX_DAYS} 天）`);
      detail = `${list.length} 条隔离用例巡检过期或失败`;
    } else {
      detail = `${list.length} 条隔离用例，最近巡检 ${days.toFixed(1)} 天前且通过`;
    }
  }
  return { status, files: list, detail, errors };
}

/**
 * 连续 N 个正式版本走通「beta≥48h → 无 P0 回滚 → stable」（判据 1 的整体部分）。
 * @param {{entries?: Array<any>}|null} ledger
 */
function evaluatePromotionStreak(ledger) {
  const entries = (ledger && Array.isArray(ledger.entries) ? ledger.entries : []).slice(-PROMOTION_STREAK);
  /** @param {any} e */
  const qualified = (e) => e && e.outcome === 'promoted'
    && Number(e.observedHours) >= OBSERVATION_HOURS
    && Number(e.p0p1Count) === 0
    && Number(e.rollbackCount) === 0
    && Boolean(e.betaTag) && Boolean(e.stablePublishedAt);
  const okCount = entries.filter(qualified).length;
  const done = entries.length === PROMOTION_STREAK && okCount === PROMOTION_STREAK;
  return {
    status: done ? 'PASS' : 'PENDING',
    need: PROMOTION_STREAK,
    qualified: okCount,
    versions: entries.map((e) => e && e.version),
    errors: done ? [] : [`连续 ${PROMOTION_STREAK} 个正式版走通灰度节奏：台账仅 ${okCount}/${PROMOTION_STREAK} 条合格`],
  };
}

/**
 * 成熟度矩阵复评（判据 4）：≥8 维 M4、其余不低于 M3、五块短板全部 M4。
 * @param {{reviewedAt?: string, dimensions?: Array<{name: string, level: string}>}|null} review
 */
function evaluateMaturity(review) {
  const dims = review && Array.isArray(review.dimensions) ? review.dimensions : [];
  const errors = [];
  if (!review || !review.reviewedAt || !dims.length) {
    return { status: 'PENDING', m4: 0, errors: ['成熟度矩阵尚未复评登记（不得据此宣称 M4）'] };
  }
  const level = (name) => {
    const d = dims.find((x) => x && x.name === name);
    return d ? String(d.level) : null;
  };
  const m4 = dims.filter((d) => d && d.level === 'M4').length;
  if (dims.length !== 10) errors.push(`登记维度 ${dims.length} 个，应为 10 个`);
  if (m4 < MATURITY_MIN_M4) errors.push(`仅 ${m4} 维达到 M4（需 ≥${MATURITY_MIN_M4}）`);
  for (const d of dims) {
    if (d && !['M3', 'M4'].includes(String(d.level))) errors.push(`${d.name} 等级 ${d.level} 低于 M3`);
  }
  for (const name of SHORTBOARD_DIMS) {
    if (level(name) !== 'M4') errors.push(`短板「${name}」未达 M4（当前 ${level(name) || '未登记'}）`);
  }
  return { status: errors.length ? 'BLOCKED' : 'PASS', m4, errors };
}

/**
 * 接线守卫：钉住「重跑仅失败文件且有计数」与「巡检自动化」两处实现，防止判据空转。
 * @returns {{wiringOk: boolean, wiringErrors: string[]}}
 */
/** 把 workflow 引用的同仓 composite action 正文一起读出来（步骤体住在 action 里） */
function readWorkflowWithLocalActions(workflowPath) {
  const text = fs.readFileSync(workflowPath, 'utf8');
  const parts = [text];
  for (const m of text.matchAll(/uses:\s*\.\/(\.github\/[^\s]+)/g)) {
    let actionPath = path.join(ROOT, m[1]);
    if (fs.existsSync(actionPath) && fs.statSync(actionPath).isDirectory()) {
      actionPath = path.join(actionPath, 'action.yml');
    }
    if (fs.existsSync(actionPath)) parts.push(fs.readFileSync(actionPath, 'utf8'));
  }
  return parts.join('\n');
}

function checkWiring() {
  const wiringErrors = [];
  const ci = fs.existsSync(CI_WORKFLOW) ? readWorkflowWithLocalActions(CI_WORKFLOW) : '';
  if (!ci) wiringErrors.push('缺少 .github/workflows/ci.yml');
  else {
    if (!/attempt-\$i\.tap\.txt/.test(ci)) wiringErrors.push('ci.yml 缺逐轮 TAP 落盘（无法证明重跑有计数）');
    if (!/ci-doctor\.cjs/.test(ci)) wiringErrors.push('ci.yml 缺 ci-doctor 失败归因/自检');
    if (!/for\s*\(\$i\s*=\s*1;\s*\$i\s*-le\s*3/.test(ci)) wiringErrors.push('ci.yml 缺 3 次重跑上限');
  }
  if (!fs.existsSync(READINESS_WORKFLOW)) wiringErrors.push('缺少 release-readiness.yml 巡检工作流');
  else {
    const wf = fs.readFileSync(READINESS_WORKFLOW, 'utf8');
    if (!/ops:readiness/.test(wf)) wiringErrors.push('巡检工作流未调用 ops:readiness');
    if (!/test\/quarantine/.test(wf)) wiringErrors.push('巡检工作流未覆盖 quarantine 巡检命令');
  }
  if (!fs.existsSync(path.join(QUARANTINE_DIR, 'README.md'))) wiringErrors.push('隔离区登记表 README.md 缺失');
  return { wiringOk: wiringErrors.length === 0, wiringErrors };
}

/**
 * 汇总所有判据。
 * @param {any} snapshot
 * @param {{scope?: string, now?: number|string}} [opts]
 */
function evaluate(snapshot, opts) {
  const scope = (opts && opts.scope) || 'all';
  const now = (opts && opts.now) || Date.now();
  const wiring = checkWiring();
  const beta = evaluateBetaWindow({ beta: snapshot && snapshot.beta, now, issues: snapshot && snapshot.issues, rollbacks: snapshot && snapshot.rollbacks });
  const manualRerunIds = []
    .concat(snapshot && snapshot.ledger && Array.isArray(snapshot.ledger.manualReruns)
      ? snapshot.ledger.manualReruns.map((x) => x && x.run_id) : [])
    .concat(snapshot && Array.isArray(snapshot.manualRerunIds) ? snapshot.manualRerunIds : []);
  const flaky = evaluateFlakyRate(snapshot && snapshot.runs, { ...wiring, manualRerunIds });
  const quarantine = evaluateQuarantine({
    files: snapshot && snapshot.quarantine && snapshot.quarantine.files,
    lastPatrolAt: snapshot && snapshot.quarantine && snapshot.quarantine.lastPatrolAt,
    lastPatrolOk: snapshot && snapshot.quarantine && snapshot.quarantine.lastPatrolOk,
    now,
  });
  const gates = [
    { id: 'beta-window', label: `beta 灰度 ≥${OBSERVATION_HOURS}h / 无 P0·P1 / 无回滚`, ...beta },
    { id: 'ci-flaky', label: `近 ${CI_SAMPLE_SIZE} 次 CI flaky 洗绿率 < ${FLAKY_MAX_RATE * 100}%`, ...flaky },
    { id: 'quarantine', label: '发版前 quarantine 巡检', ...quarantine },
  ];
  let verdict;
  if (scope === 'all') {
    const streak = evaluatePromotionStreak((snapshot && snapshot.ledger) || readLedger());
    const maturity = evaluateMaturity(snapshot && snapshot.maturity);
    gates.push({ id: 'promotion-streak', label: `连续 ${PROMOTION_STREAK} 个正式版走通灰度节奏`, ...streak });
    gates.push({ id: 'maturity', label: '成熟度矩阵复评 ≥8 维 M4 且五块短板全 M4', ...maturity });
  }
  const blocked = gates.filter((g) => g.status === 'BLOCKED');
  const pending = gates.filter((g) => g.status === 'PENDING');
  if (blocked.length) verdict = 'BLOCKED';
  else if (pending.length) verdict = 'PENDING';
  else verdict = 'READY';
  return {
    at: new Date(toTime(now) || Date.now()).toISOString(),
    scope,
    verdict,
    gates,
    wiring,
    promotion: verdict === 'READY'
      ? '可晋升 stable'
      : (blocked.length
        ? '闸门未放行：不得晋升 stable'
        : (gates.some((g) => g.id === 'promotion-streak' && g.status === 'PENDING')
          ? '本版已晋升；连续 2 个正式版未补齐，G-P3 整体待达成'
          : '待人工复评登记')),
  };
}

/** @returns {any} */
function readLedger() {
  try {
    return JSON.parse(fs.readFileSync(LEDGER_FILE, 'utf8'));
  } catch (e) {
    return { entries: [] };
  }
}

/** 用 gh CLI 拉真实数据；任何一步失败都抛错（环境错误 exit 2，不伪装成判据红）。 */
function fetchOnline() {
  /** @param {string[]} args */
  const api = (args) => {
    const r = spawnSync('gh', ['api', ...args], { cwd: ROOT, encoding: 'utf8', maxBuffer: 16 * 1024 * 1024, timeout: 60000 });
    if (r.error) throw new Error(`gh api 调用失败：${r.error.message}`);
    if (r.status !== 0) throw new Error(`gh api ${args[0]} 退出码 ${r.status}：${String(r.stderr || '').trim().slice(0, 300)}`);
    return JSON.parse(r.stdout);
  };
  const releases = api([`repos/${REPO}/releases?per_page=${CI_SAMPLE_SIZE}`]);
  const beta = (releases || []).find((r) => r && r.prerelease && !r.draft && r.published_at) || null;
  const latestStable = (releases || []).find((r) => r && !r.prerelease && !r.draft) || null;
  const since = beta ? beta.published_at : new Date(Date.now() - 30 * 86400000).toISOString();
  const issues = api([`repos/${REPO}/issues?state=all&since=${encodeURIComponent(since)}&per_page=100`]);
  const runsResp = api([`repos/${REPO}/actions/workflows/${CI_WORKFLOW_ID}/runs?per_page=60`]);
  const quarantineFiles = fs.existsSync(QUARANTINE_DIR)
    ? fs.readdirSync(QUARANTINE_DIR).filter((f) => /\.(test|quarantine)\.(js|cjs|mjs)$/.test(f))
    : [];
  return {
    repo: REPO,
    beta: beta && { tag_name: beta.tag_name, published_at: beta.published_at },
    latestStable: latestStable && { tag_name: latestStable.tag_name, published_at: latestStable.published_at },
    issues: Array.isArray(issues) ? issues.map((i) => ({
      number: i.number, title: i.title, state: i.state, created_at: i.created_at,
      labels: Array.isArray(i.labels) ? i.labels.map((l) => (typeof l === 'string' ? l : l && l.name)) : [],
      pull_request: Boolean(i.pull_request),
    })) : [],
    rollbacks: readLedger().entries
      .filter((e) => e && e.outcome === 'rolled_back' && e.at && (!beta || e.at >= beta.published_at))
      .map((e) => ({ at: e.at, reason: e.reason || '' })),
    runs: Array.isArray(runsResp && runsResp.workflow_runs) ? runsResp.workflow_runs.map((r) => ({
      id: r.id, run_attempt: r.run_attempt, conclusion: r.conclusion, status: r.status, created_at: r.created_at,
    })) : [],
    quarantine: { files: quarantineFiles, lastPatrolAt: readLedger().quarantinePatrol && readLedger().quarantinePatrol.at, lastPatrolOk: readLedger().quarantinePatrol && readLedger().quarantinePatrol.ok },
    ledger: readLedger(),
    maturity: readLedger().maturityReview || null,
  };
}

/** @param {any} report @returns {string} */
function formatReport(report) {
  const lines = [];
  lines.push(`[release-readiness] 评估时刻 ${report.at} · 范围 ${report.scope}`);
  lines.push('  G-P3 发布就绪判据');
  for (const g of report.gates) {
    const mark = g.status === 'PASS' ? 'PASS   ' : g.status === 'BLOCKED' ? 'BLOCKED' : 'PENDING ';
    let detail = '';
    if (g.id === 'beta-window') detail = g.hours === null ? '观察窗口数据缺失' : `${g.tag || '?'} 观察 ${g.hours.toFixed(2)}h / ≥${OBSERVATION_HOURS}h，P0/P1 ${g.p0p1.length} 条，回滚 ${g.rollbacks} 起`;
    else if (g.id === 'ci-flaky') {
      detail = `${g.washed.length}/${g.sample} 次靠重跑转绿 = ${g.rate === null ? 'N/A' : (g.rate * 100).toFixed(2) + '%'}（上限 <${(FLAKY_MAX_RATE * 100).toFixed(0)}%）`;
      if (g.manualReruns && g.manualReruns.length) {
        detail += `；另披露人工登记重跑 ${g.manualReruns.length} 次（run ${g.manualReruns.join(', ')}，见台账 manualReruns）`;
      }
    }
    else if (g.id === 'quarantine') detail = g.detail;
    else if (g.id === 'promotion-streak') detail = `${g.qualified}/${g.need} 条合格 · ${g.versions.join(', ') || '台账为空'}`;
    else if (g.id === 'maturity') detail = `${g.m4}/10 维 M4`;
    lines.push(`  [${mark}] ${g.label}`);
    lines.push(`           ${detail}`);
    for (const e of g.errors) lines.push(`           - ${e}`);
  }
  lines.push(`  结论：${report.verdict} — ${report.promotion}`);
  return lines.join('\n');
}

/**
 * CLI 入口。
 * @param {string[]} argv
 * @returns {number}
 */
function main(argv) {
  const arg = (name) => {
    const i = argv.indexOf(name);
    return i >= 0 ? argv[i + 1] : undefined;
  };
  const scope = arg('--scope') || 'all';
  if (!['beta', 'all'].includes(scope)) {
    console.error('✗ --scope 只接受 beta | all');
    return 2;
  }
  const now = arg('--at') || Date.now();
  if (toTime(now) === null) {
    console.error('✗ --at 需为可解析的 ISO 时间');
    return 2;
  }
  let snapshot;
  try {
    if (argv.includes('--online')) snapshot = fetchOnline();
    else if (arg('--data')) snapshot = JSON.parse(fs.readFileSync(path.resolve(arg('--data')), 'utf8'));
    else snapshot = { ledger: readLedger(), quarantine: { files: [] } };
  } catch (e) {
    console.error('✗ 取数失败（环境/参数错误，不是判据结论）：' + (e && e.message ? e.message : e));
    return 2;
  }
  if (!argv.includes('--online') && !arg('--data')) {
    console.log('[release-readiness] 未指定 --online / --data：仅做离线 fail-closed 判定（缺 CI/Release 数据）。');
  }
  const report = evaluate(snapshot, { scope, now });
  if (argv.includes('--json')) console.log(JSON.stringify(report, null, 2));
  else console.log(formatReport(report));
  const out = arg('--out');
  if (out) fs.writeFileSync(path.resolve(out), JSON.stringify(report, null, 2) + '\n');
  if (argv.includes('--advisory')) return 0;
  return report.verdict === 'READY' ? 0 : 1;
}

module.exports = {
  REPO, OBSERVATION_HOURS, FLAKY_MAX_RATE, CI_SAMPLE_SIZE, PATROL_MAX_DAYS, PROMOTION_STREAK,
  SHORTBOARD_DIMS, LEDGER_FILE,
  toTime, hoursBetween, isP0P1, evaluateBetaWindow, evaluateFlakyRate, evaluateQuarantine,
  evaluatePromotionStreak, evaluateMaturity, checkWiring, evaluate, readLedger, formatReport, main,
};

if (require.main === module) process.exit(main(process.argv.slice(2)));
