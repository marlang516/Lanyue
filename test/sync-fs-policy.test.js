/**
 * 主进程同步 fs 防新增守卫（P3）
 *
 * 铁律（CONTRIBUTING.md §1）：主进程即 UI 线程，文件 IO 必须异步；
 * 例外只有应用启动早期与退出路径，且必须在源码注释写明理由、在此登记豁免。
 *
 * 本守卫做四件事：
 *   1. 扫描 src/main、src/utils、src/api、src/shared 全部 .js/.ts/.cjs/.mjs，
 *      同时识别 fs.*Sync 方法、藏在同步助手后的调用（atomicWriteJson/safeReadJson/
 *      cleanupOrphanTemps/prunePreUpgradeBackups/findDownloaded/prefs.flush/flushSyncOnExit），
 *      以及同样阻塞主线程的 node:sqlite DatabaseSync 与 child_process 的
 *      execSync/execFileSync/spawnSync（P1-2 补盲：这类调用不会进 fs 扫描面）；
 *   2. 自测扫描器本身能抓违规、会忽略注释与 *Async 变体，防止扫描器坏了还一路绿；
 *   3. 豁免清单逐文件逐方法登记精确次数 + 非空理由，少一次（过期）或多一次（偷偷新增）都判红；
 *   4. 任何未登记命中直接失败，并提示应改用异步 fs / atomicWriteJsonAsync / safeReadJsonAsync。
 */

const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const SCAN_ROOTS = ['src/main', 'src/utils', 'src/api', 'src/shared'];
const EXT_RE = /\.(js|ts|cjs|mjs)$/;

const SYNC_METHODS = [
  'readFileSync', 'writeFileSync', 'existsSync', 'statSync', 'lstatSync',
  'realpathSync', 'readdirSync', 'renameSync', 'unlinkSync', 'rmSync',
  'mkdirSync', 'copyFileSync', 'appendFileSync', 'readlinkSync', 'openSync',
  'writeSync', 'readSync', 'closeSync', 'truncateSync', 'chmodSync',
  'symlinkSync', 'cpSync', 'accessSync', 'mkdtempSync', 'opendirSync', 'rmdirSync',
];

// 同步助手都是同步 fs 的包装：用调用形态检测，*/Async 变体因函数名不同不会被误伤。
const SYNC_HELPERS = [
  { name: 'helper:atomicWriteJson', re: /\batomicWriteJson\s*\(/g },
  { name: 'helper:safeReadJson', re: /\bsafeReadJson\s*\(/g },
  { name: 'helper:cleanupOrphanTemps', re: /\bcleanupOrphanTemps\s*\(/g },
  { name: 'helper:prunePreUpgradeBackups', re: /\bprunePreUpgradeBackups\s*\(/g },
  { name: 'helper:findDownloaded', re: /\bfindDownloaded\s*\(/g },
  { name: 'helper:prefs.flush', re: /\bprefs\.flush\s*\(/g },
  { name: 'helper:flushSyncOnExit', re: /\bflushSyncOnExit\s*\(/g },
];

// 非 fs 但同样在主进程 UI 线程上同步阻塞的 API（P1-2 补盲）：
// DatabaseSync 每条语句同步读写磁盘；child_process 的同步变体阻塞到子进程结束。
const BLOCKING_SYNC_APIS = ['DatabaseSync', 'execSync', 'execFileSync', 'spawnSync'];

const SYNC_APIS = [
  ...SYNC_METHODS.map((name) => ({ name, re: new RegExp(`\\b${name}\\b`, 'g') })),
  ...BLOCKING_SYNC_APIS.map((name) => ({ name, re: new RegExp(`\\b${name}\\b`, 'g') })),
  ...SYNC_HELPERS,
];

/** 去掉 // 与 /* * / 注释，保留字符串字面量内容（避免把说明文字里的名字当成调用） */
function stripComments(src) {
  let out = '';
  let i = 0;
  const n = src.length;
  let state = 0; // 0 code, 1 line comment, 2 block comment, else quote char
  while (i < n) {
    const c = src[i];
    const d = src[i + 1];
    if (state === 0) {
      if (c === '/' && d === '/') { state = 1; i += 2; continue; }
      if (c === '/' && d === '*') { state = 2; i += 2; continue; }
      if (c === "'" || c === '"' || c === '`') { state = c; out += c; i++; continue; }
      out += c; i++; continue;
    }
    if (state === 1) {
      if (c === '\n') { state = 0; out += c; }
      i++; continue;
    }
    if (state === 2) {
      if (c === '*' && d === '/') { state = 0; i += 2; } else { i++; }
      continue;
    }
    out += c;
    if (c === '\\' && i + 1 < n) { out += src[i + 1]; i += 2; continue; }
    if (c === state) state = 0;
    i++;
  }
  return out;
}

/** @param {string} source @returns {Record<string, number>} */
function scanSource(source) {
  const code = stripComments(source);
  /** @type {Record<string, number>} */
  const counts = {};
  for (const api of SYNC_APIS) {
    const m = code.match(api.re);
    if (m && m.length) counts[api.name] = m.length;
  }
  return counts;
}

function walk(dirRel, out = []) {
  for (const ent of fs.readdirSync(path.join(ROOT, dirRel), { withFileTypes: true })) {
    const rel = path.posix.join(dirRel, ent.name);
    if (ent.isDirectory()) walk(rel, out);
    else if (EXT_RE.test(ent.name)) out.push(rel);
  }
  return out;
}

function scanTree() {
  const files = [];
  for (const root of SCAN_ROOTS) walk(root, files);
  files.sort();
  /** @type {Record<string, Record<string, number>>} */
  const result = {};
  for (const rel of files) {
    result[rel] = scanSource(fs.readFileSync(path.join(ROOT, rel), 'utf8'));
  }
  return { files, result };
}

/**
 * 豁免登记表：每一条都必须有非空理由，并精确匹配实际命中次数。
 * 新增同步调用 → 多出来的次数会让「精确匹配」判红；删掉旧调用 → 过期条目也判红。
 * 不允许用通配文件名或 0 次占位。
 */
const EXEMPTIONS = [
  {
    file: 'src/main/crash.js',
    counts: { mkdirSync: 1 },
    reason: '启动早期：initCrashReporter 在 app ready 之前同步建 CrashDumps 目录，失败会降级到默认目录',
  },
  {
    file: 'src/main/createWindow.js',
    counts: { existsSync: 1, statSync: 1, realpathSync: 3 },
    reason: '启动期 resolveRendererEntry 一次性入口校验 + _realpathForNav 为 will-navigate 同步安全闸（真实路径比对入口，fail-closed）',
  },
  {
    file: 'src/main/downloadQueue/persist.js',
    counts: { 'helper:atomicWriteJson': 1 },
    reason: '退出路径：writeQueueNowSync（atomicWriteJson）仅供 flush()/dispose 退出冲刷；运行期走 atomicWriteJsonAsync 串行写链',
  },
  {
    file: 'src/main/index.js',
    counts: { 'helper:prefs.flush': 1, 'helper:flushSyncOnExit': 3 },
    reason: '退出路径：flushBeforeExit 同步调用 prefs.flush()/logger.flushSyncOnExit()；uncaughtException 与启动失败 catch 也属退出兜底',
  },
  {
    file: 'src/main/ipc/senderTrust.js',
    counts: { realpathSync: 1 },
    reason: 'IPC 来源安全闸必须同步判定（send 通道不能 await），按路径缓存 realpath，稳态零触盘',
  },
  {
    file: 'src/main/playQueue.js',
    counts: { 'helper:atomicWriteJson': 1 },
    reason: '退出路径：flushPlayQueueNow（atomicWriteJson）仅退出冲刷；运行期防抖落盘走 flushPlayQueueAsync',
  },
  {
    file: 'src/main/sessionMarker.js',
    counts: { readFileSync: 1, writeFileSync: 2, renameSync: 2 },
    reason: '同步 fs 端口只服务启动 beginSession 与退出 markCleanExit；运行期诊断包已改用 readStateAsync/readSummaryAsync/listCrashDumpsAsync',
  },
  {
    file: 'src/main/updater.js',
    counts: { existsSync: 1, readFileSync: 1 },
    reason: '启动早期：initUpdater 一次性探测并读入 app-update.yml 注入内存缓存，运行期 updateMirror 不再触盘',
  },
  {
    file: 'src/utils/atomicFile.js',
    counts: {
      readFileSync: 1, writeFileSync: 1, readdirSync: 2, renameSync: 1, unlinkSync: 3, copyFileSync: 1,
      'helper:atomicWriteJson': 1, 'helper:safeReadJson': 1,
      'helper:cleanupOrphanTemps': 1, 'helper:prunePreUpgradeBackups': 1,
    },
    reason: '单一事实来源的同步变体实现本身，只被上述启动/退出豁免与单测故障注入使用；新运行期调用方会被本守卫拦截',
  },
  {
    file: 'src/utils/config.js',
    counts: { readFileSync: 1, writeFileSync: 1, renameSync: 1 },
    reason: 'test-only：ConfigManager 在主进程生产 src 无任何调用方，仅 test/config-manager.test.js 使用；保留旧同步接口兼容单测',
  },
  {
    file: 'src/utils/cookieStore.js',
    counts: { readFileSync: 1 },
    reason: '启动早期：get() 必须同步，首次读 cookies.json 由 app.whenReady 早期 setCookieStore→store.get("qq") 触发，之后命中内存缓存；运行期 set/clear 已走 atomicWriteJsonAsync',
  },
  {
    file: 'src/utils/history.js',
    counts: { existsSync: 2, renameSync: 4, 'helper:safeReadJson': 1, 'helper:findDownloaded': 1, DatabaseSync: 2 },
    reason: '启动早期：init 时 _importLegacy/损坏库重建的 exists/rename/safeReadJson；findDownloaded 同步版仅旧公开契约与单测基准，生产调用方由 P2-9 守卫改用 findDownloadedAsync；DatabaseSync：同步 SQLite 连接（P0-1 已事务化 + synchronous=NORMAL 控制单次写耗时，整类 API 异步化另立 P2 评估）',
  },
  {
    file: 'src/utils/logger.js',
    counts: { mkdirSync: 1, appendFileSync: 1, 'helper:flushSyncOnExit': 1 },
    reason: '退出路径：flushSyncOnExit 仅在退出/启动失败兜底时同步 mkdir/append 日志缓冲',
  },
  {
    file: 'src/utils/prefs.js',
    counts: {
      existsSync: 2, copyFileSync: 1,
      'helper:atomicWriteJson': 2, 'helper:safeReadJson': 1,
      'helper:cleanupOrphanTemps': 1, 'helper:prunePreUpgradeBackups': 1,
    },
    reason: '启动早期首次加载与 schema 迁移（main 启动读取目录偏好触发）+ 退出路径 flush()；运行期 set 防抖与 flushAsync 已走 atomicWriteJsonAsync 串行写链',
  },
  {
    file: 'src/utils/realpathContain.js',
    counts: { realpathSync: 3, readlinkSync: 1 },
    reason: '同步安全判据：realpath/readlink 必须在落盘或放行前同步给出包含判定，失败 fail-closed；只解析路径不读写文件内容',
  },
  {
    file: 'src/api/pluginRegistry.js',
    counts: { existsSync: 1, statSync: 1, readdirSync: 1 },
    reason: '启动早期：模块装配期（app ready 之前）一次性探测平台目录并 readdir 加载 manifest，运行期不再触盘',
  },
];

const SCAN = scanTree();

function actualFor(file) {
  const counts = SCAN.result[file];
  if (!counts) return null;
  return Object.fromEntries(Object.entries(counts).sort(([a], [b]) => a.localeCompare(b)));
}

function sorted(obj) {
  return Object.fromEntries(Object.entries(obj).sort(([a], [b]) => a.localeCompare(b)));
}

test('同步 fs 扫描器自测：抓得到同步方法、阻塞 API 与隐藏助手，忽略注释与 Async 变体', () => {
  const hits = scanSource([
    "// 注释里的 fs.readFileSync 不算",
    "/* atomicWriteJson(fp, data) 块注释不算 */",
    "const x = fs.readFileSync('a');",
    "fs.promises.readFile('b');",
    "atomicWriteJsonAsync('c', {});",
    "safeReadJsonAsync('d');",
    "atomicWriteJson('e', {});",
    "if (prefs.flush()) {}",
    "logger.flushSyncOnExit();",
    "const { DatabaseSync } = require('node:sqlite');",
    "new DatabaseSync('history.db');",
    "child_process.execSync('git status');",
    "cp.execFileSync('x');",
    "spawnSync('node', ['-v']);",
    "execFile('x');",
    "spawn('node');",
  ].join('\n'));
  assert.deepStrictEqual(hits, {
    readFileSync: 1,
    DatabaseSync: 2,
    execSync: 1,
    execFileSync: 1,
    spawnSync: 1,
    'helper:atomicWriteJson': 1,
    'helper:prefs.flush': 1,
    'helper:flushSyncOnExit': 1,
  });
});

test('同步 fs 扫描面完整：四个目录都真实扫描到文件（防止路径错误导致空转）', () => {
  assert.ok(SCAN.files.length >= 150, `扫描文件数过少（${SCAN.files.length}），疑似扫描根失效`);
  for (const needle of ['src/utils/prefs.js', 'src/main/ipc/senderTrust.js', 'src/api/pluginRegistry.js']) {
    assert.ok(SCAN.files.includes(needle), `扫描面遗漏 ${needle}`);
  }
});

test('豁免清单逐条合法且精确匹配实际命中（新增或过期都会判红）', () => {
  const seen = new Set();
  for (const item of EXEMPTIONS) {
    assert.ok(!seen.has(item.file), `豁免文件重复登记: ${item.file}`);
    seen.add(item.file);
    assert.ok(typeof item.reason === 'string' && item.reason.trim().length >= 12, `${item.file} 必须有非空豁免理由`);
    assert.ok(item.counts && Object.keys(item.counts).length > 0, `${item.file} 必须精确登记命中方法`);
    for (const [api, n] of Object.entries(item.counts)) {
      assert.ok(Number.isInteger(n) && n > 0, `${item.file} ${api} 豁免次数必须是正整数`);
    }
    const actual = actualFor(item.file);
    assert.ok(actual, `${item.file} 已不存在或不再含同步 fs 调用，请删除过期豁免`);
    assert.deepStrictEqual(
      actual,
      sorted(item.counts),
      `${item.file} 同步 fs 命中与豁免登记不一致：请改用异步实现，或同步更新豁免表并保持理由准确`,
    );
  }
});

test('非豁免文件不得出现同步 fs 方法与隐藏同步助手调用（P3 防新增）', () => {
  const allowed = new Set(EXEMPTIONS.map((e) => e.file));
  const violations = [];
  for (const [file, counts] of Object.entries(SCAN.result)) {
    if (allowed.has(file)) continue;
    for (const [api, n] of Object.entries(counts)) {
      violations.push(`${file} :: ${api} x${n}`);
    }
  }
  assert.deepStrictEqual(
    violations,
    [],
    '发现未登记的同步 fs / 阻塞同步 API / 隐藏同步助手调用：主进程即 UI 线程，请改用 fs.promises / utils/fsAsync / atomicWriteJsonAsync / safeReadJsonAsync（child_process 用异步版，SQLite 读写避免新增 DatabaseSync）；确属启动早期或退出路径的，须在源码注释写明理由并登记 EXEMPTIONS',
  );
});
