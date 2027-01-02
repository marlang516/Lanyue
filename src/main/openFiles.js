'use strict';
/**
 * 系统「用揽乐打开」：收集来自启动参数 / 第二实例 / macOS open-file 的音频文件路径。
 *
 * 时间线问题：Windows 双击关联文件时，路径在渲染层就绪之前就进了 argv；
 * 用户在应用运行中双击另一个文件时，新进程走 second-instance 把 commandLine
 * 交给已运行的实例。两条路都先攒进 pending，等渲染层调用 drain-opened-files
 * 认领后再清空；渲染层就绪之后到达的路径才直接推送 open-audio-files 事件。
 */
const path = require('path');
const { isAudioExt } = require('../shared/audioExtensions');

const MAX_PENDING = 200;
const URI_SCHEME_RE = /^(file|https?|data|javascript|ftp|smb|ms-|mailto):/i;

/** @param {unknown} p */
function isAudioPath(p) {
  if (typeof p !== 'string' || !p.trim()) return false;
  if (URI_SCHEME_RE.test(p.trim())) return false;
  return isAudioExt(p.trim());
}

/**
 * 从命令行里挑出真实存在的音频文件路径。
 * @param {unknown} argv
 * @param {{ cwd?: string, appPath?: string, isFile?: (p: string) => boolean }} [opts]
 * @returns {string[]}
 */
function extractAudioPaths(argv, opts = {}) {
  const list = Array.isArray(argv) ? argv : [];
  const cwd = opts.cwd || process.cwd();
  const appPath = opts.appPath ? path.resolve(opts.appPath) : '';
  // 默认不做同步 stat：second-instance 在运行期调用本函数，主进程即 UI 线程，
  // 网络盘上的同步 stat 会冻窗。是否存在/可读由后续异步导入阶段判定。
  const isFile = typeof opts.isFile === 'function' ? opts.isFile : () => true;

  const out = [];
  const seen = new Set();
  const isWin = process.platform === 'win32';
  for (const raw of list) {
    if (typeof raw !== 'string') continue;
    // Windows 文件关联把路径放在 argv 里；去掉外壳可能带回的引号
    const arg = raw.trim().replace(/^"(.*)"$/, '$1');
    if (!arg || arg.startsWith('-') || arg === '.' || arg === '..') continue;
    const resolved = path.isAbsolute(arg) ? path.normalize(arg) : path.resolve(cwd, arg);
    if (appPath && resolved === appPath) continue;
    if (!isAudioPath(resolved)) continue;
    if (!isFile(resolved)) continue;
    const key = isWin ? resolved.toLowerCase() : resolved;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(resolved);
  }
  return out;
}

/**
 * @param {{ app?: { on: (channel: string, listener: (event: unknown, filePath: unknown) => void) => void }, logger?: { warn?: (...a: any[]) => void }, send?: (payload: { paths: string[] }) => void }} [opts]
 */
function createOpenFiles({ app, logger, send } = {}) {
  /** @type {string[]} */
  let pending = [];
  let ready = false;

  /** @param {unknown} paths */
  function queuePaths(paths) {
    const add = (Array.isArray(paths) ? paths : [])
      .filter((p) => typeof p === 'string' && p && isAudioPath(p));
    if (!add.length) return;
    if (ready) {
      try {
        if (typeof send === 'function') send({ paths: add });
      } catch (e) {
        if (logger && typeof logger.warn === 'function') {
          logger.warn('[openFiles] 推送打开文件失败:', e instanceof Error ? e.message : e);
        }
      }
      return;
    }
    for (const p of add) {
      if (!pending.includes(p)) pending.push(p);
    }
    if (pending.length > MAX_PENDING) pending = pending.slice(-MAX_PENDING);
  }

  /**
   * @param {unknown} argv
   * @param {{ cwd?: string, appPath?: string, isFile?: (p: string) => boolean }} [opts]
   */
  function queueArgv(argv, opts) {
    queuePaths(extractAudioPaths(argv, opts));
  }

  /**
   * @param {unknown} commandLine
   * @param {string} [workingDirectory]
   */
  function queueCommandLine(commandLine, workingDirectory) {
    queueArgv(commandLine, { cwd: workingDirectory || process.cwd() });
  }

  /** 渲染层订阅就绪后认领积压；只交付一次。 */
  function drain() {
    ready = true;
    const paths = pending;
    pending = [];
    return paths;
  }

  /** 页面刷新/重载开始：新渲染层还没订阅，期间到达的路径先攒回 pending。 */
  function reset() {
    ready = false;
  }

  if (app && typeof app.on === 'function') {
    // macOS：Dock 图标拖文件 / Finder 双击都走 open-file（可在 ready 前触发）
    app.on('open-file', (event, filePath) => {
      const ev = /** @type {{ preventDefault?: () => void }|null|undefined} */ (event);
      if (ev && typeof ev.preventDefault === 'function') ev.preventDefault();
      if (isAudioPath(filePath)) queuePaths([filePath]);
    });
  }

  return { queuePaths, queueArgv, queueCommandLine, drain, reset };
}

module.exports = { isAudioPath, extractAudioPaths, createOpenFiles, MAX_PENDING };
