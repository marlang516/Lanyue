'use strict';

/**
 * 主进程后台任务（job）最小抽象
 *
 * 只服务长任务的三件事：任务 id、进度事件、取消信号；终态统一带
 * 结果或稳定错误形状（shared/errors.js 的 fail）。下载队列有自己的
 * 状态机与持久化，不在这里重写；这里接的是原本裸跑的 IPC 长任务
 * （首个接入：probeSources）。
 *
 * 事件契约（由 ipc/jobs.js 经 safeSend 推送）：
 *   job-progress { jobId, kind, status, done, total }
 *   job-finished { jobId, kind, status, done, total, error?, result? }
 * status ∈ running | done | error | cancelled。
 */

const { randomUUID } = require('node:crypto');
const { fail, ERROR_CODES } = require('../shared/errors');

/**
 * @typedef {{
 *   register: (kind: string, run: (ctx: { params: any, signal: AbortSignal, report: (update?: { done?: number, total?: number }) => void }) => Promise<any>) => void,
 *   start: (kind: string, params?: any) => { jobId: string, kind: string } | { error: string, code: string, fatal: boolean },
 *   cancel: (jobId: string) => { ok: boolean } | { error: string, code: string, fatal: boolean },
 * }} JobManager
 */

/**
 * @typedef {Object} Job
 * @property {string} jobId
 * @property {string} kind
 * @property {string} status
 * @property {number} done
 * @property {number} total
 * @property {unknown} error
 * @property {AbortController} controller
 */

/**
 * @typedef {{ done?: number, total?: number }} JobReport
 */

/**
 * @typedef {(ctx: { params: unknown, signal: AbortSignal, report: (update?: JobReport) => void }) => Promise<unknown>} JobRunner
 */

/**
 * @param {Object} [opts]
 * @param {(payload: Record<string, any>) => void} [opts.emitProgress]
 * @param {(payload: Record<string, any>) => void} [opts.emitFinished]
 * @param {{ error?: Function, warn?: Function }} [opts.logger]
 * @param {() => string} [opts.newId]
 * @returns {JobManager}
 */
function createJobManager({ emitProgress, emitFinished, logger, newId } = {}) {
  /** @type {Map<string, JobRunner>} */
  const runners = new Map();
  /** @type {Map<string, Job>} */
  const jobs = new Map();
  const progress = typeof emitProgress === 'function' ? emitProgress : () => {};
  const finished = typeof emitFinished === 'function' ? emitFinished : () => {};
  const makeId = typeof newId === 'function' ? newId : () => randomUUID();

  /**
   * @param {string} kind
   * @param {JobRunner} run
   */
  function register(kind, run) {
    if (!kind || typeof run !== 'function') {
      throw new Error('jobs.register(kind, run) 参数非法');
    }
    runners.set(kind, run);
  }

  /**
   * @param {Job} job
   * @returns {Record<string, unknown>}
   */
  function snapshot(job) {
    return {
      jobId: job.jobId,
      kind: job.kind,
      status: job.status,
      done: job.done,
      total: job.total,
      error: job.error,
    };
  }

  /**
   * @param {Job} job
   * @param {string} status
   * @param {{error?: unknown, result?: unknown}} [extra]
   */
  function settle(job, status, extra = {}) {
    if (job.status !== 'running') return;
    job.status = status;
    if (extra.error) job.error = extra.error;
    const payload = snapshot(job);
    if (Object.prototype.hasOwnProperty.call(extra, 'result')) payload.result = extra.result;
    jobs.delete(job.jobId);
    finished(payload);
  }

  /**
   * @param {string} kind
   * @param {Record<string, unknown>} [params]
   */
  function start(kind, params = {}) {
    const run = runners.get(kind);
    if (!run) return fail(ERROR_CODES.INTERNAL_ERROR, `未知任务类型: ${kind}`);

    const jobId = makeId();
    const controller = new AbortController();
    const job = {
      jobId,
      kind,
      status: 'running',
      done: 0,
      total: 0,
      error: null,
      controller,
    };
    jobs.set(jobId, job);

    /** @param {JobReport} [update] */
    const report = (update) => {
      if (job.status !== 'running') return;
      const next = update || {};
      if (Number.isFinite(Number(next.done))) job.done = Math.max(job.done, Number(next.done));
      if (Number.isFinite(Number(next.total))) job.total = Math.max(0, Number(next.total));
      progress(snapshot(job));
    };

    (async () => {
      try {
        const result = await run({ params, signal: controller.signal, report });
        if (controller.signal.aborted) {
          settle(job, 'cancelled', {
            error: fail(ERROR_CODES.CANCELLED, '任务已取消', { fatal: false }),
          });
        } else {
          settle(job, 'done', { result });
        }
      } catch (e) {
        if (controller.signal.aborted) {
          settle(job, 'cancelled', {
            error: fail(ERROR_CODES.CANCELLED, '任务已取消', { fatal: false }),
          });
          return;
        }
        const err = /** @type {{stack?: string, message?: string}} */ (e);
        if (logger && typeof logger.error === 'function') {
          logger.error(`[jobs] ${kind} 任务失败:`, (err && err.stack) || e);
        }
        settle(job, 'error', {
          error: fail(ERROR_CODES.INTERNAL_ERROR, (err && err.message) || '任务执行失败'),
        });
      }
    })();

    return { jobId, kind };
  }

  /** @param {string} jobId */
  function cancel(jobId) {
    const job = jobs.get(jobId);
    if (!job) return fail(ERROR_CODES.INTERNAL_ERROR, '任务不存在或已结束');
    if (job.status !== 'running') return fail(ERROR_CODES.INTERNAL_ERROR, '任务已结束');
    job.controller.abort();
    settle(job, 'cancelled', {
      error: fail(ERROR_CODES.CANCELLED, '任务已取消', { fatal: false }),
    });
    return { ok: true };
  }

  return { register, start, cancel };
}

module.exports = { createJobManager };
