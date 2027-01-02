'use strict';
/**
 * 渲染层错误落盘
 *
 * 渲染层（Vue 组件、watch 回调、未捕获 Promise）抛出的错误经 renderer-error
 * 通道送到这里，由主进程 logger 写进应用日志 —— 与 crash.js / rejectionGuard.js
 * 同一归口。此前渲染层崩了只有 devtools 里能看到，用户只看到白屏。
 */
const { on } = require('./register');

/** 单条日志上限：防止畸形堆栈撑爆日志文件 */
const MAX_LOG_CHARS = 6000;

/** @param {Record<string, any>} report */
function formatRendererError(report) {
  const r = report || {};
  const kind = String(r.kind || 'unknown');
  const message = String(r.message || '(no message)');
  const info = r.info ? ` [${r.info}]` : '';
  const where = r.source ? ` @ ${r.source}:${r.line || 0}:${r.col || 0}` : '';
  const stack = r.stack ? `\n${r.stack}` : '';
  return `[renderer:${kind}] ${message}${info}${where}${stack}`.slice(0, MAX_LOG_CHARS);
}

/**
 * 注册 renderer-error 通道。logger 可注入（测试用），默认取主进程 logger。
 * @param {{ logger?: { error: (message: string) => void } }} [deps]
 */
function register(deps = {}) {
  const logger = deps.logger || require('../../utils/logger');
  on('renderer-error', (_event, report) => {
    logger.error(formatRendererError(report));
  });
}

module.exports = { register, formatRendererError };
