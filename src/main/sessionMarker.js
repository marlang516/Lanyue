'use strict';

/**
 * 会话标记与崩溃摘要（FR-E2）
 *
 * 为什么需要：Electron 的 crashReporter 只负责在崩溃时落 minidump，它不会告诉
 * 我们「上次是不是非正常退出」。用户报「打开就崩/白屏」时，日志里通常只有一行
 * 正常启动记录 —— 因为崩溃发生在日志落盘之前，或者进程被强杀（任务管理器、
 * 断电、蓝屏）。一个「上次会话未正常关闭」的持久标记，是唯一能把这类现场
 * 和「用户自己点了退出」区分开的证据。
 *
 * 设计约束：
 *   · 纯逻辑 + 注入式 fs：不做 IO 决策、不 require electron，可在 node:test 下离线跑；
 *   · fail-open：读写失败一律按「无法判断」处理，绝不让观测手段阻断启动；
 *   · 只存计数与时间戳：不放路径、命令行、用户名等可识别信息（诊断包会读它）。
 *
 * 状态机（单文件 session-state.json）：
 *   启动 → beginSession：open===true 说明上次没走到 markCleanExit → unexpectedExits+1
 *   退出 → markCleanExit：open=false + lastCleanExitAt
 * 强杀 / process.crash() / uncaughtException 后的 process.exit(1) 都不会写 open=false，
 * 因此下一次启动会如实记一次非预期退出。
 */

const STATE_VERSION = 1;
const MAX_DUMPS_IN_SUMMARY = 10;

/** @typedef {{version:number, open:boolean, sessions:number, unexpectedExits:number, startedAt:string|null, lastUncleanAt:string|null, lastCleanExitAt:string|null}} SessionState */

/**
 * 会话状态只能写进 userData：路径为空、非绝对路径、或恰好等于工作目录时一律拒写。
 * 后者是真事：早期实现里如果 userData 解析异常回退到 cwd，会在仓库根留下
 * session-state.json（2026-12-25 本地实测出现过一次）。观测数据污染仓库比不写更糟。
 * @param {string} userDataPath
 * @param {string} [cwd]
 * @returns {boolean}
 */
function isPersistableDir(userDataPath, cwd) {
  if (typeof userDataPath !== 'string' || !userDataPath) return false;
  const path = require('node:path');
  if (!path.isAbsolute(userDataPath)) return false;
  const here = cwd || process.cwd();
  if (path.resolve(userDataPath) === path.resolve(here)) return false;
  return true;
}

function emptyState() {
  return {
    version: STATE_VERSION,
    open: false,
    sessions: 0,
    unexpectedExits: 0,
    startedAt: null,
    lastUncleanAt: null,
    lastCleanExitAt: null,
  };
}

function asCount(v) {
  const n = Number(v);
  return Number.isFinite(n) && n >= 0 ? Math.floor(n) : 0;
}

function asIso(v) {
  if (typeof v !== 'string' || !v) return null;
  const t = Date.parse(v);
  return Number.isFinite(t) ? new Date(t).toISOString() : null;
}

/** 把任意脏值收敛成合法状态（缺字段补默认，非法值归零） */
function sanitizeState(raw) {
  const base = emptyState();
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return base;
  const r = /** @type {Record<string, any>} */ (raw);
  return {
    version: STATE_VERSION,
    open: r.open === true,
    sessions: asCount(r.sessions),
    unexpectedExits: asCount(r.unexpectedExits),
    startedAt: asIso(r.startedAt),
    lastUncleanAt: asIso(r.lastUncleanAt),
    lastCleanExitAt: asIso(r.lastCleanExitAt),
  };
}

/**
 * 读取状态文件；不存在 / 损坏 / 不可读都返回空状态（不抛）。
 * 同步端口只服务启动 beginSession / 退出 markCleanExit（CONTRIBUTING 启动/退出例外）；
 * 运行期（诊断包 IPC）一律走下方 readStateAsync/readSummaryAsync。
 * @param {{readFileSync: Function}} fsPort
 * @param {string} filePath
 * @returns {SessionState}
 */
function readState(fsPort, filePath) {
  try {
    const text = fsPort.readFileSync(filePath, 'utf8');
    return sanitizeState(JSON.parse(String(text)));
  } catch (_e) {
    return emptyState();
  }
}

/**
 * 尽力写入（先写 tmp 再 rename，避免半个 JSON）；失败静默。
 * 同步端口与 readState 成对，仅启动/退出路径调用。
 */
function writeState(fsPort, filePath, state) {
  const tmp = `${filePath}.tmp`;
  try {
    fsPort.writeFileSync(tmp, JSON.stringify(state, null, 2) + '\n', 'utf8');
    if (typeof fsPort.renameSync === 'function') fsPort.renameSync(tmp, filePath);
    else fsPort.writeFileSync(filePath, JSON.stringify(state, null, 2) + '\n', 'utf8');
    return true;
  } catch (_e) {
    return false;
  }
}

/**
 * 开始一次会话：先把 open===true 的上一次判为非预期退出，再写 open:true。
 * @param {{readFileSync: Function, writeFileSync: Function, renameSync?: Function}} fsPort
 * @param {string} filePath
 * @param {string} [nowIso]
 * @returns {{state: SessionState, previousUnclean: boolean}}
 */
function beginSession(fsPort, filePath, nowIso) {
  const now = asIso(nowIso) || new Date().toISOString();
  const prev = readState(fsPort, filePath);
  const previousUnclean = prev.open === true;
  /** @type {SessionState} */
  const next = {
    ...prev,
    version: STATE_VERSION,
    open: true,
    sessions: prev.sessions + 1,
    unexpectedExits: prev.unexpectedExits + (previousUnclean ? 1 : 0),
    startedAt: now,
    lastUncleanAt: previousUnclean ? now : prev.lastUncleanAt,
  };
  writeState(fsPort, filePath, next);
  return { state: next, previousUnclean };
}

/**
 * 正常退出：清 open 并记时间。返回写入后的状态（写失败时返回内存态）。
 * @param {{readFileSync: Function, writeFileSync: Function, renameSync?: Function}} fsPort
 * @param {string} filePath
 * @param {string} [nowIso]
 * @returns {SessionState}
 */
function markCleanExit(fsPort, filePath, nowIso) {
  const now = asIso(nowIso) || new Date().toISOString();
  const prev = readState(fsPort, filePath);
  /** @type {SessionState} */
  const next = { ...prev, version: STATE_VERSION, open: false, lastCleanExitAt: now };
  writeState(fsPort, filePath, next);
  return next;
}

/**
 * 异步读状态：运行期路径（诊断包导出）用这个；同步 `readState` 只服务启动/退出。
 * 主进程即 UI 线程 —— 诊断包是 IPC 触发的运行期路径，不得同步触盘。
 * @param {{readFile: Function}} fsPort 异步 fs 端口（如 fs.promises）
 * @param {string} filePath
 * @returns {Promise<SessionState>}
 */
async function readStateAsync(fsPort, filePath) {
  try {
    const text = await fsPort.readFile(filePath, 'utf8');
    return sanitizeState(JSON.parse(String(text)));
  } catch (_e) {
    return emptyState();
  }
}

/**
 * 诊断包用的只读摘要（异步版）：不含路径，只给计数与时间。
 * @param {{readFile: Function}} fsPort
 * @param {string} filePath
 */
async function readSummaryAsync(fsPort, filePath) {
  const s = await readStateAsync(fsPort, filePath);
  // 键名刻意避开 session 字样：diagnosticsBundle 的敏感键正则含 session，
  // 会被整体抹成 [redacted]，而启动次数恰恰是排障需要的非敏感计数。
  return {
    bootCount: s.sessions,
    unexpectedExits: s.unexpectedExits,
    lastUncleanAt: s.lastUncleanAt,
    lastCleanExitAt: s.lastCleanExitAt,
  };
}

/**
 * 列出崩溃转储（异步版；只给文件名/大小/时间，不给绝对路径）。
 * @param {{readdir: Function, stat: Function}} fsPort
 * @param {string} dumpsDir
 * @param {number} [limit]
 * @returns {Promise<{total:number, dumps:Array<{name:string,size:number,mtime:string|null}>}>}
 */
async function listCrashDumpsAsync(fsPort, dumpsDir, limit = MAX_DUMPS_IN_SUMMARY) {
  // Crashpad 不把 .dmp 放在顶层：实际结构是 CrashDumps/reports/<uuid>.dmp，
  // 顶层只有 metadata / settings.dat / attachments。因此必须递归（限深 3 层）。
  /** @type {string[]} */
  const files = [];
  const walk = async (dir, depth) => {
    if (depth > 3) return;
    let entries = [];
    try {
      entries = await fsPort.readdir(dir, { withFileTypes: true });
    } catch (_e) {
      return;
    }
    for (const entry of entries) {
      const abs = `${dir}/${entry.name}`;
      const isDir = typeof entry.isDirectory === 'function' ? entry.isDirectory() : false;
      if (isDir) await walk(abs, depth + 1);
      else if (/\.(dmp|meta)$/i.test(String(entry.name))) files.push(abs);
    }
  };
  await walk(dumpsDir, 0);

  const items = [];
  for (const abs of files) {
    try {
      const st = await fsPort.stat(abs);
      items.push({
        name: abs.slice(dumpsDir.length).replace(/^[\\/]+/, ''),
        size: asCount(st && st.size),
        mtime: st && st.mtime ? new Date(st.mtime).toISOString() : null,
      });
    } catch (_e) { /* 单个文件读不到不影响其它 */ }
  }
  items.sort((a, b) => String(b.mtime || '').localeCompare(String(a.mtime || '')));
  return { total: items.length, dumps: items.slice(0, Math.max(1, limit)) };
}

module.exports = {
  STATE_VERSION,
  isPersistableDir,
  emptyState,
  sanitizeState,
  readState,
  beginSession,
  markCleanExit,
  readSummaryAsync,
  listCrashDumpsAsync,
};
