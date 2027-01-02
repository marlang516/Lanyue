'use strict';

/**
 * 后台 job 层（src/main/jobs.js）与首个接入者 probeSources 的行为契约：
 *   - job：id / 进度事件顺序 / 取消信号 / 结果与 fail 形错误；
 *   - probeSources：并发上限、取消后不再启动新源也不记录半成品、失败源降级语义与串行版一致。
 */

const test = require('node:test');
const assert = require('node:assert');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const { createJobManager } = require(path.join(ROOT, 'src/main/jobs.js'));
const { probeSources } = require(path.join(ROOT, 'src/main/ipc/search/domain/download.js'));
const { ERROR_CODES } = require(path.join(ROOT, 'src/shared/errors.js'));

const delay = (ms) => new Promise((r) => setTimeout(r, ms));

function deferred() {
  let resolve;
  const promise = new Promise((r) => { resolve = r; });
  return { promise, resolve };
}

test('job：start 返回 jobId，进度按顺序推送，终态带 result', async () => {
  const progress = [];
  const finished = deferred();
  let id = 0;
  const mgr = createJobManager({
    emitProgress: (p) => progress.push({ ...p }),
    emitFinished: (p) => finished.resolve(p),
    newId: () => `job-${++id}`,
  });
  mgr.register('demo', async ({ report }) => {
    report({ done: 0, total: 3 });
    report({ done: 1, total: 3 });
    report({ done: 2, total: 3 });
    report({ done: 3, total: 3 });
    return { value: 42 };
  });
  assert.deepStrictEqual(mgr.start('demo'), { jobId: 'job-1', kind: 'demo' });
  const fin = await finished.promise;
  assert.deepStrictEqual(fin, {
    jobId: 'job-1', kind: 'demo', status: 'done', done: 3, total: 3, error: null, result: { value: 42 },
  });
  assert.deepStrictEqual(progress.map((p) => p.done), [0, 1, 2, 3]);
  assert.strictEqual(progress[0].status, 'running');
  assert.ok(progress.every((p) => p.total === 3 && p.jobId === 'job-1' && p.kind === 'demo'));
});

test('job：runner 抛错转成 fail 形错误，未知任务类型同样返回 fail 形', async () => {
  const finished = deferred();
  const mgr = createJobManager({ emitFinished: (p) => finished.resolve(p) });
  const unknown = mgr.start('nope');
  assert.strictEqual(unknown.code, ERROR_CODES.INTERNAL_ERROR);
  assert.strictEqual(unknown.fatal, true);
  assert.ok(unknown.error);

  mgr.register('boom', async () => { throw new Error('炸了'); });
  mgr.start('boom');
  const fin = await finished.promise;
  assert.strictEqual(fin.status, 'error');
  assert.deepStrictEqual(fin.error, { error: '炸了', code: ERROR_CODES.INTERNAL_ERROR, fatal: true });
});

test('job：cancel 触发 abort 信号、立即落 cancelled 终态，迟到进度被忽略', async () => {
  const started = deferred();
  const finished = deferred();
  let aborted = false;
  let lateReport = null;
  const mgr = createJobManager({
    emitProgress: (p) => { throw new Error(`取消后不应再发进度: ${JSON.stringify(p)}`); },
    emitFinished: (p) => finished.resolve(p),
  });
  mgr.register('slow', ({ signal, report }) => {
    lateReport = report;
    signal.addEventListener('abort', () => { aborted = true; }, { once: true });
    started.resolve();
    return new Promise(() => {});
  });
  const { jobId } = mgr.start('slow');
  await started.promise;
  assert.deepStrictEqual(mgr.cancel(jobId), { ok: true });
  const fin = await finished.promise;
  assert.strictEqual(fin.status, 'cancelled');
  assert.strictEqual(fin.error.code, ERROR_CODES.CANCELLED);
  assert.strictEqual(fin.error.fatal, false);
  assert.strictEqual(aborted, true);
  lateReport({ done: 1, total: 2 });
  const again = mgr.cancel(jobId);
  assert.strictEqual(again.code, ERROR_CODES.INTERNAL_ERROR);
  assert.strictEqual(again.fatal, true);
});

test('probeSources：并行探测受并发上限约束，结果顺序与源清单一致，进度单调递增', async () => {
  const sources = ['s1', 's2', 's3', 's4', 's5', 's6'];
  let active = 0;
  let peak = 0;
  const records = [];
  const api = {
    getProbeSources: () => sources,
    searchMusic: async (_kw, src) => {
      active += 1; peak = Math.max(peak, active);
      await delay(15);
      active -= 1;
      return { songs: [{ id: `${src}-id` }] };
    },
    getDownloadUrl: async (id) => {
      active += 1; peak = Math.max(peak, active);
      await delay(10);
      active -= 1;
      return { url: `https://example.test/${id}` };
    },
    recordProbeResult: (src, ok) => records.push([src, ok]),
    getSourceHealthMap: () => ({ health: true }),
  };
  const progress = [];
  const r = await probeSources({ api, concurrency: 2, report: (p) => progress.push({ ...p }) });
  assert.strictEqual(peak, 2, '并发上限应被遵守且确实并行');
  assert.deepStrictEqual(r.probes.map((p) => p.source), sources, '结果顺序必须与源清单一致');
  assert.ok(r.probes.every((p) => p.ok === true && p.stage === 'getUrl' && p.error === null && p.latency === null));
  assert.deepStrictEqual(r.health, { health: true });
  assert.deepStrictEqual(progress.map((p) => p.done), [0, 1, 2, 3, 4, 5, 6]);
  assert.ok(progress.every((p) => p.total === 6));
  assert.strictEqual(records.length, 6);
});

test('probeSources：失败源降级语义与旧串行实现一致（结果形状/阶段/错误文案）', async () => {
  const records = [];
  const api = {
    getProbeSources: () => ['ok', 'empty', 'throws', 'nourl', 'errurl', 'timeout'],
    searchMusic: (_kw, src) => {
      if (src === 'throws') throw new Error('net down');
      if (src === 'timeout') return new Promise(() => {});
      if (src === 'empty') return Promise.resolve({ songs: [], error: 'search-failed' });
      return Promise.resolve({ songs: [{ id: `${src}-id` }] });
    },
    getDownloadUrl: (_id, src) => {
      if (src === 'nourl') return Promise.resolve({});
      if (src === 'errurl') return Promise.resolve({ error: 'VIP', code: 'VIP_REQUIRED' });
      return Promise.resolve({ url: 'https://example.test/u' });
    },
    recordProbeResult: (src, ok) => records.push([src, ok]),
    getSourceHealthMap: () => ({}),
  };
  const r = await probeSources({ api, concurrency: 3, timeoutMs: 20 });
  assert.deepStrictEqual(r.probes, [
    { source: 'ok', ok: true, stage: 'getUrl', error: null, latency: null },
    { source: 'empty', ok: false, stage: 'search', error: 'search-failed', latency: null },
    { source: 'throws', ok: false, stage: 'search', error: 'net down', latency: null },
    { source: 'nourl', ok: false, stage: 'getUrl', error: 'no-url', latency: null },
    { source: 'errurl', ok: false, stage: 'getUrl', error: 'VIP', latency: null },
    { source: 'timeout', ok: false, stage: 'search', error: 'timeout', latency: null },
  ]);
  assert.deepStrictEqual(records.slice().sort(), [
    ['empty', false], ['errurl', false], ['nourl', false], ['ok', true], ['throws', false], ['timeout', false],
  ]);
});

test('probeSources：取消后不再启动排队源、不记录半成品，job 立即落 cancelled', async () => {
  const sources = ['a', 'b', 'c', 'd'];
  let started = 0;
  const records = [];
  const api = {
    getProbeSources: () => sources,
    searchMusic: (_kw, src) => {
      started += 1;
      return new Promise((resolve) => setTimeout(() => resolve({ songs: [{ id: src }] }), 200));
    },
    getDownloadUrl: () => Promise.resolve({ url: 'https://example.test/u' }),
    recordProbeResult: (src, ok) => records.push([src, ok]),
    getSourceHealthMap: () => ({}),
  };
  const finished = deferred();
  const mgr = createJobManager({ emitFinished: (p) => finished.resolve(p) });
  mgr.register('probe-sources', ({ signal, report }) => probeSources({ api, signal, report, concurrency: 2 }));
  const { jobId } = mgr.start('probe-sources');
  await delay(20);
  assert.strictEqual(started, 2, '并发上限 2：应先启动两个源');
  const t0 = Date.now();
  assert.deepStrictEqual(mgr.cancel(jobId), { ok: true });
  const fin = await finished.promise;
  assert.ok(Date.now() - t0 < 100, '取消应立即落终态');
  assert.strictEqual(fin.status, 'cancelled');
  await delay(60);
  assert.strictEqual(started, 2, '取消后排队中的源不得再启动');
  assert.deepStrictEqual(records, [], '取消后未完成源不写入探测结果');
});
