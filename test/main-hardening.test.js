/**
 * main-hardening.test.js — 主进程安全与观测硬化的常驻门禁
 *
 * 守护六件事（任何一项回退都应该让 CI 红）：
 *   1. 主窗口显式 sandbox: true（preload 契约走 argv，不需要 Node 集成）
 *   2. 权限护栏默认拒绝，白名单 = fullscreen + clipboard-sanitized-write
 *      （两道 handler 口径一致；clipboard-read 仍拒绝）
 *   3. crashReporter 只做本地转储（uploadToServer:false + 空 submitURL）
 *   4. 启动耗时日志 [perf] app-ready / [perf] window-ready 仍在
 *   5. session-created 给登录窗口的独立 partition 会话装同一护栏
 *   6. 渲染层入口是编译期常量（旧层删除后没有第二个候选），但仍做 realpath 越界校验
 *
 * 写法沿用 navigation-guard / open-folder-sandbox 的惯例：源码静态断言负责
 * 「结构在」；permissions.js 与 crash.js 的「行为对」用假 session / 假 electron
 * 实测（这两个模块可在 Node 里直接加载，不需要真的起 Electron）。
 * 所有扫描前先 stripComments：注释里提到 sandbox:true 不算证据。
 */

'use strict';

const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const Module = require('node:module');
const vm = require('node:vm');

const ROOT = path.join(__dirname, '..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

function stripComments(src) {
  return src
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/(^|[^:'"`\\])\/\/[^\n]*/g, '$1');
}

const INDEX = stripComments(read('src/main/index.js'));
const PERMISSIONS = stripComments(read('src/main/permissions.js'));
const CRASH = stripComments(read('src/main/crash.js'));
// M2-T5：主窗口创建与入口解析已迁至 createWindow.js
const CREATE = stripComments(read('src/main/createWindow.js'));

/** 截取 createWindow 函数体（用于把 webPreferences 断言限定在主窗口；已迁至 createWindow.js） */
function createWindowBody(src) {
  assert.ok(/function createWindow/.test(src), 'createWindow.js 必须仍有 createWindow()');
  return src;
}

/** 截取 resolveRendererEntry 函数体（LY_RENDERER_DIR 校验断言用；已迁至 createWindow.js） */
function resolveRendererEntryBody(src) {
  assert.ok(/function resolveRendererEntry/.test(src), 'createWindow.js 必须仍有 resolveRendererEntry()');
  return src;
}

/**
 * 抽取 createWindow.js 的入口解析实现，在 vm 沙箱里真跑（fs 打桩）。
 * 用于证明「包内 symlink 把入口拐出 dist 时会被拒绝」，而不是只看源码字符串。
 * （M2-T5：入口解析已迁至 createWindow.js）
 */
function loadRendererResolver() {
  const src = stripComments(read('src/main/createWindow.js'));
  const declarations = [
    [/const DIST_ROOT = [^\n]*\n/, 'DIST_ROOT'],
    [/const RENDERER_DIR = [^\n]*\n/, 'RENDERER_DIR'],
    [/const RENDERER_ENTRY = [^\n]*\n/, 'RENDERER_ENTRY'],
    [/function isStrictlyInside\([\s\S]*?\{[\s\S]*?\n\}/, 'isStrictlyInside'],
    [/function resolveRendererEntry\([\s\S]*?\{[\s\S]*?\n\}/, 'resolveRendererEntry'],
  ].map(([re, label]) => {
    const m = re.exec(src);
    assert.ok(m, `createWindow.js 缺少 ${label}（入口解析实现被改动了？）`);
    return m[0];
  }).join('\n');

  const distMain = path.join(ROOT, 'dist', 'main');
  return {
    defaultEntry: path.join(ROOT, 'dist', 'renderer', 'index.html'),
    /**
     * @param {{exists?: boolean, isFile?: boolean,
     *          realpath?: Record<string, string>, env?: Record<string, string>}} [opts]
     * @returns {{entry: string|null, warnings: string[]}}
     */
    resolveWith(opts = {}) {
      const warnings = [];
      const sandbox = {
        path,
        fs: {
          existsSync: () => opts.exists !== false,
          realpathSync: (p) => (opts.realpath && opts.realpath[p]) || p,
          statSync: () => ({ isFile: () => opts.isFile !== false }),
        },
        logger: { warn: (...args) => warnings.push(args.map(String).join(' ')) },
        process: { env: opts.env || {} },
        __dirname: distMain,
      };
      const resolver = vm.runInNewContext(`${declarations}\nresolveRendererEntry`, sandbox);
      return { entry: resolver(sandbox), warnings };
    },
  };
}

// ─── 1. index.js 结构 ────────────────────────────────────────────────
test('主窗口 webPreferences 显式开启 sandbox: true', () => {
  const body = createWindowBody(CREATE);
  assert.match(body, /webPreferences\s*:\s*\{/, '主窗口必须有 webPreferences');
  assert.match(
    body,
    /webPreferences\s*:\s*\{[\s\S]{0,600}?sandbox\s*:\s*true/,
    '主窗口 webPreferences 必须显式 sandbox: true（preload 只 require electron 内置模块）',
  );
  assert.doesNotMatch(CREATE, /sandbox\s*:\s*false/, '主进程不得重新关掉 sandbox');
});

test('app ready 后安装权限护栏（session.defaultSession）', () => {
  assert.match(
    INDEX,
    /installPermissionGuards\(\s*session\.defaultSession\s*,\s*logger\s*\)/,
    '必须在 ready 后调用 installPermissionGuards(session.defaultSession, logger)',
  );
  const ready = INDEX.indexOf('app.whenReady()');
  const call = INDEX.indexOf('installPermissionGuards(session.defaultSession');
  assert.ok(ready >= 0 && call > ready, '权限护栏必须装在 app ready 之后');
  assert.match(INDEX, /require\('electron'\)[\s\S]*?\bsession\b/, 'session 必须从 electron 解构');
});

test('session-created 覆盖登录窗口的独立分区会话', () => {
  assert.match(
    INDEX,
    /app\.on\('session-created',\s*\(s\)\s*=>\s*installPermissionGuards\(s,\s*logger\)\)/,
    "必须注册 app.on('session-created')，否则 login-<platform> 独立会话没有权限护栏",
  );
  const handler = INDEX.indexOf("app.on('session-created'");
  const ready = INDEX.indexOf('app.whenReady()');
  assert.ok(handler >= 0 && handler < ready,
    'session-created 必须在 ready 之前注册（登录窗口创建时才会创建该分区会话）');
  assert.match(INDEX, /installPermissionGuards\(session\.defaultSession/,
    'defaultSession 的安装必须保留（幂等，两条路径互不替代）');
});

test('crashReporter 在 app ready 之前初始化', () => {
  assert.match(INDEX, /const \{ initCrashReporter \} = require\('\.\/crash'\)/,
    'index.js 必须从 ./crash 引入 initCrashReporter');
  const call = INDEX.indexOf('initCrashReporter(app');
  const ready = INDEX.indexOf('app.whenReady()');
  assert.ok(call >= 0, '必须调用 initCrashReporter(app)');
  assert.ok(ready > call, 'initCrashReporter 必须早于 app.whenReady()（Electron 只在此之前挂载崩溃处理器）');
});

test('启动耗时日志：bootT0 / app-ready / window-ready', () => {
  assert.match(INDEX, /const bootT0\s*=\s*Date\.now\(\)/, '模块顶部必须有 bootT0');
  assert.match(
    INDEX,
    /app\.whenReady\(\)[\s\S]{0,300}\[perf\] app-ready \$\{Date\.now\(\) - bootT0\}ms/,
    'app ready 时必须记录 [perf] app-ready',
  );
  assert.match(
    CREATE,
    /did-finish-load'[\s\S]{0,400}\[perf\] window-ready \$\{Date\.now\(\) - bootT0\}ms/,
    '主窗口 did-finish-load 时必须记录 [perf] window-ready',
  );
});

test('渲染层入口是编译期常量，且仍做 realpath 越界校验', () => {
  const body = resolveRendererEntryBody(CREATE);
  assert.match(CREATE, /const RENDERER_DIR = path\.join\(DIST_ROOT, 'renderer'\)/,
    '渲染层目录必须是 dist/renderer（唯一入口）');
  assert.match(CREATE, /const RENDERER_ENTRY = path\.join\(RENDERER_DIR, 'index\.html'\)/,
    '入口必须是 dist/renderer/index.html');

  // 旧层删除后没有第二个候选，也就没有可配置面：那个能把入口指到任意本机目录的
  // 环境变量开关连同白名单一起消失 —— 主窗口挂着全量特权 IPC，它是攻击面。
  assert.doesNotMatch(CREATE, /LY_RENDERER_DIR/, '入口不得再受环境变量控制');
  assert.doesNotMatch(CREATE, /RENDERER_DIR_WHITELIST/, '白名单随第二个候选一起消失');
  assert.doesNotMatch(CREATE, /renderer-legacy/, '旧层产物目录不得再出现在主进程里');
  assert.doesNotMatch(CREATE, /path\.join\(\s*process\.env\./,
    '不得把未校验的环境变量直接 path.join 拼接');
  assert.doesNotMatch(CREATE, /loadFile\(\s*process\.env\./,
    '不得把未校验的环境变量路径直接交给 loadFile');

  // 入口收敛 ≠ 可以放弃校验：包内若被塞进指向包外的符号链接，固定路径照样会被拐走
  assert.match(body, /isStrictlyInside\(realRoot, realEntry\)/,
    'realpath 后仍要限定在 dist 根之下（防 symlink 逃逸）');
  assert.match(body, /fs\.statSync\(realEntry\)\.isFile\(\)/, '入口必须是普通文件');
  assert.match(body, /return null/, '校验不过必须拒绝加载，不得回退到任何别的入口');
  assert.match(body, /logger\.warn\(/, '拒绝必须告警');
  assert.match(CREATE, /const rendererEntry = resolveRendererEntry\(/,
    'createWindow 必须经 resolveRendererEntry 取入口');
});

test('入口校验：包内 symlink 逃逸必须被拒绝，且没有任何环境变量能改入口', () => {
  const { resolveWith, defaultEntry } = loadRendererResolver();

  // 正常情形：入口存在且 realpath 仍在 dist 内 → 照常加载
  const ok = resolveWith();
  assert.strictEqual(ok.entry, defaultEntry, '入口存在且在 dist 内时照常加载');
  assert.deepStrictEqual(ok.warnings, [], '正常情形不应告警');

  // 开发态：dist 还没构建，入口不存在 → 不算非法，交给 dev server 回退
  const dev = resolveWith({ exists: false });
  assert.strictEqual(dev.entry, defaultEntry, '开发态入口不存在时不得判非法');
  assert.deepStrictEqual(dev.warnings, [], '开发态不应告警');

  // symlink 逃逸：入口 realpath 落到 dist 之外 → 拒绝加载
  const escaped = resolveWith({
    realpath: { [defaultEntry]: path.join(ROOT, 'src', 'renderer') },
  });
  assert.strictEqual(escaped.entry, null,
    '入口若是指向 dist 外的 symlink，必须拒绝加载');
  assert.strictEqual(escaped.warnings.length, 1, 'symlink 逃逸必须告警一次');
  assert.match(escaped.warnings[0], /不在 dist 内/);

  // 入口不是普通文件 → 拒绝加载
  const notFile = resolveWith({ isFile: false });
  assert.strictEqual(notFile.entry, null, '入口不是普通文件时必须拒绝加载');
  assert.strictEqual(notFile.warnings.length, 1, '拒绝必须告警一次');

  // 没有第二个候选：环境变量一律无效，哪怕它指向一个看起来很合理的目录
  const viaEnv = resolveWith({
    env: { LY_RENDERER_DIR: path.join(ROOT, 'dist', 'other') },
  });
  assert.strictEqual(viaEnv.entry, defaultEntry, '环境变量不得改变入口');
});

// ─── 2. permissions.js 行为 ─────────────────────────────────────────
const { installPermissionGuards, ALLOWED_PERMISSIONS } = require(path.join(
  ROOT, 'src/main/permissions.js',
));

function makeFakeSession() {
  const handlers = {};
  return {
    handlers,
    setPermissionRequestHandler(fn) { handlers.request = fn; },
    setPermissionCheckHandler(fn) { handlers.check = fn; },
  };
}

function makeLogger() {
  const warns = [];
  return { warns, warn: (...args) => warns.push(args.map(String).join(' ')) };
}

/** 以 preload 的方式调 request handler，返回是否放行 */
function requestPermission(session, permission, url) {
  let granted = null;
  const webContents = { getURL: () => url };
  session.handlers.request(webContents, permission, (v) => { granted = v; }, {});
  return granted;
}

test('权限白名单 = fullscreen + clipboard-sanitized-write（其余默认拒绝）', () => {
  assert.deepStrictEqual([...ALLOWED_PERMISSIONS], ['fullscreen', 'clipboard-sanitized-write'],
    '白名单扩大必须在测试里显式改，防止静默放行新权限');
  assert.match(PERMISSIONS, /callback\(false\)/, '必须保留显式 callback(false) 的拒绝路径');
});

test('request handler：默认拒绝，拒绝时记 permission + 来源（不含路径）', () => {
  const session = makeFakeSession();
  const logger = makeLogger();
  assert.strictEqual(installPermissionGuards(session, logger), true);

  const denied = requestPermission(session, 'media', 'https://evil.example/page?token=SECRET');
  assert.strictEqual(denied, false, 'media 必须被拒绝');

  assert.strictEqual(logger.warns.length, 1, '每次拒绝恰好记一条 warn');
  assert.match(logger.warns[0], /\[permission\]/, '拒绝日志必须带 [permission] 前缀');
  assert.match(logger.warns[0], /media/, '拒绝日志必须记录权限名');
  assert.match(logger.warns[0], /https:\/\/evil\.example/, '拒绝日志必须记录窗口来源');
  assert.ok(!logger.warns[0].includes('/page'), '不得记录路径/query（可能带敏感信息）');
  assert.ok(!logger.warns[0].includes('SECRET'), '不得把 token 写进日志');
});

test('request handler：放行 fullscreen / clipboard-sanitized-write，且不产生拒绝日志', () => {
  const session = makeFakeSession();
  const logger = makeLogger();
  installPermissionGuards(session, logger);

  assert.strictEqual(requestPermission(session, 'fullscreen', 'file:///C:/Users/a/app/index.html'), true);
  assert.strictEqual(
    requestPermission(session, 'clipboard-sanitized-write', 'file:///C:/Users/a/app/index.html'),
    true,
    'navigator.clipboard.writeText 需要该权限（M3U / MCP 配置复制）',
  );
  assert.strictEqual(logger.warns.length, 0, '放行不应被当成拒绝记录');
});

test('check handler：与 request handler 同一白名单', () => {
  const session = makeFakeSession();
  const logger = makeLogger();
  installPermissionGuards(session, logger);

  const webContents = { getURL: () => 'https://music.example/song/1' };
  assert.strictEqual(session.handlers.check(webContents, 'notifications', 'https://music.example', {}), false);
  assert.strictEqual(session.handlers.check(webContents, 'fullscreen', 'file://app', {}), true);
  assert.strictEqual(
    session.handlers.check(webContents, 'clipboard-sanitized-write', 'file://app', {}),
    true,
    'check handler 必须与 request handler 口径一致',
  );
  assert.strictEqual(session.handlers.check(webContents, 'clipboard-read', 'file://app', {}), false,
    '只允许写剪贴板，不允许读（clipboard-read 会泄露用户剪贴内容）');
  assert.match(logger.warns[0] || '', /notifications/, 'check 拒绝同样要记日志');
});

test('file: 来源只记协议标签，不泄露本机路径', () => {
  const session = makeFakeSession();
  const logger = makeLogger();
  installPermissionGuards(session, logger);

  requestPermission(session, 'geolocation', 'file:///C:/Users/alice/secret.html');
  assert.match(logger.warns[0], /file:\/\/app/, 'file: 来源用固定标签');
  assert.ok(!logger.warns[0].includes('alice'), '不得把用户目录名写进日志');
});

test('session 接口缺失时只告警不抛错', () => {
  const logger = makeLogger();
  assert.strictEqual(installPermissionGuards(null, logger), false);
  assert.match(logger.warns[0] || '', /session/);
  assert.doesNotThrow(() => installPermissionGuards({}, logger));
});

// ─── 3. crash.js 行为 ───────────────────────────────────────────────
/** 用假 electron 加载 crash.js（每次重新加载，避免缓存串味） */
function loadCrashWithMock(electronMock) {
  const target = path.join(ROOT, 'src/main/crash.js');
  const originalLoad = Module._load;
  Module._load = function intercepted(request, parent, isMain) {
    if (request === 'electron') return electronMock;
    return originalLoad.call(this, request, parent, isMain);
  };
  try {
    delete require.cache[require.resolve(target)];
    return require(target);
  } finally {
    Module._load = originalLoad;
  }
}

test('crash.js 静态配置：本地转储、不上传', () => {
  assert.match(CRASH, /uploadToServer\s*:\s*false/, 'uploadToServer 必须为 false');
  assert.match(CRASH, /submitURL\s*:\s*''/, 'submitURL 必须为空字符串');
  assert.doesNotMatch(CRASH, /submitURL\s*:\s*['"`][^'"`]*https?:/,
    '不得把 submitURL 指向任何 http(s) 外发地址');
  assert.match(CRASH, /crashReporter\.start\(/, '必须调用 crashReporter.start');
  assert.match(CRASH, /'CrashDumps'/, '转储目录必须是 userData/CrashDumps');
});

test('crash.js 行为：转储目录指向 userData/CrashDumps 且 start 参数正确', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'lanyue-crash-'));
  const userData = path.join(tmp, 'userdata');
  const startCalls = [];
  const setPathCalls = [];
  const electronMock = {
    crashReporter: { start: (opts) => startCalls.push(opts) },
    app: {
      getPath: (name) => {
        assert.strictEqual(name, 'userData');
        return userData;
      },
      setPath: (name, p) => setPathCalls.push([name, p]),
    },
  };

  try {
    const { initCrashReporter } = loadCrashWithMock(electronMock);
    const dumpsDir = initCrashReporter(electronMock.app, makeLogger());

    const expected = path.join(userData, 'CrashDumps');
    assert.strictEqual(dumpsDir, expected, '必须返回转储目录');
    assert.strictEqual(fs.existsSync(expected), true, '转储目录必须被创建（setPath 要求目录已存在）');
    assert.deepStrictEqual(setPathCalls, [['crashDumps', expected]], '必须设置 crashDumps 路径');

    assert.strictEqual(startCalls.length, 1, 'crashReporter.start 必须被调用一次');
    const opts = startCalls[0];
    assert.strictEqual(opts.productName, 'Lanyue');
    assert.strictEqual(opts.companyName, 'Lanyue');
    assert.strictEqual(opts.uploadToServer, false);
    assert.strictEqual(opts.submitURL, '');
    assert.strictEqual(opts.compress, true);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('crash.js 异常不阻断启动：getPath / start 抛错只记日志', () => {
  const startCalls = [];
  const logger = makeLogger();
  const throwingPathMock = {
    crashReporter: { start: (opts) => startCalls.push(opts) },
    app: {
      getPath: () => { throw new Error('no userData'); },
      setPath: () => {},
    },
  };

  const { initCrashReporter: init1 } = loadCrashWithMock(throwingPathMock);
  assert.doesNotThrow(() => init1(throwingPathMock.app, logger));
  assert.strictEqual(startCalls.length, 1, '目录失败后仍要尝试启动 crashReporter');
  assert.match(logger.warns[0] || '', /\[crash\]/);

  const throwingStartMock = {
    crashReporter: { start: () => { throw new Error('start failed'); } },
    app: {
      getPath: () => os.tmpdir(),
      setPath: () => {},
    },
  };
  const logger2 = makeLogger();
  const { initCrashReporter: init2 } = loadCrashWithMock(throwingStartMock);
  assert.doesNotThrow(() => init2(throwingStartMock.app, logger2));
  assert.strictEqual(logger2.warns.length, 1, 'start 失败必须记录日志而不是抛出');
});

// ─── 4. 语法门禁（等价于 node --check）────────────────────────────────
test('主进程文件语法可被 node --check 通过', () => {
  const files = ['src/main/index.js', 'src/main/permissions.js', 'src/main/crash.js'];
  for (const rel of files) {
    const r = spawnSync(process.execPath, ['--check', path.join(ROOT, rel)], {
      encoding: 'utf8',
    });
    assert.strictEqual(r.status, 0, `${rel} 语法检查失败：${r.stderr}`);
  }
});