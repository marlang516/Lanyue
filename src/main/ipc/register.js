/**
 * IPC 注册器：主进程所有 handle/on 必须走这里（契约校验 + 漂移防护）
 *
 * - 未声明在 src/shared/ipcContract 的通道 → 启动即抛错（回归第一时间暴露）
 * - 方向不匹配（invoke 通道用了 on / 反之）→ 启动即抛错
 * - 进入 handler 前按契约 args 规格做参数形状校验/钳制，非法参数统一拒绝，
 *   handler 从此只见到「规范化后的位置参数」，不再各自手写 shim 与防御
 */

const { ipcMain } = require('electron');
const { CHANNELS, normalizeArgs, ENVELOPE_KEY } = require('../../shared/ipcContract');
const logger = require('../../utils/logger');
const senderTrust = require('./senderTrust');

const _registered = new Set();
const _invokeFns = new Map(); // channel → 原始 handler（供 getInvokeHandler 主进程内复用）

function _entry(channel, dir) {
  const e = CHANNELS[channel];
  if (!e || !(e[dir] || []).length) {
    throw new Error(`IPC 通道未声明在契约 (${dir}): ${channel} —— 请先在 src/shared/ipcContract.js 登记`);
  }
  return e;
}

/**
 * 传输层信封：成功 {env,ok:true,data}，抛错 {env,ok:false,error}（消息文本）。
 * preload 解包还原后渲染层拿到的值/拒绝语义与迁移前一致（见 test/ipc-envelope）。
 * 参数校验失败历史上是 resolved 的 {error,fatal:true}，作为 data 原样入包，不改语义。
 */
function _envelope(result) {
  return { [ENVELOPE_KEY]: 1, ok: true, data: result };
}

/**
 * 注册 invoke 通道。channel 必须是契约里声明了 invoke 的字面量，
 * 写错名字在 tsc 阶段就报，而不是拖到启动。
 * @param {import('../../shared/ipcContract').InvokeChannel} channel
 * @param {(event: any, ...args: any[]) => any} fn
 */
function handle(channel, fn) {
  _entry(channel, 'invoke');
  ipcMain.handle(channel, async (event, ...raw) => {
    // 来源闸：只认登记过的窗口，且通道必须在其能力面内（见 senderTrust 头注）。
    // 信封化返回而不是 throw —— 渲染层拿到的是明确的拒绝，不是未捕获异常。
    const trust = senderTrust.check(event, channel, 'invoke');
    if (!trust.ok) {
      logger.warn(`[ipc] 拒绝 invoke ${channel}: ${trust.reason}`);
      return { [ENVELOPE_KEY]: 1, ok: false, error: 'IPC 来源不可信' };
    }
    const r = normalizeArgs(channel, raw);
    if (!r.ok) {
      logger.warn(`[ipc] ${r.error}`);
      return _envelope({ error: r.error, fatal: true });
    }
    try {
      return _envelope(await fn(event, ...r.args));
    } catch (e) {
      logger.error(`[ipc] invoke 通道 handler 失败 (${channel}):`, (e && e.stack) || (e && e.message) || e);
      return { [ENVELOPE_KEY]: 1, ok: false, error: (e && e.message) || String(e) };
    }
  });
  _registered.add(channel);
  _invokeFns.set(channel, fn);
}

/**
 * 注册 send 型通道（渲染层单向推送，无回执）。
 *
 * 统一错误边界（2026-09 审计 P1）：send 通道没有回执通道，handler 抛错
 * 无处可去 —— 旧实现直接 `fn(event, ...)`，一次抛错就是主进程
 * uncaughtException（同步）或 unhandledRejection（异步）。主进程即 UI 线程，
 * 代价是窗口失联甚至整个应用被拖死。这里就地归口：同步 try/catch +
 * 异步 then(undefined, …) 两条都接住，带上通道名便于定位。
 *
 * 注意：不做「失败静默」—— 一律走 logger.error（生产环境也输出）。
 * 被吞掉的异常等于把 bug 藏起来，那比崩溃更难查。
 *
 * channel 必须是契约里声明了 send 的字面量，写错名字在 tsc 阶段就报。
 * @param {import('../../shared/ipcContract').SendChannel} channel
 * @param {(event: any, ...args: any[]) => any} fn
 */
function on(channel, fn) {
  _entry(channel, 'send');
  ipcMain.on(channel, (event, ...raw) => {
    const trust = senderTrust.check(event, channel, 'send');
    if (!trust.ok) {
      logger.warn(`[ipc] 丢弃 send ${channel}: ${trust.reason}`);
      return;
    }
    const r = normalizeArgs(channel, raw);
    if (!r.ok) {
      logger.warn(`[ipc] ${r.error}（已丢弃）`);
      return;
    }
    try {
      const ret = fn(event, ...r.args);
      if (ret && typeof ret.then === 'function') {
        ret.then(undefined, (e) => {
          logger.error(`[ipc] send 通道 handler 异步失败 (${channel}):`, (e && e.message) || e);
        });
      }
    } catch (e) {
      logger.error(`[ipc] send 通道 handler 同步失败 (${channel}):`, (e && e.message) || e);
    }
  });
  _registered.add(channel);
}

/**
 * 全部模块注册完成后调用：契约里声明了 invoke/send 却没有实际注册器的通道 → 告警。
 * （静默失踪是原三套白名单架构最常见的腐化方式）
 */
function assertContractCoverage() {
  const missing = [];
  for (const [channel, raw] of Object.entries(CHANNELS)) {
    // 字面量键让每一项的字段集不同，这里只看方向，按契约条目的可选字段读。
    const e = /** @type {import('../../shared/ipcContract').ChannelEntry} */ (raw);
    const needsHandler = (e.invoke || []).includes('main');
    const needsOn = ((e.send || []).length) > 0;
    if ((needsHandler || needsOn) && !_registered.has(channel)) missing.push(channel);
  }
  if (missing.length) {
    logger.warn(`[ipc] 契约通道无人注册（${missing.length}）:`, missing.join(', '));
  }
  return missing;
}

/**
 * 主进程内直接调用某个已注册 invoke handler（不经 ipcMain）。
 * 目前唯一用户是 MCP：外部 Agent 触发的调用与渲染层走同一实现、同一契约校验。
 * 返回的函数签名与 ipcMain 包装前一致：fn(event, ...规范化参数)，调用方自备 event 替身。
 * channel 必须是契约里声明了 invoke 的字面量。
 * @param {import('../../shared/ipcContract').InvokeChannel} channel
 * @returns {((event: any, ...args: any[]) => any) | null}
 */
function getInvokeHandler(channel) {
  return _invokeFns.get(channel) || null;
}

module.exports = { handle, on, assertContractCoverage, getInvokeHandler, _registered };
