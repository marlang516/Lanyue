'use strict';

/**
 * 定时任务失败上报守卫（LANY-78）：
 *   - 只在 nightly / release-readiness 这两个 schedule workflow 接线，PR 工作流不刷 issue；
 *   - 有同名 open issue 时评论、没有才新建；
 *   - 新建 issue 带 run 链接、失败 job / 失败步骤、首批错误行。
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

const {
  issueTitle, summarizeFailedJobs, extractErrorLines, buildBody,
  reportScheduledFailure, parseArgs, ISSUE_LABEL,
} = require('../scripts/scheduled-failure-reporter.cjs');

const ENV = {
  GITHUB_TOKEN: 'test-token',
  GITHUB_REPOSITORY: 'marlang516/lanyue',
  GITHUB_RUN_ID: '987654',
};
const RUN_URL = 'https://github.com/marlang516/lanyue/actions/runs/987654';
const JOBS = {
  jobs: [
    {
      id: 11, name: 'Soak (smoke)', conclusion: 'success', html_url: 'https://x/job/11',
      steps: [{ name: 'Build', conclusion: 'success' }, { name: 'Run soak', conclusion: 'success' }],
    },
    {
      id: 42, name: 'Soak (smoke)', conclusion: 'failure', html_url: 'https://x/job/42',
      steps: [{ name: 'Build', conclusion: 'success' }, { name: 'Run soak', conclusion: 'failure' }],
    },
  ],
};
const LOG = [
  '2027-01-02T02:00:01Z Build ok',
  '2027-01-02T02:04:11Z Error: soak crashed: renderer leaked',
  '2027-01-02T02:04:11Z     at soak-player.cjs:88:9',
  '2027-01-02T02:04:12Z ::error::FAIL smoke run exceeded budget',
  '2027-01-02T02:04:12Z Error: soak crashed: renderer leaked',
].join('\n');

function mockFetch(handler) {
  const calls = [];
  const fetchImpl = async (url, init = {}) => {
    const method = init.method || 'GET';
    calls.push({ method, url, body: init.body ? JSON.parse(init.body) : undefined });
    return handler(method, url, init);
  };
  return { calls, fetchImpl };
}

const jsonRes = (status, body) => ({
  ok: status >= 200 && status < 300,
  status,
  json: async () => body,
  text: async () => JSON.stringify(body),
});
const textRes = (text) => ({ ok: true, status: 200, json: async () => ({}), text: async () => text });

test('issueTitle / summarizeFailedJobs / extractErrorLines：只取失败信息并去重', () => {
  assert.equal(issueTitle('nightly'), '定时任务失败：Nightly');
  assert.equal(issueTitle('release-readiness'), '定时任务失败：Release readiness / G-P3 patrol');

  const failed = summarizeFailedJobs(JOBS.jobs);
  assert.equal(failed.length, 1);
  assert.equal(failed[0].id, 42);
  assert.deepEqual(failed[0].failedSteps, ['Run soak']);
  assert.deepEqual(summarizeFailedJobs(null), []);

  const errors = extractErrorLines(LOG);
  assert.equal(errors.length, 2);
  assert.match(errors[0], /soak crashed/);
  assert.match(errors[1], /FAIL smoke run/);
});

test('buildBody 包含 run 链接、失败 job 与失败步骤、错误行', () => {
  const body = buildBody({
    workflow: 'nightly', runUrl: RUN_URL, runId: ENV.GITHUB_RUN_ID,
    failedJobs: summarizeFailedJobs(JOBS.jobs), errorLines: extractErrorLines(LOG),
  });
  assert.match(body, new RegExp(RUN_URL.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
  assert.match(body, /Soak \(smoke\)/);
  assert.match(body, /失败步骤：Run soak/);
  assert.match(body, /soak crashed/);
  assert.match(body, /FAIL smoke run/);
});

test('没有同名 open issue 时新建：先补 automation 标签，再建 issue', async () => {
  const { calls, fetchImpl } = mockFetch((method, url) => {
    if (url.includes('/actions/runs/987654/jobs')) return jsonRes(200, JOBS);
    if (url.includes('/actions/jobs/42/logs')) return textRes(LOG);
    if (url.includes('/search/issues')) return jsonRes(200, { items: [] });
    if (url.endsWith(`/labels/${ISSUE_LABEL}`)) return jsonRes(404, { message: 'Not Found' });
    if (method === 'POST' && url.endsWith('/labels')) return jsonRes(201, { name: ISSUE_LABEL });
    if (method === 'POST' && url.endsWith('/issues')) return jsonRes(201, { number: 501 });
    throw new Error(`unexpected ${method} ${url}`);
  });

  const result = await reportScheduledFailure({ workflow: 'nightly', env: ENV, fetchImpl, log: () => {} });
  assert.deepEqual(result, { action: 'created', issueNumber: 501, title: '定时任务失败：Nightly' });

  const created = calls.find((c) => c.method === 'POST' && c.url.endsWith('/issues'));
  assert.ok(created, '应创建 issue');
  assert.equal(created.body.title, '定时任务失败：Nightly');
  assert.deepEqual(created.body.labels, [ISSUE_LABEL]);
  assert.match(created.body.body, /987654/);
  assert.match(created.body.body, /Run soak/);
  assert.match(created.body.body, /soak crashed/);
  assert.ok(calls.some((c) => c.url.endsWith('/labels') && c.method === 'POST'), '标签不存在时应先创建');
  assert.ok(!calls.some((c) => c.url.includes('/comments')), '新建时不应评论');
});

test('已有同名 open issue 时只评论，不新建 issue', async () => {
  const other = { number: 7, title: '定时任务失败：Nightly 的另一个 issue' };
  const same = { number: 88, title: '定时任务失败：Nightly' };
  const { calls, fetchImpl } = mockFetch((method, url) => {
    if (url.includes('/actions/runs/987654/jobs')) return jsonRes(200, JOBS);
    if (url.includes('/actions/jobs/42/logs')) return textRes(LOG);
    if (url.includes('/search/issues')) return jsonRes(200, { items: [other, same] });
    if (method === 'POST' && url.endsWith('/issues/88/comments')) return jsonRes(201, { id: 1 });
    throw new Error(`unexpected ${method} ${url}`);
  });

  const result = await reportScheduledFailure({ workflow: 'nightly', env: ENV, fetchImpl, log: () => {} });
  assert.deepEqual(result, { action: 'commented', issueNumber: 88, title: '定时任务失败：Nightly' });

  const comment = calls.find((c) => c.url.endsWith('/issues/88/comments'));
  assert.ok(comment, '应评论同名 issue');
  assert.match(comment.body.body, /987654/);
  assert.match(comment.body.body, /Soak \(smoke\)/);
  assert.ok(!calls.some((c) => c.method === 'POST' && c.url.endsWith('/issues')), '不得重复新建 issue');
});

test('接线：nightly 与 release-readiness 有失败上报步骤并授予 issues: write；PR 工作流不接', () => {
  const nightly = read('.github/workflows/nightly.yml');
  const readiness = read('.github/workflows/release-readiness.yml');
  const ci = read('.github/workflows/ci.yml');
  const release = read('.github/workflows/release.yml');

  for (const [name, yml, wf] of [['nightly.yml', nightly, 'nightly'], ['release-readiness.yml', readiness, 'release-readiness']]) {
    assert.match(yml, /if:\s*failure\(\)/, `${name} 缺少失败触发条件`);
    assert.match(yml, new RegExp(`node scripts/scheduled-failure-reporter\\.cjs --workflow ${wf}`), `${name} 未调用上报脚本`);
    assert.match(yml, /issues:\s*write/, `${name} 需要 issues: write`);
    assert.match(yml, /actions:\s*read/, `${name} 需要 actions: read 才能读失败 job 与日志`);
  }
  assert.equal((nightly.match(/--workflow nightly/g) || []).length, 2, 'nightly 的两个 job 都要在失败时上报');
  for (const [name, yml] of [['ci.yml', ci], ['release.yml', release]]) {
    assert.doesNotMatch(yml, /scheduled-failure-reporter/, `${name} 是 PR/发版工作流，不应自动开 issue`);
  }
});

test('parseArgs 解析 --workflow', () => {
  assert.deepEqual(parseArgs(['--workflow', 'nightly']), { workflow: 'nightly' });
});
