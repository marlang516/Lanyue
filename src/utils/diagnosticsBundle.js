'use strict';

/**
 * 诊断包构建器（纯逻辑 + 注入式 IO，零 electron 依赖）
 *
 * 安全铁律：
 *   1. 设置摘要只走**正白名单**（SAFE_PREF_SUMMARY_KEYS）——不靠黑名单猜哪些敏感，
 *      新增的 Cookie / token / 路径 / 模板 / 播放记录键天然不进包；
 *   2. 所有对象字段过 redactValue（键名敏感值整体抹除 + 字符串过 redactText）；
 *   3. 日志行在写入前已脱敏一次，入包前**逐行再过一遍 redactText**（纵深防御）；
 *   4. 输出为单个可读 .txt：用户能直接在记事本里审阅后再发给开发者，格式零解析风险；
 *   5. 日志尾部读取按偏移只读末段字节（上限 128 KiB/文件），不整文件读进主进程内存。
 */

const fsp = require('node:fs/promises');
const { redactText, redactValue, isSensitiveKey } = require('./redact');

/** 允许进诊断包的非敏感设置键白名单（不含路径、命名模板、播放记录、任何凭据/URL） */
const SAFE_PREF_SUMMARY_KEYS = Object.freeze([
  'theme', 'language', 'quality', 'playerVolume', 'playbackRate', 'lyricOffset',
  'crossfadeMs', 'singleSourceHandoff', 'coverParticles', 'spectrumAtmosphere',
  'heartbeatEnabled', 'betaUpdatesEnabled', 'concurrency', 'maxAttempts', 'speedLimit', 'notifications',
  'crossSourceAutoFallback', 'clipboardWatch', 'eqBypass',
]);

const MAX_LOG_BYTES_PER_FILE = 128 * 1024; // 128 KiB
const MAX_LOG_CHARS_PER_FILE = 60 * 1000; // 防中文多字节字符解码后字符数仍过大

/**
 * 从偏移处只读文件尾部，不整文件读入内存。
 * @param {string} filePath
 * @param {number} [maxBytes]
 * @returns {Promise<string|null>} 文件不存在/不可读返回 null
 */
async function readLogTail(filePath, maxBytes = MAX_LOG_BYTES_PER_FILE) {
  if (!filePath || typeof filePath !== 'string') return null;
  /** @type {import('node:fs/promises').FileHandle|null} */
  let handle = null;
  try {
    handle = await fsp.open(filePath, 'r');
    const st = await handle.stat();
    if (!st.size) return '';
    const len = Math.min(st.size, maxBytes);
    const start = Math.max(0, st.size - len);
    const buf = Buffer.alloc(len);
    const { bytesRead } = await handle.read(buf, 0, len, start);
    let text = buf.toString('utf8', 0, bytesRead);
    // 从半行起读时丢掉第一行残缺部分
    if (start > 0) {
      const nl = text.indexOf('\n');
      if (nl >= 0) text = text.slice(nl + 1);
    }
    return text;
  } catch (_e) {
    return null;
  } finally {
    if (handle) {
      try { await handle.close(); } catch (_e) { /* 关闭失败不影响已读内容 */ }
    }
  }
}

/**
 * 组装纯文本诊断包。
 * @param {Object} input
 * @param {string} [input.generatedAt] ISO 时间
 * @param {Object} [input.appInfo] 版本与运行环境（无凭据）
 * @param {Array<{id?: string, platform?: string, name?: string, label?: string}>} [input.platforms] [{ id, name }]
 * @param {string[]} [input.loggedInSources] 已登录平台 id（小写）
 * @param {Object} [input.prefsAll] 全量偏好（函数内部只挑白名单）
 * @param {Object} [input.historyStats] 下载历史统计数值
 * @param {Object} [input.crashInfo] 崩溃/异常退出摘要（计数 + 转储文件名，无绝对路径）
 * @param {Array<{label:string, content:string|null}>} [input.logs] 日志段
 * @returns {string}
 */
function buildDiagnosticsText(input = {}) {
  const generatedAt = input.generatedAt || new Date().toISOString();
  const appInfo = redactValue(input.appInfo || {});

  const loggedSet = new Set(
    (Array.isArray(input.loggedInSources) ? input.loggedInSources : [])
      .map((s) => String(s || '').trim().toLowerCase())
      .filter(Boolean),
  );
  const platforms = (Array.isArray(input.platforms) ? input.platforms : []).map((p) => {
    const id = String((p && (p.id || p.platform)) || '').toLowerCase();
    const name = String((p && (p.name || p.label)) || id);
    return { id, name, loggedIn: loggedSet.has(id) };
  });

  const rawPrefs = /** @type {Record<string, unknown>} */ ((input.prefsAll && typeof input.prefsAll === 'object') ? input.prefsAll : {});
  /** @type {Record<string, unknown>} */
  const prefSummary = {};
  for (const k of SAFE_PREF_SUMMARY_KEYS) {
    if (!Object.prototype.hasOwnProperty.call(rawPrefs, k)) continue;
    if (isSensitiveKey(k)) continue;
    prefSummary[k] = redactValue(rawPrefs[k]);
  }

  const historyStats = redactValue(
    (input.historyStats && typeof input.historyStats === 'object') ? input.historyStats : {},
  );

  // FR-E2：崩溃摘要只保留计数、文件名、大小与时间；文件路径一律不出现。
  const rawCrash = /** @type {{bootCount?: unknown, unexpectedExits?: unknown, lastUncleanAt?: string|null, lastCleanExitAt?: string|null, dumpCount?: unknown, dumps?: unknown}} */ (
    (input.crashInfo && typeof input.crashInfo === 'object') ? input.crashInfo : {}
  );
  const crashSummary = redactValue({
    bootCount: Number(rawCrash.bootCount) || 0,
    unexpectedExits: Number(rawCrash.unexpectedExits) || 0,
    lastUncleanAt: rawCrash.lastUncleanAt || null,
    lastCleanExitAt: rawCrash.lastCleanExitAt || null,
    dumpCount: Number(rawCrash.dumpCount) || 0,
    dumps: (Array.isArray(rawCrash.dumps) ? rawCrash.dumps : []).slice(0, 10).map((d) => {
      const dump = /** @type {{name?: unknown, size?: unknown, mtime?: unknown}|null|undefined} */ (d);
      return {
        name: String((dump && dump.name) || ''),
        size: Number((dump && dump.size) || 0),
        mtime: (dump && dump.mtime) || null,
      };
    }),
  });

  const parts = [
    '揽乐 Lanyue 诊断包',
    `生成时间: ${generatedAt}`,
    '说明: 本文件已自动脱敏，发送前请自行检查内容。',
    '',
    '==== 运行环境 ====',
    JSON.stringify(appInfo, null, 2),
    '',
    '==== 音源与登录状态（仅平台 id 与布尔值，不含 Cookie） ====',
    JSON.stringify(platforms, null, 2),
    '',
    '==== 设置摘要（非敏感白名单） ====',
    JSON.stringify(prefSummary, null, 2),
    '',
    '==== 下载历史统计 ====',
    JSON.stringify(historyStats, null, 2),
    '',
    '==== 崩溃与异常退出（本地转储，未上传任何服务器） ====',
    JSON.stringify(crashSummary, null, 2),
  ];

  const logs = Array.isArray(input.logs) ? input.logs : [];
  for (const seg of logs) {
    parts.push('', `==== ${seg && seg.label ? seg.label : '日志'} ====`);
    if (!seg || seg.content == null) {
      parts.push('（日志文件不可用或尚未生成）');
      continue;
    }
    const tail = seg.content.length > MAX_LOG_CHARS_PER_FILE
      ? seg.content.slice(seg.content.length - MAX_LOG_CHARS_PER_FILE)
      : seg.content;
    parts.push(tail.split(/\r?\n/).map((line) => redactText(line)).join('\n'));
  }
  return parts.join('\n');
}

/**
 * 生成本地可读时间戳（用于默认文件名）
 * @param {Date} d
 */
function stampLocal(d) {
  /** @param {number} n */
  const pad = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}`;
}

/**
 * 导出诊断包编排（所有外部副作用经 ports 注入）。
 * @param {Object} ports
 * @returns {Promise<{success: boolean, canceled?: boolean, path?: string, bytes?: number, error?: string}>}
 */
async function exportDiagnosticsFlow(ports = {}) {
  const p = /** @type {Record<string, any>} */ (ports);
  if (typeof p.showSaveDialog !== 'function') {
    return { success: false, error: 'DIALOG_UNAVAILABLE' };
  }

  const now = typeof p.now === 'function' ? p.now() : new Date();
  try {
    const picked = await p.showSaveDialog({
      title: '导出诊断包',
      defaultPath: `lanyue-diagnostics-${stampLocal(now)}.txt`,
      filters: [{ name: 'Text', extensions: ['txt'] }],
    });
    if (!picked || picked.canceled || !picked.filePath) {
      return { success: false, canceled: true };
    }

    const readTail = typeof p.readLogTailFn === 'function' ? p.readLogTailFn : readLogTail;
    const logPaths = typeof p.getLogPaths === 'function' ? (p.getLogPaths() || []) : [];
    const logs = [];
    const labels = ['主日志（尾部）', '上一轮滚动日志（尾部）'];
    for (let i = 0; i < logPaths.length; i++) {
      const lp = logPaths[i];
      if (!lp) continue;
      logs.push({
        label: labels[i] || `日志文件 ${i + 1}`,
        content: await readTail(lp),
      });
    }

    const appInfo = typeof p.getAppInfo === 'function' ? p.getAppInfo() : {};
    const platforms = typeof p.listPlatforms === 'function' ? await p.listPlatforms() : [];
    const loggedInSources = typeof p.getLoggedInSources === 'function' ? p.getLoggedInSources() : [];
    const prefsAll = typeof p.getPrefsAll === 'function' ? p.getPrefsAll() : {};
    const historyStats = typeof p.getHistoryStats === 'function' ? p.getHistoryStats() : {};
    const crashInfo = typeof p.getCrashInfo === 'function' ? p.getCrashInfo() : {};

    const text = buildDiagnosticsText({
      generatedAt: now.toISOString(),
      appInfo,
      platforms,
      loggedInSources,
      prefsAll,
      historyStats,
      crashInfo,
      logs,
    });

    await p.writeText(picked.filePath, text);
    return { success: true, path: picked.filePath, bytes: Buffer.byteLength(text, 'utf8') };
  } catch (e) {
    const msg = (e instanceof Error && e.message) || String(e);
    return { success: false, error: redactText(msg) };
  }
}

module.exports = {
  SAFE_PREF_SUMMARY_KEYS,
  readLogTail,
  buildDiagnosticsText,
  exportDiagnosticsFlow,
};
