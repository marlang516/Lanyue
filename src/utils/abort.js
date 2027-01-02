'use strict';

/**
 * 后台任务取消（AbortSignal）的公共判断。
 *
 * 长任务只在可中断点调用 throwIfAborted：抛出的错误由 job 层落成 cancelled 终态；
 * 域函数自己的 catch 也要凭 isAborted 把「取消」与「普通失败」分开——
 * 取消不能降级成回退重试，否则用户点了取消，任务反而换个路径继续跑。
 */

/**
 * @param {AbortSignal | null | undefined} signal
 * @returns {boolean}
 */
function isAborted(signal) {
  return !!(signal && signal.aborted);
}

function abortError() {
  const err = new Error('任务已取消');
  err.name = 'AbortError';
  return err;
}

/** @param {AbortSignal | null | undefined} signal */
function throwIfAborted(signal) {
  if (isAborted(signal)) throw abortError();
}

module.exports = { isAborted, abortError, throwIfAborted };
