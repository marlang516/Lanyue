/**
 * 统一后台任务 IPC：job-start / job-cancel 两条 invoke + 两条推送事件
 *
 * 任务实现由装配层注入（runners: kind → run({ params, signal, report })），
 * 本模块只负责注册通道、把事件经 safeSend 推到主窗口。
 */

const { handle } = require('./register');
const { safeSend } = require('../context');
const { createJobManager } = require('../jobs');

/**
 * @param {Object} opts
 * @param {Record<string, Function>} [opts.runners]
 * @param {{ error?: Function, warn?: Function }} [opts.logger]
 * @param {(payload: Record<string, any>) => void} [opts.emitProgress]
 * @param {(payload: Record<string, any>) => void} [opts.emitFinished]
 */
function register({ runners = {}, logger, emitProgress, emitFinished } = {}) {
  const manager = createJobManager({
    logger,
    emitProgress: emitProgress || ((payload) => safeSend('job-progress', payload)),
    emitFinished: emitFinished || ((payload) => safeSend('job-finished', payload)),
  });
  for (const [kind, run] of Object.entries(runners)) {
    manager.register(kind, /** @type {any} */ (run));
  }

  handle('job-start', (_, kind, params) => manager.start(kind, params));
  handle('job-cancel', (_, jobId) => manager.cancel(jobId));
  return manager;
}

module.exports = { register };
