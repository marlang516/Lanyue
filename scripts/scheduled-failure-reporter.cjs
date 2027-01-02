#!/usr/bin/env node
'use strict';

/**
 * 定时任务失败上报：仅用于 schedule 触发的 workflow（nightly / release-readiness）。
 *
 * 为什么不做在 PR 工作流里：PR 的 CI 失败已经留在 PR 上，再开 issue 只会刷屏；
 * 而定时任务失败时没有 PR 可看，红了也没人知道（见 LANY-57 第 6 条）。
 *
 * 行为：
 *   1. 取本次 run 的 jobs，筛出 conclusion=failure 的 job 与失败步骤；
 *   2. 拉取首个失败 job 的日志，提取首批错误行；
 *   3. 按固定标题搜索 open issue：有同名 open issue 就评论，否则新建（带 `automation` 标签）。
 *
 * 依赖只有 Node 内建模块（全局 fetch）与 GitHub REST API，不引入第三方 action。
 */

const WORKFLOW_NAMES = {
  nightly: 'Nightly',
  'release-readiness': 'Release readiness / G-P3 patrol',
};

const ISSUE_LABEL = 'automation';
const MAX_ERROR_LINES = 12;
const MAX_JOB_LOG_CHARS = 2_000_000;

function issueTitle(workflow) {
  const name = WORKFLOW_NAMES[workflow] || workflow || 'unknown workflow';
  return `定时任务失败：${name}`;
}

/** 只保留失败 job，附带失败步骤名（便于一眼定位到哪个 step 红） */
function summarizeFailedJobs(jobs) {
  return (Array.isArray(jobs) ? jobs : [])
    .filter((j) => j && j.conclusion === 'failure')
    .map((j) => ({
      id: j.id,
      name: j.name || `job #${j.id}`,
      url: j.html_url || '',
      failedSteps: (Array.isArray(j.steps) ? j.steps : [])
        .filter((s) => s && s.conclusion === 'failure')
        .map((s) => s.name || `step #${s.number}`),
    }));
}

/** 从 job 日志里取首批错误行（去重、截断、限制条数） */
function extractErrorLines(logText, max = MAX_ERROR_LINES) {
  const out = [];
  for (const raw of String(logText || '').split(/\r?\n/)) {
    const line = raw.trim().replace(/^\d{4}-\d{2}-\d{2}T[\d:.]+Z\s+/, '');
    if (!line) continue;
    if (!/(^::error::|\b(?:Error|ERROR|TypeError|RangeError|AssertionError|FAIL|fail|fatal:)\b)/.test(line)) continue;
    const cleaned = line.length > 300 ? line.slice(0, 300) + '…' : line;
    if (!out.includes(cleaned)) out.push(cleaned);
    if (out.length >= max) break;
  }
  return out;
}

function buildBody({ workflow, runUrl, runId, failedJobs, errorLines }) {
  const lines = [
    `定时任务 **${WORKFLOW_NAMES[workflow] || workflow}** 运行失败。`,
    '',
    `- Workflow：\`${workflow}\``,
    `- Run：[${runId}](${runUrl})`,
    `- 运行链接：${runUrl}`,
    '',
    '## 失败 job',
    '',
  ];
  if (failedJobs.length === 0) {
    lines.push('- （jobs API 未返回失败 job，请打开 run 页面确认）');
  } else {
    for (const job of failedJobs) {
      const steps = job.failedSteps.length ? `（失败步骤：${job.failedSteps.join('、')}）` : '';
      lines.push(`- ${job.name}${steps}${job.url ? ` — ${job.url}` : ''}`);
    }
  }
  lines.push('', '## 首批错误行', '');
  if (errorLines.length) {
    lines.push('```', ...errorLines.map((l) => l.replace(/```/g, '``')), '```');
  } else {
    lines.push('（未能从日志中提取错误行，请点开 run 链接查看）');
  }
  lines.push('', '> 本条 issue 由定时任务失败上报脚本自动创建/更新。');
  return lines.join('\n');
}

function buildCommentBody({ runUrl, runId, failedJobs, errorLines }) {
  const header = `再次失败：[${runId}](${runUrl})`;
  const jobs = failedJobs.length
    ? failedJobs.map((j) => `- ${j.name}${j.failedSteps.length ? `（${j.failedSteps.join('、')}）` : ''}${j.url ? ` — ${j.url}` : ''}`).join('\n')
    : '- （jobs API 未返回失败 job）';
  const errors = errorLines.length
    ? ['```', ...errorLines.map((l) => l.replace(/```/g, '``')), '```'].join('\n')
    : '（未能从日志中提取错误行）';
  return `${header}\n\n### 失败 job\n\n${jobs}\n\n### 首批错误行\n\n${errors}`;
}

function createApi({ token, repo, apiBase = 'https://api.github.com', fetchImpl = fetch }) {
  const headers = {
    Accept: 'application/vnd.github+json',
    Authorization: `Bearer ${token}`,
    'X-GitHub-Api-Version': '2022-11-28',
    'User-Agent': 'lanyue-scheduled-failure-reporter',
  };

  async function request(method, path, body, { allow404 = false } = {}) {
    const res = await fetchImpl(`${apiBase}${path}`, {
      method,
      headers: { ...headers, ...(body ? { 'Content-Type': 'application/json' } : {}) },
      body: body ? JSON.stringify(body) : undefined,
    });
    if (allow404 && res.status === 404) return null;
    if (!res.ok) {
      const text = await res.text().catch(() => '');
      throw new Error(`${method} ${path} -> HTTP ${res.status} ${text.slice(0, 300)}`);
    }
    return res.status === 204 ? {} : res.json();
  }

  async function fetchJobLog(jobId) {
    const res = await fetchImpl(`${apiBase}/repos/${repo}/actions/jobs/${jobId}/logs`, {
      headers,
      redirect: 'follow',
    });
    if (!res.ok) return '';
    return (await res.text()).slice(0, MAX_JOB_LOG_CHARS);
  }

  return { request, fetchJobLog };
}

async function reportScheduledFailure({ workflow, env = process.env, fetchImpl = fetch, log = console.log }) {
  const token = env.GH_TOKEN || env.GITHUB_TOKEN;
  const repo = env.GITHUB_REPOSITORY;
  const runId = env.GITHUB_RUN_ID;
  if (!token) throw new Error('缺少 GH_TOKEN / GITHUB_TOKEN');
  if (!repo) throw new Error('缺少 GITHUB_REPOSITORY');
  if (!runId) throw new Error('缺少 GITHUB_RUN_ID');

  const serverUrl = env.GITHUB_SERVER_URL || 'https://github.com';
  const runUrl = env.GITHUB_RUN_URL || `${serverUrl}/${repo}/actions/runs/${runId}`;
  const api = createApi({ token, repo, fetchImpl });

  const jobsResp = await api.request('GET', `/repos/${repo}/actions/runs/${runId}/jobs?per_page=100`);
  const failedJobs = summarizeFailedJobs(jobsResp && jobsResp.jobs);

  let errorLines = [];
  if (failedJobs.length) {
    const logText = await api.fetchJobLog(failedJobs[0].id);
    errorLines = extractErrorLines(logText);
  }

  const title = issueTitle(workflow);
  const query = encodeURIComponent(`repo:${repo} is:issue is:open in:title "${title}"`);
  const search = await api.request('GET', `/search/issues?q=${query}&per_page=20`);
  const existing = (search && Array.isArray(search.items) ? search.items : [])
    .find((item) => item && item.title === title && !item.pull_request);

  if (existing) {
    const comment = buildCommentBody({ runUrl, runId, failedJobs, errorLines });
    await api.request('POST', `/repos/${repo}/issues/${existing.number}/comments`, { body: comment });
    log(`scheduled-failure-reporter: 已评论已有 issue #${existing.number}（${title}）`);
    return { action: 'commented', issueNumber: existing.number, title };
  }

  const label = await api.request('GET', `/repos/${repo}/labels/${ISSUE_LABEL}`, undefined, { allow404: true });
  if (!label) {
    await api.request('POST', `/repos/${repo}/labels`, {
      name: ISSUE_LABEL,
      color: 'fbca04',
      description: '由定时任务失败上报脚本自动创建的 issue',
    });
  }

  const body = buildBody({ workflow, runUrl, runId, failedJobs, errorLines });
  const created = await api.request('POST', `/repos/${repo}/issues`, { title, body, labels: [ISSUE_LABEL] });
  log(`scheduled-failure-reporter: 已新建 issue #${created.number}（${title}）`);
  return { action: 'created', issueNumber: created.number, title };
}

function parseArgs(argv) {
  const args = {};
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--workflow') args.workflow = argv[++i];
  }
  return args;
}

if (require.main === module) {
  const args = parseArgs(process.argv.slice(2));
  const workflow = args.workflow || process.env.GITHUB_WORKFLOW || '';
  reportScheduledFailure({ workflow, env: process.env, fetchImpl: fetch })
    .then((r) => {
      console.log(`scheduled-failure-reporter: ${r.action} #${r.issueNumber}`);
    })
    .catch((err) => {
      console.error(`::error::scheduled-failure-reporter failed: ${err && err.message ? err.message : err}`);
      process.exitCode = 1;
    });
}

module.exports = {
  WORKFLOW_NAMES,
  ISSUE_LABEL,
  issueTitle,
  summarizeFailedJobs,
  extractErrorLines,
  buildBody,
  buildCommentBody,
  createApi,
  reportScheduledFailure,
  parseArgs,
};
