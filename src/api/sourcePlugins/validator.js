/**
 * 用户音源插件 · 静态分析器
 *
 * 导入用户音源脚本前后共四道闸：
 *   1. 本文件：静态扫描危险原语（在执行前拒绝）
 *   2. runtime.js：vm 沙箱（codeGeneration.strings=false）+ 调用超时 + 输出限额
 *   3. hostApi.js：脚本只能经白名单 host 方法触网，域名必须先在 manifest 声明
 *   4. request.js：SSRF 防护 + 逐跳重定向校验
 *
 * 判定原则：宁可误杀，不可放行。注释与字符串里的危险词不误判。
 */

'use strict';

/**
 * 危险原语：出现即拒绝，每条附「为什么必须拦」。
 * @type {Array<{pattern: RegExp, name: string, reason: string}>}
 */
const BLOCKED_PATTERNS = [
  { pattern: /\bfetch\s*\(/, name: 'fetch', reason: '直接触网会绕开 host 白名单与 SSRF 防护' },
  { pattern: /\bXMLHttpRequest\b/, name: 'XMLHttpRequest', reason: '同 fetch，直接触网绕开白名单' },
  { pattern: /\bWebSocket\b/, name: 'WebSocket', reason: 'WebSocket 同样可直接触网' },
  { pattern: /\bEventSource\b/, name: 'EventSource', reason: 'SSE 同样可直接触网' },
  { pattern: /\bimport\s*\(/, name: '动态 import()', reason: '动态 import 可加载任意模块' },
  { pattern: /\brequire\s*\(/, name: 'require()', reason: 'require 可加载 Node 内置模块（fs / child_process）' },
  { pattern: /\bimport\s+[{*\sA-Za-z_$](?:.|\n){0,120}?\bfrom\s+['"]/, name: '静态 import', reason: '静态 import 同样可加载任意模块' },
  { pattern: /\beval\s*\(/, name: 'eval()', reason: 'eval 可执行任意代码，绕过全部静态检查' },
  { pattern: /\bnew\s+Function\s*\(/, name: 'new Function()', reason: 'Function 构造器等价于 eval' },
  { pattern: /\bprocess\b\s*\./, name: 'process.', reason: 'process 可访问环境变量与退出进程' },
  { pattern: /\bglobalThis\b/, name: 'globalThis', reason: 'globalThis 是全局对象别名，可触碰全部全局' },
  { pattern: /\bglobal\b\s*\./, name: 'global.', reason: 'Node 全局对象，可触 Node API' },
  { pattern: /\bwindow\b\s*\./, name: 'window.', reason: 'window 可触浏览器全局与其它窗口权限' },
  { pattern: /\bself\b\s*\./, name: 'self.', reason: 'Worker 全局，同 window' },
  { pattern: /\bchild_process\b/, name: 'child_process', reason: '子进程执行能力，等价于提权' },
  { pattern: /\bfs\s*\./, name: 'fs.', reason: '文件系统读写' },
  { pattern: /\bBuffer\b/, name: 'Buffer', reason: 'Buffer 是 Node 全局，可用于底层 IO' },
  { pattern: /\b__dirname\b/, name: '__dirname', reason: 'Node 模块路径锚，泄露宿主文件结构' },
  { pattern: /\b__filename\b/, name: '__filename', reason: '同 __dirname' },
  { pattern: /\bconstructor\s*\.\s*constructor\b/, name: 'constructor.constructor', reason: 'Function 构造器逃逸手法' },
];

/**
 * 剥离注释（保留换行以保持行号）。
 * 不用跨行通配字符类 —— src/ 的 lint 口径禁令，改用 (?:.|\n)。
 * @param {string} src
 * @returns {string}
 */
function stripComments(src) {
  let s = String(src);
  s = s.replace(/\/\*(?:.|\n)*?\*\//g, (m) => m.replace(/[^\n]/g, ' '));
  s = s.replace(/(^|[^:])\/\/[^\n]*/g, (m, p1) => p1 + ' '.repeat(m.length - p1.length));
  return s;
}

/**
 * 剥离字符串字面量（引号保留，维持结构长度）。
 * @param {string} src
 * @returns {string}
 */
function stripStrings(src) {
  let s = String(src);
  s = s.replace(/`(?:\\.|[^`\\])*`/g, '`_`');
  s = s.replace(/'(?:\\.|[^'\\])*'/g, "'_'");
  s = s.replace(/"(?:\\.|[^"\\])*"/g, '"_"');
  return s;
}

/**
 * 扫描脚本里的危险原语。
 * @param {string} script
 * @returns {{ok: boolean, violations: Array<{line:number,name:string,reason:string}>}}
 */
function scanScript(script) {
  if (typeof script !== 'string' || !script.trim()) {
    return { ok: false, violations: [{ line: 0, name: 'empty', reason: '脚本为空' }] };
  }
  const code = stripStrings(stripComments(script));
  const lines = code.split('\n');
  const violations = [];
  for (let i = 0; i < lines.length; i++) {
    for (const p of BLOCKED_PATTERNS) {
      if (p.pattern.test(lines[i])) {
        violations.push({ line: i + 1, name: p.name, reason: p.reason });
      }
    }
  }
  return { ok: violations.length === 0, violations };
}

/** 合法 origin：只允许 scheme + 裸主机名（与 pluginRegistry.validate 同口径） */
const ORIGIN_RE = /^https?:\/\/[a-z0-9.-]+$/i;

/**
 * 把 manifest 的 hosts 规整为 origins 数组。
 * @param {unknown} hosts
 * @returns {{ok: boolean, origins: string[], errors: string[]}}
 */
function normalizeHosts(hosts) {
  const errors = [];
  let list = [];
  if (Array.isArray(hosts)) list = hosts;
  else if (hosts && typeof hosts === 'object' && Array.isArray(/** @type {any} */ (hosts).origins)) {
    list = /** @type {any} */ (hosts).origins;
  } else if (hosts == null) {
    list = [];
  } else {
    return { ok: false, origins: [], errors: ['hosts 必须是 origin 数组或 { origins: [...] }'] };
  }
  /** @type {string[]} */
  const origins = [];
  for (const raw of list) {
    const o = typeof raw === 'string' ? raw.trim() : '';
    if (!ORIGIN_RE.test(o)) {
      errors.push(`hosts 含非法项（须为 http(s)://裸主机名，不带路径/端口）: ${String(raw).slice(0, 60)}`);
      continue;
    }
    if (!origins.includes(o.toLowerCase())) origins.push(o.toLowerCase());
  }
  if (origins.length > 32) errors.push('hosts 最多声明 32 个 origin');
  return { ok: errors.length === 0, origins: origins.slice(0, 32), errors };
}

/**
 * 校验导出 manifest 的元数据与方法。
 * @param {any} manifest 脚本导出的对象
 * @param {{hostVersion?: string}} [opts]
 * @returns {{ok: boolean, errors: string[], meta?: Object}}
 */
function validateManifest(manifest, opts = {}) {
  const errors = [];
  if (!manifest || typeof manifest !== 'object' || Array.isArray(manifest)) {
    return { ok: false, errors: ['脚本必须通过 module.exports 导出一个对象'] };
  }
  const id = typeof manifest.id === 'string' ? manifest.id.trim() : '';
  if (!/^[a-z][a-z0-9_-]{1,20}$/.test(id)) {
    errors.push('id 必须为 2-21 位小写字母/数字/下划线/连字符，且以字母开头');
  }
  const name = typeof manifest.name === 'string' ? manifest.name.trim() : '';
  if (!name) errors.push('name 不能为空');
  else if (name.length > 60) errors.push('name 最长 60 个字符');

  for (const method of ['search', 'getUrl']) {
    if (typeof manifest[method] !== 'function') errors.push(`缺少必需方法 ${method}()`);
  }

  const hosts = normalizeHosts(manifest.hosts);
  errors.push(...hosts.errors);

  const minHostVersion = typeof manifest.minHostVersion === 'string' ? manifest.minHostVersion.trim() : '';
  if (minHostVersion && opts.hostVersion && compareSemver(opts.hostVersion, minHostVersion) < 0) {
    errors.push(`需要宿主版本 >= ${minHostVersion}（当前 ${opts.hostVersion}）`);
  }

  if (errors.length > 0) return { ok: false, errors };
  return {
    ok: true,
    errors: [],
    meta: {
      id,
      name,
      nameEn: typeof manifest.nameEn === 'string' && manifest.nameEn.trim() ? manifest.nameEn.trim().slice(0, 60) : name,
      version: typeof manifest.version === 'string' ? manifest.version.trim().slice(0, 32) : '0.0.0',
      origins: hosts.origins,
      minHostVersion: minHostVersion || null,
      policies: readPolicies(manifest.policies),
    },
  };
}

/**
 * @param {any} raw
 * @returns {{order:number, fallbackSource:boolean, probeable:boolean, aggregateLimit:number}}
 */
function readPolicies(raw) {
  const p = raw && typeof raw === 'object' ? raw : {};
  const order = Number.isFinite(Number(p.order)) ? Math.max(100, Math.min(999, Math.floor(Number(p.order)))) : 900;
  const aggregateLimit = Number.isFinite(Number(p.aggregateLimit))
    ? Math.max(0, Math.min(50, Math.floor(Number(p.aggregateLimit))))
    : 20;
  return {
    order,
    fallbackSource: p.fallbackSource === true,
    probeable: false,
    aggregateLimit,
  };
}

/**
 * 极简 semver 比较（只支持 x.y.z，缺位按 0）。
 * @param {string} a
 * @param {string} b
 * @returns {number}
 */
function compareSemver(a, b) {
  const pa = String(a).replace(/^v/i, '').split(/[.-]/).map((n) => parseInt(n, 10) || 0);
  const pb = String(b).replace(/^v/i, '').split(/[.-]/).map((n) => parseInt(n, 10) || 0);
  for (let i = 0; i < 3; i++) {
    const d = (pa[i] || 0) - (pb[i] || 0);
    if (d !== 0) return d;
  }
  return 0;
}

module.exports = {
  BLOCKED_PATTERNS,
  ORIGIN_RE,
  scanScript,
  normalizeHosts,
  validateManifest,
  compareSemver,
  stripComments,
  stripStrings,
};
