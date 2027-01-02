/**
 * 外部 Agent 的进程内执行面
 *
 * 一个桥 = 工具白名单 + 契约钳制 + 审计 + 「落到主进程 handler」四件事的装配点。
 * 装配只有一处，将来新增调用方就不可能漂成两套规矩（参数钳制比外部 Agent 松、
 * 或者不写审计，都是这类漂移的实锤形态）。
 *
 * callTool 的 event 传 null：白名单里的 handler 均不依赖 sender（依赖 sender 的
 * 通道不进白名单，这条纪律由 MCP 工具登记表本身兜住）。
 */

const { getInvokeHandler } = require('../ipc/register');
const { createMcpHandler } = require('./mcpCore');
const { toolsForSource } = require('./tools');
const auditSink = require('./auditSink');

/** @param {string} channel @param {unknown[]} args */
async function callTool(channel, args) {
  const fn = getInvokeHandler(channel);
  if (!fn) throw new Error(`通道未注册: ${channel}`);
  return fn(null, ...args);
}

/**
 * @param {Object} deps
 * @param {'agent'} deps.source 调用方身份，写进审计
 * @param {string} [deps.serverVersion]
 * @param {((entry:Record<string, unknown>)=>void) | null} [deps.onCall] 覆盖默认落点（HTTP 层要顺手数限流）
 */
function createAgentBridge({ source, serverVersion = '0.0.0', onCall = null }) {
  return createMcpHandler({
    // 外部 Agent 与助手共用这一处装配，但**面按 caller 身份过滤**：
    // destructive 与 app-only 连 byName 都进不去，指名调用它们拿到的是「未知工具」，
    // 而不是「看得见但调不动」——少一处能被绕开的地方。
    tools: toolsForSource(source),
    callTool,
    source,
    serverVersion,
    onCall: onCall || ((entry) => { auditSink.record(entry); }),
  });
}

module.exports = { createAgentBridge, callTool };
