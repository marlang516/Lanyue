/**
 * 原子文件写入 + 安全读取
 *
 * 问题背景：
 *   直接 fs.writeFileSync 写 JSON 时若进程被强杀（断电/任务管理器/崩溃），
 *   文件可能停在半写状态 → JSON.parse 永久失败 → 队列/历史/偏好静默清空。
 *
 * 方案（业界标准 write-temp + rename）：
 *   atomicWriteJson(file, data)
 *     1. 序列化完整内容到同目录临时文件 file.tmp（同目录保证 rename 不跨卷）
 *     2. fs.renameSync 原子替换正式文件（POSIX 与 NTFS 均为原子操作）
 *   中途被杀时正式文件永远是旧完整版本，最坏丢最近一次防抖，不损坏。
 *
 *   safeReadJson(file, { backupOnCorrupt })
 *     JSON.parse 失败时先把损坏文件备份为 file.bak（抢救数据），
 *     再返回 null 由调用方走默认值，避免「损坏即清空」。
 *
 * 同步与异步两套并存的原因：
 *   主进程 UI 线程上的文件 IO 必须是异步的（见 utils/fsAsync.js）。
 *   同步版只保留给 CONTRIBUTING 允许的启动/退出例外：
 *   - 启动早期：prefs 首次加载的 schema 迁移落盘、history 旧 JSON 迁移；
 *   - 退出路径：prefs.flush、队列/播放队列退出 flush；
 *   其余运行期路径一律用 atomicWriteJsonAsync / safeReadJsonAsync。
 *   防新增守卫 test/sync-fs-policy.test.js 钉死同步助手不得出现在其他运行期文件。
 */

const fs = require('fs');

const RETRYABLE_CODES = new Set(['EPERM', 'EBUSY']);
/** 有上限的退避重试（200/500/1000ms，总等待 ≤1.7s）；设为 [] 可关闭重试 */
const DEFAULT_RETRY_DELAYS = [200, 500, 1000];

/** 取错误码（unknown 安全的窄化入口；错误对象未带 code 时返回空串）
 * @param {unknown} e @returns {string}
 */
function _codeOf(e) {
  return e && typeof e === 'object' && 'code' in e ? String(/** @type {{code: unknown}} */ (e).code) : '';
}

/** 同步等待（prefs.flush 在进程退出路径上必须同步，不能 await）
 * @param {number} ms
 */
function waitSync(ms) {
  try {
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
  } catch (_e) {
    // 环境不支持 SharedArrayBuffer 时跳过等待，仍保留有上限的重试次数
  }
}

/**
 * 原子写 JSON：tmp + rename（失败时清理 tmp，EPERM/EBUSY 按上限退避重试）
 * @param {string} file - 目标文件绝对路径
 * @param {*} data - 可 JSON.stringify 的数据
 * @param {number} [space=2] - 缩进
 * @param {{fs?: any, wait?: (ms:number)=>void, retryDelays?: number[]}} [opts] - 依赖注入（故障注入测试用）
 */
function atomicWriteJson(file, data, space = 2, opts = {}) {
  const io = opts.fs || fs;
  const wait = opts.wait || waitSync;
  const delays = Array.isArray(opts.retryDelays) ? opts.retryDelays : DEFAULT_RETRY_DELAYS;
  const tmp = file + '.tmp';
  const content = JSON.stringify(data, null, space);
  let lastErr = null;
  for (let attempt = 0; attempt <= delays.length; attempt++) {
    try {
      io.writeFileSync(tmp, content, 'utf8');
      io.renameSync(tmp, file);
      return;
    } catch (e) {
      lastErr = e;
      // 无论 ENOSPC/EPERM/EBUSY 还是 rename 前被强杀，都不能留下半截 .tmp
      try { io.unlinkSync(tmp); } catch (_e) { void _e; }
      if (!RETRYABLE_CODES.has(_codeOf(e)) || attempt >= delays.length) break;
      wait(delays[attempt]);
    }
  }
  throw lastErr;
}

/**
 * 启动清理策略：回收上次「写 tmp 后 rename 前被 kill -9」留下的孤儿临时文件。
 * 只删本目录直接子级的 *.tmp，不递归、不碰正式文件。
 * @param {string} dir
 * @param {{fs?: any}} [opts]
 * @returns {string[]} 已删除的文件名
 */
function cleanupOrphanTemps(dir, opts = {}) {
  const io = opts.fs || fs;
  /** @type {string[]} */
  const removed = [];
  /** @type {string[]} */
  let entries;
  try { entries = io.readdirSync(dir); } catch (_e) { return removed; }
  for (const name of /** @type {string[]} */ (entries)) {
    if (!name.endsWith('.tmp')) continue;
    try {
      io.unlinkSync(require('path').join(dir, name));
      removed.push(name);
    } catch (_e) { void _e; }
  }
  return removed;
}

/**
 * 升级前备份保留策略：最多保留最近 keep 代，按文件名（时间戳）倒序淘汰最旧的，
 * 绝不覆盖最后一份完好备份；淘汰失败不影响主流程。
 * @param {string} file 目标正式文件路径
 * @param {{keep?: number, fs?: any, patterns?: RegExp[]}} [opts]
 * @returns {string[]} 保留下来的备份文件名（升序）
 */
function prunePreUpgradeBackups(file, opts = {}) {
  const io = opts.fs || fs;
  const keep = Number.isInteger(opts.keep) && /** @type {number} */ (opts.keep) >= 1 ? /** @type {number} */ (opts.keep) : 2;
  const dir = require('path').dirname(file);
  const base = require('path').basename(file).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const patterns = opts.patterns || [
    new RegExp(`^${base}\\.pre-migrate-\\d+$`),
    new RegExp(`^${base}\\.pre-upgrade-[^.]+\\.bak$`),
  ];
  let entries;
  try { entries = io.readdirSync(dir); } catch (_e) { return []; }
  const matches = /** @type {string[]} */ (entries).filter((name) => patterns.some((p) => p.test(name))).sort();
  const toRemove = matches.slice(0, Math.max(0, matches.length - keep));
  for (const name of toRemove) {
    try { io.unlinkSync(require('path').join(dir, name)); } catch (_e) { void _e; }
  }
  return matches.slice(toRemove.length);
}

/**
 * 安全读 JSON：损坏时备份 .bak 后返回 null（不清空原文件，等下次写入覆盖）
 * @param {string} file - 目标文件绝对路径
 * @param {Object} [opts]
 * @param {boolean} [opts.backupOnCorrupt=true] - parse 失败时备份 file.bak
 * @returns {{ ok: boolean, data?: *, empty?: boolean }} ok=false 表示损坏；空文件/不存在时 empty=true
 */
function safeReadJson(file, opts = {}) {
  const { backupOnCorrupt = true } = opts;
  let raw;
  try {
    raw = fs.readFileSync(file, 'utf8');
  } catch (e) {
    if (_codeOf(e) === 'ENOENT') return { ok: true, empty: true };
    throw e;
  }
  if (!raw.trim()) return { ok: true, empty: true };
  try {
    return { ok: true, data: JSON.parse(raw) };
  } catch (e) {
    if (backupOnCorrupt) {
      try {
        fs.copyFileSync(file, file + '.bak');
      } catch (bakE) {
        // 备份失败不阻断读取流程
      }
    }
    return { ok: false, empty: false };
  }
}

module.exports = {
  atomicWriteJson, safeReadJson, atomicWriteJsonAsync, safeReadJsonAsync,
  cleanupOrphanTemps, prunePreUpgradeBackups, RETRYABLE_CODES, DEFAULT_RETRY_DELAYS,
};

/**
 * 原子写 JSON（异步版）：tmp + rename，语义与 atomicWriteJson 完全一致
 * （同步与异步共用同一份退避重试策略：EPERM/EBUSY 有上限重试，其余错误首轮即抛）。
 *
 * 主进程 UI 线程的默认选择。曾经这条路径只有一次尝试，而同步路径有 3 档退避：
 * 同一个「原子写」保证在两处实现里漂成两种行为，Windows 上被 AV/索引器短暂占用
 * 时异步路径直接报错、同步路径却能过 —— 调用方以为两者等价。现在两条路径共用
 * 同一份 RETRYABLE_CODES 与 DEFAULT_RETRY_DELAYS，并有一条对照测试逐项比对等待序列。
 * @param {string} file
 * @param {*} data
 * @param {number} [space=2]
 * @param {{fs?: any, wait?: (ms:number)=>void|Promise<void>, retryDelays?: number[]}} [opts]
 */
async function atomicWriteJsonAsync(file, data, space = 2, opts = {}) {
  const fsp = opts.fs || require('fs').promises;
  const wait = opts.wait || ((ms) => new Promise((resolve) => setTimeout(resolve, ms)));
  const delays = Array.isArray(opts.retryDelays) ? opts.retryDelays : DEFAULT_RETRY_DELAYS;
  const tmp = file + '.tmp';
  const content = JSON.stringify(data, null, space);
  let lastErr = null;
  for (let attempt = 0; attempt <= delays.length; attempt++) {
    try {
      await fsp.writeFile(tmp, content, 'utf8');
      await fsp.rename(tmp, file);
      return;
    } catch (e) {
      lastErr = e;
      // 与同步版同一口径：无论 ENOSPC/EPERM/EBUSY 还是 rename 前被强杀，都不留半截 .tmp
      try { await fsp.unlink(tmp); } catch (_e) { void _e; }
      if (!RETRYABLE_CODES.has(_codeOf(e)) || attempt >= delays.length) break;
      try { await wait(delays[attempt]); } catch (_e) { void _e; }
    }
  }
  throw lastErr;
}

/**
 * 安全读 JSON（异步版）：损坏时备份 .bak 后返回 { ok:false }
 * @param {string} file
 * @param {Object} [opts]
 * @param {boolean} [opts.backupOnCorrupt=true]
 * @returns {Promise<{ ok: boolean, data?: *, empty?: boolean }>}
 */
async function safeReadJsonAsync(file, opts = {}) {
  const fsp = require('fs').promises;
  const { backupOnCorrupt = true } = opts;
  let raw;
  try {
    raw = await fsp.readFile(file, 'utf8');
  } catch (e) {
    if (_codeOf(e) === 'ENOENT') return { ok: true, empty: true };
    throw e;
  }
  if (!raw.trim()) return { ok: true, empty: true };
  try {
    return { ok: true, data: JSON.parse(raw) };
  } catch (e) {
    if (backupOnCorrupt) {
      try {
        await fsp.copyFile(file, file + '.bak');
      } catch (bakE) {
        // 备份失败不阻断读取流程
      }
    }
    return { ok: false, empty: false };
  }
}
