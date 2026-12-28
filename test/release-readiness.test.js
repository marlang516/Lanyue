'use strict';

/**
 * G-P3 发布就绪判据的守卫与自测（运营收尾 / 司南判档）
 *
 * 钉住四件事：
 *   1. beta 灰度窗口（48h / P0·P1 / 回滚）与 CI 洗绿率（近 30 次 <5%）都是可注入纯函数，
 *      且每条判据都有否定对照，不许写成恒真式；
 *   2. fail-closed：数据缺失、样本不足、未完成 run、接线被拆，都不算绿；
 *   3. 连续 2 版与成熟度矩阵必须由台账/复评登记驱动，未登记一律 PENDING（不虚报工业级）；
 *   4. 接线：package.json 脚本、巡检工作流（uses 钉 SHA）、RELEASING.md 判据章节、台账结构。
 */

const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('child_process');

const ROOT = path.join(__dirname, '..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');
const SCRIPT = path.join(ROOT, 'scripts', 'release-readiness.cjs');

const {
  toTime, hoursBetween, isP0P1, evaluateBetaWindow, evaluateFlakyRate, evaluateQuarantine,
  evaluatePromotionStreak, evaluateMaturity, checkWiring, evaluate, formatReport, SHORTBOARD_DIMS,
} = require('../scripts/release-readiness.cjs');

const NOW = '2026-12-28T00:00:00Z';
const BETA = { tag_name: 'v9.9.9-beta.1', published_at: '2026-12-20T00:00:00Z' };
/** 30 次全绿、无重跑的 CI 样本 */
const RUNS = Array.from({ length: 30 }, (_, i) => ({
  id: 1000 + i, run_attempt: 1, conclusion: 'success', status: 'completed', created_at: NOW,
}));
const READY_SNAPSHOT = { beta: BETA, issues: [], rollbacks: [], runs: RUNS, quarantine: { files: [] } };

test('toTime / hoursBetween：只接受可解析时间，否则 null（不许静默当 0）', () => {
  assert.equal(toTime(NOW), Date.parse(NOW));
  assert.equal(toTime('不是时间'), null);
  assert.equal(toTime(undefined), null);
  assert.equal(hoursBetween('2026-12-20T00:00:00Z', '2026-12-22T00:00:00Z'), 48);
  assert.equal(hoursBetween('坏数据', NOW), null);
});

test('isP0P1：标签名/标题前缀命中，普通 bug 与 PR 不误报', () => {
  assert.equal(isP0P1({ title: '播放崩溃', labels: ['P0', 'crash'] }), true);
  assert.equal(isP0P1({ title: '[P1] 歌单丢失', labels: [] }), true);
  assert.equal(isP0P1({ title: 'P0：无法启动', labels: [{ name: 'bug' }] }), true);
  assert.equal(isP0P1({ title: '希望支持浅色主题', labels: ['enhancement'] }), false);
  assert.equal(isP0P1({ title: '崩溃了但没打严重度标签', labels: ['bug'] }), false);
});

test('evaluateBetaWindow：≥48h 且无 P0/P1 无回滚 → PASS', () => {
  const r = evaluateBetaWindow({ beta: BETA, now: '2026-12-22T00:00:00Z', issues: [], rollbacks: [] });
  assert.equal(r.status, 'PASS');
  assert.equal(r.hours, 48);
  assert.equal(r.remainingHours, 0);
  assert.deepEqual(r.errors, []);
});

test('evaluateBetaWindow：47.9h 差 0.1h 也要拦下（否定对照：48.0h 放行）', () => {
  const almost = evaluateBetaWindow({ beta: BETA, now: '2026-12-21T23:54:00Z', issues: [], rollbacks: [] });
  assert.equal(almost.status, 'BLOCKED');
  assert.ok(Math.abs(almost.remainingHours - 0.1) < 1e-9);
  assert.ok(almost.errors.some((e) => /47\.90h < 48h/.test(e)), almost.errors.join('\n'));
  assert.equal(evaluateBetaWindow({ beta: BETA, now: '2026-12-22T00:00:00Z' }).status, 'PASS');
});

test('evaluateBetaWindow：P0/P1 反馈、回滚、缺发布时间一律 BLOCKED；PR 不算 issue', () => {
  const prOnly = { title: '[P0] 打包脚本', labels: ['P0'], pull_request: {} };
  assert.equal(evaluateBetaWindow({ beta: BETA, now: NOW, issues: [prOnly] }).status, 'PASS');
  const p0 = evaluateBetaWindow({ beta: BETA, now: NOW, issues: [{ number: 42, title: '崩溃', labels: ['P0'] }] });
  assert.equal(p0.status, 'BLOCKED');
  assert.deepEqual(p0.p0p1, [{ number: 42, title: '崩溃' }]);
  assert.ok(p0.errors.some((e) => /#42/.test(e)));
  const rollback = evaluateBetaWindow({ beta: BETA, now: NOW, rollbacks: [{ at: NOW }] });
  assert.equal(rollback.status, 'BLOCKED');
  assert.equal(rollback.rollbacks, 1);
  assert.equal(evaluateBetaWindow({ beta: { tag_name: 'v9.9.9-beta.1' }, now: NOW }).status, 'BLOCKED');
  assert.equal(evaluateBetaWindow({ beta: BETA, now: '2026-12-19T00:00:00Z' }).status, 'BLOCKED');
});

test('evaluateFlakyRate：0/30 与 1/30 放行，2/30=6.67% 拦下（否定对照）', () => {
  const clean = evaluateFlakyRate(RUNS);
  assert.equal(clean.status, 'PASS');
  assert.equal(clean.rate, 0);
  const one = evaluateFlakyRate(RUNS.map((r, i) => i === 0 ? { ...r, run_attempt: 2 } : r));
  assert.equal(one.status, 'PASS', '1/30=3.33% < 5%');
  assert.deepEqual(one.washed, [1000]);
  const two = evaluateFlakyRate(RUNS.map((r, i) => i < 2 ? { ...r, run_attempt: 2 } : r));
  assert.equal(two.status, 'BLOCKED');
  assert.ok(two.errors.some((e) => /6\.67% ≥ 5%/.test(e)), two.errors.join('\n'));
});

test('evaluateFlakyRate：进行中的 run 不进样本（噪声抑制），但样本不足/接线被拆仍 fail-closed', () => {
  // 发版/合并后 CI 常有一两次 in_progress：取「最近 30 次已完成」不应把门禁误判成红
  const noisy = [...RUNS, { id: 9999, run_attempt: 1, status: 'in_progress', conclusion: null }];
  const clean = evaluateFlakyRate(noisy);
  assert.equal(clean.status, 'PASS');
  assert.equal(clean.sample, 30);
  assert.equal(evaluateFlakyRate(RUNS.slice(0, 29)).status, 'BLOCKED');
  assert.ok(evaluateFlakyRate(RUNS.slice(0, 29)).errors.some((e) => /样本仅 29/.test(e)));
  const running = evaluateFlakyRate(RUNS.map((r, i) => i === 0 ? { ...r, status: 'in_progress', conclusion: null } : r));
  assert.equal(running.status, 'BLOCKED', '完成样本掉到 29 次就不许算绿');
  const noWiring = evaluateFlakyRate(RUNS, { wiringOk: false, wiringErrors: ['ci.yml 缺逐轮 TAP 落盘'] });
  assert.equal(noWiring.status, 'BLOCKED');
  assert.equal(evaluateFlakyRate(null).status, 'BLOCKED');
});

test('evaluateFlakyRate：登记理由的人工重跑不计入洗绿率但必须披露；未登记一律算洗绿（否定对照）', () => {
  const twoReruns = RUNS.map((r, i) => i < 2 ? { ...r, run_attempt: 2 } : r);
  // 无登记：2/30 = 6.67% 红
  assert.equal(evaluateFlakyRate(twoReruns).status, 'BLOCKED');
  // 两条都登记：0/30 绿，但 manualReruns 逐条披露
  const disclosed = evaluateFlakyRate(twoReruns, { manualRerunIds: [1000, 1001] });
  assert.equal(disclosed.status, 'PASS');
  assert.equal(disclosed.rate, 0);
  assert.deepEqual(disclosed.manualReruns, [1000, 1001]);
  assert.deepEqual(disclosed.washed, []);
  // 只登记 1 条：另 1 条未登记仍按洗绿计入（1/30=3.33% 绿且 washed 有 1 条）
  const partial = evaluateFlakyRate(twoReruns, { manualRerunIds: [1000] });
  assert.equal(partial.status, 'PASS');
  assert.deepEqual(partial.washed, [1001]);
  assert.deepEqual(partial.manualReruns, [1000]);
  // 否定对照：3 条重跑只登记 1 条 ⇒ 2/30=6.67% 必须红
  const three = RUNS.map((r, i) => i < 3 ? { ...r, run_attempt: 2 } : r);
  assert.equal(evaluateFlakyRate(three, { manualRerunIds: [1000] }).status, 'BLOCKED');
});

test('evaluateQuarantine：空目录 PASS 但仍提醒；有隔离用例则要求登记且 ≤90 天', () => {
  const empty = evaluateQuarantine({ files: ['README.md'], now: NOW });
  assert.equal(empty.status, 'PASS');
  assert.match(empty.detail, /无隔离用例/);
  const files = ['contract.test.js'];
  assert.equal(evaluateQuarantine({ files, now: NOW }).status, 'BLOCKED', '无巡检登记不得算绿');
  assert.equal(evaluateQuarantine({ files, lastPatrolAt: '2026-01-01T00:00:00Z', lastPatrolOk: true, now: NOW }).status, 'BLOCKED');
  assert.equal(evaluateQuarantine({ files, lastPatrolAt: '2026-12-20T00:00:00Z', lastPatrolOk: false, now: NOW }).status, 'BLOCKED');
  const ok = evaluateQuarantine({ files, lastPatrolAt: '2026-12-20T00:00:00Z', lastPatrolOk: true, now: NOW });
  assert.equal(ok.status, 'PASS');
  assert.match(ok.detail, /8\.0 天前且通过/);
});

test('evaluatePromotionStreak：必须连续 2 条合格，未晋升/回滚都不算', () => {
  const entry = (version, extra = {}) => ({
    version, betaTag: `v${version}-beta.1`, betaPublishedAt: '2026-12-01T00:00:00Z',
    stablePublishedAt: '2026-12-05T00:00:00Z', observedHours: 96, p0p1Count: 0, rollbackCount: 0,
    outcome: 'promoted', ...extra,
  });
  const two = evaluatePromotionStreak({ entries: [entry('1.2.0'), entry('1.2.1')] });
  assert.equal(two.status, 'PASS');
  assert.equal(two.qualified, 2);
  assert.equal(evaluatePromotionStreak({ entries: [entry('1.2.0')] }).status, 'PENDING');
  assert.equal(evaluatePromotionStreak({ entries: [entry('1.2.0'), entry('1.2.1', { outcome: 'rolled_back' })] }).qualified, 1);
  assert.equal(evaluatePromotionStreak({ entries: [entry('1.2.0'), entry('1.2.1', { observedHours: 47 })] }).status, 'PENDING');
  assert.equal(evaluatePromotionStreak(null).status, 'PENDING');
});

test('evaluateMaturity：未复评 PENDING；≥8 维 M4 且五短板全 M4 才 PASS', () => {
  assert.equal(evaluateMaturity(null).status, 'PENDING');
  const names = ['分支门禁', 'UI E2E', '发布信任', '数据迁移', '诊断闭环', '可观测性', '依赖治理', '文档', '安全', '构建'];
  const dims = names.map((name) => ({ name, level: 'M4' }));
  const ok = evaluateMaturity({ reviewedAt: NOW, dimensions: dims });
  assert.equal(ok.status, 'PASS');
  assert.equal(ok.m4, 10);
  const short = evaluateMaturity({ reviewedAt: NOW, dimensions: dims.map((d) => d.name === '发布信任' ? { ...d, level: 'M3' } : d) });
  assert.equal(short.status, 'BLOCKED');
  assert.ok(short.errors.some((e) => /短板「发布信任」未达 M4/.test(e)));
  assert.equal(evaluateMaturity({ reviewedAt: NOW, dimensions: dims.map((d, i) => i >= 3 ? { ...d, level: 'M2' } : d) }).status, 'BLOCKED');
  assert.equal(evaluateMaturity({ reviewedAt: NOW, dimensions: dims.slice(0, 9) }).status, 'BLOCKED');
});

test('checkWiring：实际仓库接线齐全（重试计数 / 归因自检 / 巡检工作流 / 隔离区登记）', () => {
  const w = checkWiring();
  assert.equal(w.wiringOk, true, w.wiringErrors.join('\n'));
});

test('evaluate / formatReport：beta 范围可给出 READY，all 范围按台账复评如实判 BLOCKED', () => {
  const betaReport = evaluate(READY_SNAPSHOT, { scope: 'beta', now: NOW });
  assert.equal(betaReport.verdict, 'READY');
  assert.equal(betaReport.gates.length, 3);
  assert.match(betaReport.promotion, /可晋升 stable/);
  assert.match(formatReport(betaReport), /\[PASS {3}\] beta 灰度/);
  const allReport = evaluate({ ...READY_SNAPSHOT, maturity: JSON.parse(read('docs/process/RELEASE-LEDGER.json')).maturityReview }, { scope: 'all', now: NOW });
  assert.equal(allReport.verdict, 'PENDING', '成熟度已达标，但台账仅 1 条 observing ⇒ 连续 2 版仍 PENDING');
  assert.ok(allReport.gates.some((g) => g.id === 'promotion-streak' && g.status === 'PENDING'));
  assert.ok(allReport.gates.some((g) => g.id === 'maturity' && g.status === 'PASS'));
  assert.equal(evaluate(READY_SNAPSHOT, { scope: 'all', now: NOW }).gates.find((g) => g.id === 'maturity').status,
    'PENDING', '快照不带复评登记时仍需 fail-closed 为 PENDING');
  const blocked = evaluate({ ...READY_SNAPSHOT, beta: { ...BETA, published_at: '2026-12-27T00:00:00Z' } }, { scope: 'beta', now: NOW });
  assert.equal(blocked.verdict, 'BLOCKED');
  assert.match(formatReport(blocked), /闸门未放行：不得晋升 stable/);
});

test('CLI 接线与退出码：READY=0 / BLOCKED=1 / --advisory=0 / 参数错误=2', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'readiness-'));
  const data = path.join(tmp, 'snapshot.json');
  fs.writeFileSync(data, JSON.stringify(READY_SNAPSHOT));
  const run = (args) => spawnSync(process.execPath, [SCRIPT, ...args], { encoding: 'utf8' });
  try {
    const ready = run(['--data', data, '--at', NOW, '--scope', 'beta']);
    assert.equal(ready.status, 0, ready.stderr);
    assert.match(ready.stdout, /结论：READY/);
    const blocked = run(['--data', data, '--at', '2026-12-20T12:00:00Z', '--scope', 'beta']);
    assert.equal(blocked.status, 1);
    assert.match(blocked.stdout, /结论：BLOCKED/);
    assert.equal(run(['--data', data, '--at', '2026-12-20T12:00:00Z', '--scope', 'beta', '--advisory']).status, 0);
    assert.equal(run(['--scope', 'nope']).status, 2);
    assert.equal(run(['--at', '不是时间']).status, 2);
    const out = path.join(tmp, 'report.json');
    assert.equal(run(['--data', data, '--at', NOW, '--scope', 'beta', '--json', '--out', out]).status, 0);
    assert.equal(JSON.parse(fs.readFileSync(out, 'utf8')).verdict, 'READY');
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('接线守卫：package.json / 巡检工作流 / 台账 / 文档四处对齐', () => {
  const scripts = JSON.parse(read('package.json')).scripts;
  assert.equal(scripts['ops:readiness'], 'node scripts/release-readiness.cjs');
  const wf = read('.github/workflows/release-readiness.yml');
  assert.match(wf, /npm run ops:readiness|node scripts\/release-readiness\.cjs/);
  assert.match(wf, /ops:readiness|release-readiness\.cjs/);
  assert.match(wf, /test\/quarantine/);
  for (const line of wf.split(/\r?\n/)) {
    if (/^\s+-?\s*uses:/.test(line)) assert.match(line, /@[0-9a-f]{40}\s*(#|$)/, `uses 必须钉 SHA：${line}`);
  }
  assert.match(wf, /workflow_dispatch/);
  assert.match(wf, /schedule/);
  const ledger = JSON.parse(read('docs/process/RELEASE-LEDGER.json'));
  assert.equal(ledger.schema, 1);
  assert.ok(Array.isArray(ledger.entries) && ledger.entries.length >= 1);
  assert.ok(Array.isArray(ledger.manualReruns) && ledger.manualReruns.length >= 1,
    '人工重跑豁免必须有台账登记，不得静默放行');
  for (const m of ledger.manualReruns) {
    assert.ok(Number.isFinite(Number(m.run_id)) && typeof m.reason === 'string' && m.reason,
      '每条人工重跑必须登记 run_id 与理由');
  }
  assert.equal(ledger.entries[0].outcome, 'promoted', '首条 1.2.2 已走通 48h 灰度并晋升 stable');
  assert.ok(ledger.entries[0].stablePublishedAt, '已晋升必须回填 stable 发布时间');
  assert.ok(Number(ledger.entries[0].observedHours) >= 48, '观察小时数不得小于 48h');
  assert.equal(Number(ledger.entries[0].p0p1Count), 0);
  assert.equal(Number(ledger.entries[0].rollbackCount), 0);
  assert.ok(ledger.quarantinePatrol && ledger.quarantinePatrol.command);
  const releasing = read('docs/RELEASING.md');
  assert.match(releasing, /G-P3/);
  assert.match(releasing, /ops:readiness/);
});

test('成熟度复评登记：台账 10 维与复评文档一致，五短板全 M4 ⇒ PASS（含降级否定对照）', () => {
  const ledger = JSON.parse(read('docs/process/RELEASE-LEDGER.json'));
  const review = ledger.maturityReview;
  assert.ok(review && review.reviewedAt && review.evidence, '复评必须登记时刻与证据文档');
  const doc = read(review.evidence);
  assert.equal(review.dimensions.length, 10);
  assert.equal(review.dimensions.filter((d) => d.level === 'M4').length, 8, 'FR-D1/D2 后复评为 8/10 维 M4');
  assert.match(doc, /M4 维度 8\/10/);
  for (const name of SHORTBOARD_DIMS) {
    assert.ok(review.dimensions.some((d) => d.name === name), `台账缺少短板维度 ${name}`);
  }
  const v = evaluateMaturity(review);
  assert.equal(v.status, 'PASS');
  assert.equal(v.m4, 8);
  assert.deepEqual(v.errors, []);
  // 否定对照：短板「数据迁移」降回 M3 时判据必须红
  const downgraded = {
    ...review,
    dimensions: review.dimensions.map((d) => d.name === '数据迁移' ? { ...d, level: 'M3' } : d),
  };
  const vBad = evaluateMaturity(downgraded);
  assert.equal(vBad.status, 'BLOCKED');
  assert.ok(vBad.errors.some((e) => /短板「数据迁移」未达 M4/.test(e)), vBad.errors.join('\n'));
});
