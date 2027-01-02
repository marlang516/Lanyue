/**
 * 渲染层全局错误边界与上报
 *
 * 主进程已有 rejectionGuard / crash，渲染层此前一个入口都没有：
 * 任何 watch/事件回调里抛错只留在 devtools，用户只看到白屏。本文件钉住：
 *   1. 三个入口（Vue errorHandler / window error / unhandledrejection）都会上报；
 *   2. 同一会话同一错误只提示一次 toast（去抖），但每次仍记录；
 *   3. 新文案在 zh / en / zh-Hant 三侧齐备且对称；
 *   4. 主进程 handler 把上报写进 logger，且先过契约形状校验；
 *   5. 路由视图与播放条包在 ErrorBoundary 里。
 */
'use strict';

const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const Module = require('node:module');
const { pathToFileURL } = require('node:url');

const ROOT = path.join(__dirname, '..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

// node 的 ESM 加载器不认渲染层的无后缀 import（./core/bridge），
// 挂一个只补扩展名的解析钩子，生产模块的引用写法一个字不改。
const HOOK = `
export async function resolve(specifier, context, nextResolve) {
  const bare = specifier.startsWith('.') && !/\\.(?:js|mjs|cjs|ts|json|node)$/.test(specifier);
  if (!bare) return nextResolve(specifier, context);
  let lastErr;
  for (const ext of ['.ts', '.js', '.mjs']) {
    try { return await nextResolve(specifier + ext, context); } catch (e) { lastErr = e; }
  }
  throw lastErr;
}
`;
const { register: registerLoader } = require('node:module');
registerLoader('data:text/javascript,' + encodeURIComponent(HOOK), { parentURL: pathToFileURL(__filename).href });

const sent = [];
globalThis.window = {
  __LY_MOCK__: {
    reportRendererError: (payload) => { sent.push(payload); },
  },
};

test('渲染层错误上报：三个全局入口都会经 IPC 记录', async () => {
  const { installRendererErrorHandlers } = await import('../src/renderer/app/core/errorBoundary.ts');
  const listeners = new Map();
  const host = {
    addEventListener: (type, cb) => listeners.set(type, cb),
    removeEventListener: (type) => listeners.delete(type),
  };
  const app = { config: {} };
  const uninstall = installRendererErrorHandlers(app, host);
  sent.length = 0;

  app.config.errorHandler(new Error('vue boom'), null, 'render function');
  listeners.get('error')({ error: new Error('window boom'), filename: 'http://x/app.js', lineno: 12, colno: 3 });
  listeners.get('unhandledrejection')({ reason: new Error('promise boom') });

  assert.strictEqual(sent.length, 3);
  assert.strictEqual(sent[0].kind, 'vue');
  assert.match(sent[0].message, /vue boom/);
  assert.strictEqual(sent[0].info, 'render function');
  assert.strictEqual(sent[1].kind, 'error');
  assert.strictEqual(sent[1].source, 'http://x/app.js');
  assert.strictEqual(sent[1].line, 12);
  assert.strictEqual(sent[2].kind, 'unhandledrejection');
  assert.match(sent[2].message, /promise boom/);

  uninstall();
  assert.strictEqual(listeners.size, 0);
});

test('去抖：同一会话同一错误只提示一次 toast，上报不被吞', async () => {
  const { reportRendererError } = await import('../src/renderer/app/core/errorBoundary.ts');
  const { toastState, clearToasts } = await import('../src/renderer/app/core/toast.ts');
  clearToasts();
  const err = new Error('dedupe-target');
  reportRendererError('vue', err, { info: 'render' });
  reportRendererError('vue', err, { info: 'render' });
  reportRendererError('vue', err, { info: 'render' });
  const errorToasts = () => toastState.items.filter((i) => i.message === 'toast.rendererError');
  assert.strictEqual(errorToasts().length, 1, '同一错误重复出现只应提示一次');

  reportRendererError('vue', new Error('dedupe-other'), { info: 'render' });
  assert.strictEqual(errorToasts().length, 2, '不同错误各提示一次');

  assert.ok(sent.filter((p) => p.message === 'dedupe-target').length >= 3, '上报本身不被去抖吞掉');
});

test('i18n 对称：渲染层错误文案三语言齐备且 en 无中文', () => {
  const codes = ['zh', 'en', 'zh-Hant'];
  const packs = Object.fromEntries(codes.map((c) => [
    c,
    JSON.parse(fs.readFileSync(path.join(ROOT, 'src/renderer/app/core/lang', c + '.json'), 'utf8')),
  ]));
  for (const key of ['toast.rendererError', 'error.boundaryTitle', 'error.boundaryHint', 'error.retry']) {
    for (const code of codes) {
      assert.ok(typeof packs[code][key] === 'string' && packs[code][key].trim(), `${code}.json 缺 ${key}`);
    }
  }
  assert.doesNotMatch(packs.en['toast.rendererError'], /[\u4e00-\u9fff]/);
});

test('视图与播放条包在 ErrorBoundary 里，入口安装了全局 handler', () => {
  const app = read('src/renderer/app/App.vue');
  assert.match(app, /<ErrorBoundary :key="ui\.view">/);
  assert.match(app, /<ErrorBoundary>\s*<PlayerBar \/>/);
  const boundary = read('src/renderer/app/components/shell/ErrorBoundary.vue');
  assert.match(boundary, /onErrorCaptured/);
  assert.match(boundary, /reportRendererError\('vue'/);
  assert.match(boundary, /t\('error\.retry'\)/);
  const main = read('src/renderer/app/main.ts');
  assert.match(main, /installRendererErrorHandlers\(app\)/);
});

test('主进程 renderer-error handler：写 logger 且拒绝畸形 payload', () => {
  const handlers = new Map();
  const originalLoad = Module._load;
  Module._load = function interceptedLoad(request, parent, isMain) {
    if (request === 'electron') {
      return { ipcMain: { handle: () => {}, on: (ch, fn) => handlers.set(ch, fn) } };
    }
    return originalLoad.call(this, request, parent, isMain);
  };
  try {
    for (const key of Object.keys(require.cache)) {
      if (key.includes(`${path.sep}src${path.sep}main${path.sep}ipc${path.sep}`)) delete require.cache[key];
    }
    const { register } = require('../src/main/ipc/rendererLog');
    const logged = [];
    const logger = { error: (...args) => logged.push(args.join(' ')), warn: () => {}, log: () => {} };
    register({ logger });

    const senderTrust = require('../src/main/ipc/senderTrust');
    senderTrust.configure({ appPath: process.cwd() });
    const frame = { url: pathToFileURL(path.join(ROOT, 'src/renderer/app/index.html')).href, parent: null };
    const wc = { id: 1, isDestroyed: () => false, mainFrame: frame };
    senderTrust.trust(wc, 'main');

    const fire = (payload) => handlers.get('renderer-error')({ sender: wc, senderFrame: frame }, payload);
    fire({
      kind: 'vue',
      message: 'boom from renderer',
      stack: 'Error: boom\n  at x',
      info: 'render',
      source: '',
      line: 0,
      col: 0,
    });
    assert.strictEqual(logged.length, 1);
    assert.match(logged[0], /\[renderer:vue\]/);
    assert.match(logged[0], /boom from renderer/);
    assert.match(logged[0], /render/);
    assert.match(logged[0], /at x/);

    // 缺必填字段：契约校验先拦下，不进 logger
    fire({ kind: 'vue' });
    assert.strictEqual(logged.length, 1);
  } finally {
    Module._load = originalLoad;
  }
});
