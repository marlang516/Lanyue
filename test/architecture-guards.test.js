/**
 * 架构 / 令牌 / 窗口契约守卫（语义级）
 *
 * 这里收口之前散落在各测试文件里、靠在源码文本上做正则/切片才成立的守卫：
 *   · tokens.css 的令牌值与对比度（解析成令牌表后计算，允许任意写法与 var()）
 *   · 二级 / 主窗口创建时注入的 IPC 契约（真跑窗口创建，检查构造参数）
 *   · 发现页舞台的模板结构与样式声明（AST + CSS 声明解析，不按文本切片）
 *
 * 判据是「这个规则被破坏时会不会红」，而不是「实现写成哪几个字符」。
 */

'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const Module = require('node:module');
const { pathToFileURL } = require('node:url');
const { parse: parseSfc } = require('@vue/compiler-sfc');

const ROOT = path.join(__dirname, '..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

// ── CSS 声明解析 ─────────────────────────────────────────

/** 去掉注释并按顶层分号拆成声明表。 */
function parseDecls(block) {
  const text = String(block).replace(/\/\*[\s\S]*?\*\//g, '');
  const out = {};
  let depth = 0;
  let start = 0;
  const push = (raw) => {
    const decl = raw.trim();
    if (!decl) return;
    const colon = decl.indexOf(':');
    if (colon <= 0) return;
    out[decl.slice(0, colon).trim()] = decl.slice(colon + 1).trim();
  };
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (c === '(') depth += 1;
    else if (c === ')') depth -= 1;
    else if (c === ';' && depth === 0) {
      push(text.slice(start, i));
      start = i + 1;
    }
  }
  push(text.slice(start));
  return out;
}

/** 取出一个选择器所有规则的声明表（后写的覆盖先写的，与 CSS 级联同向）；找不到返回 null。 */
function blockDecls(css, selector) {
  const text = String(css).replace(/\/\*[\s\S]*?\*\//g, '');
  let merged = null;
  let i = 0;
  while (i < text.length) {
    const open = text.indexOf('{', i);
    if (open < 0) break;
    const prelude = text.slice(i, open).trim();
    const selectors = prelude.split(',').map((s) => s.trim().replace(/\s+/g, ' ')).filter(Boolean);
    let depth = 1;
    let j = open + 1;
    while (j < text.length && depth > 0) {
      if (text[j] === '{') depth += 1;
      else if (text[j] === '}') depth -= 1;
      j += 1;
    }
    const body = text.slice(open + 1, j - 1);
    if (selectors.includes(selector)) {
      merged = { ...(merged || {}), ...parseDecls(body) };
    } else if (prelude.startsWith('@')) {
      const nested = blockDecls(body, selector);
      if (nested) merged = { ...(merged || {}), ...nested };
    }
    i = j;
  }
  return merged;
}

function requireRule(css, selector) {
  const decls = blockDecls(css, selector);
  assert.ok(decls, `缺少样式规则 ${selector}`);
  return decls;
}

// ── 令牌表 ───────────────────────────────────────────────

const TOKENS_CSS = read('src/renderer/app/styles/tokens.css');
const LIGHT = requireRule(TOKENS_CSS, ':root');

function tokenValue(name) {
  const key = `--${name}`;
  assert.ok(key in LIGHT, `tokens.css 缺少令牌 ${key}`);
  return LIGHT[key];
}

/** 把 var(--x) 展开成实际值（循环引用直接报错）。 */
function resolveVars(value, seen = new Set()) {
  let out = String(value);
  for (let guard = 0; guard < 16 && /var\(\s*--[\w-]+\s*\)/.test(out); guard += 1) {
    out = out.replace(/var\(\s*--([\w-]+)\s*\)/g, (_, name) => {
      assert.ok(!seen.has(name), `令牌循环引用: --${name}`);
      seen.add(name);
      return resolveVars(tokenValue(name), seen);
    });
  }
  return out;
}

/** 提取一段 CSS 值里出现的所有颜色（hex / rgb(a) / hsl(a)）。 */
function colorsIn(value) {
  const resolved = resolveVars(value);
  const found = [];
  for (const m of resolved.matchAll(/#[0-9a-fA-F]{3,8}\b/g)) {
    let hex = m[0].slice(1);
    if (hex.length === 3) hex = hex.split('').map((c) => c + c).join('');
    if (hex.length === 6) found.push(`#${hex.toLowerCase()}`);
  }
  for (const m of resolved.matchAll(/rgba?\(([^)]+)\)/g)) {
    const parts = m[1].split(/[\s,/]+/).filter(Boolean).map(Number);
    if (parts.length >= 3 && parts.slice(0, 3).every((n) => Number.isFinite(n))) {
      found.push(`#${parts.slice(0, 3).map((n) => Math.round(n).toString(16).padStart(2, '0')).join('')}`);
    }
  }
  return found;
}

function luminance(hex) {
  const n = parseInt(hex.slice(1), 16);
  const [r, g, b] = [(n >> 16) & 255, (n >> 8) & 255, n & 255].map((v) => {
    const s = v / 255;
    return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function contrast(a, b) {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}

test('白字主按钮渐变 --au-grad-btn 的每个色标对白字达到 AA 4.5:1', () => {
  const value = tokenValue('au-grad-btn');
  const stops = [...new Set(colorsIn(value))];
  assert.ok(stops.length >= 2, `--au-grad-btn 应至少有两个色标，实际: ${value}`);
  for (const hex of stops) {
    const ratio = contrast('#ffffff', hex);
    assert.ok(ratio >= 4.5, `白字在 ${hex} 上仅 ${ratio.toFixed(2)}:1，请加深色标或改用 --*-ink`);
  }
});

function parseDurationMs(value) {
  const m = /^(\d*\.?\d+)(ms|s)$/.exec(String(value).trim());
  if (!m) return null;
  return Number(m[1]) * (m[2] === 's' ? 1000 : 1);
}

test('动效时长令牌 --dur-2 与歌词交接 LYRIC_HANDOFF_MS 同一拍', async () => {
  const dur2 = parseDurationMs(tokenValue('dur-2'));
  assert.ok(dur2 !== null, `--dur-2 应能解析成时长，实际: ${tokenValue('dur-2')}`);
  const mod = await import(pathToFileURL(path.join(ROOT, 'src/renderer/app/core/lyricMotion.js')).href);
  assert.equal(
    dur2,
    mod.LYRIC_HANDOFF_MS,
    `--dur-2 (${dur2}ms) 必须与歌词交接时长 LYRIC_HANDOFF_MS (${mod.LYRIC_HANDOFF_MS}ms) 一致`,
  );
});

test('歌词光带令牌 --lyric-glow / --lyric-hot 是有效颜色令牌', () => {
  for (const name of ['lyric-glow', 'lyric-hot']) {
    const value = tokenValue(name);
    assert.ok(colorsIn(value).length > 0, `--${name} 应解析成颜色，实际: ${value}`);
  }
});

// ── 窗口创建时的 IPC 契约注入（真跑窗口创建） ─────────────

const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'lanyue-arch-guards-'));
fs.mkdirSync(path.join(tmpRoot, 'dist', 'renderer'), { recursive: true });
fs.mkdirSync(path.join(tmpRoot, 'dist', 'preload'), { recursive: true });
for (const page of ['desktop-lyric.html', 'mini-player.html']) {
  fs.writeFileSync(path.join(tmpRoot, 'dist', 'renderer', page), '<!doctype html>');
}
fs.writeFileSync(path.join(tmpRoot, 'dist', 'preload', 'preload-secondary.js'), '');

function installWindowHarness() {
  const originalLoad = Module._load;
  Module._load = function interceptedLoad(request, parent, isMain) {
    if (request === 'electron') {
      return {
        ipcMain: { handle() {}, on() {} },
        app: { getPath: () => tmpRoot, getAppPath: () => tmpRoot, getVersion: () => '1.0.0' },
        shell: { showItemInFolder() {}, openExternal() {} },
        dialog: { showOpenDialog: async () => ({ canceled: true, filePaths: [] }) },
        BrowserWindow: function BrowserWindow() {},
        screen: { getPrimaryDisplay: () => ({ workArea: { x: 0, y: 0, width: 1280, height: 720 } }) },
        safeStorage: { isEncryptionAvailable: () => false },
      };
    }
    return originalLoad(request, parent, isMain);
  };
  const ipcWindow = require(path.join(ROOT, 'src/main/ipc/window'));
  const { init: initContext } = require(path.join(ROOT, 'src/main/context'));
  Module._load = originalLoad;

  const made = [];
  let wcSeq = 1;
  function FakeWindow(opts) {
    this.opts = { ...opts };
    this.destroyed = false;
    this._events = {};
    this.webContents = {
      id: wcSeq++,
      _events: {},
      on(name, fn) { (this._events[name] || (this._events[name] = [])).push(fn); },
      send() {},
      setWindowOpenHandler() {},
      isDestroyed: () => false,
    };
    made.push(this);
  }
  FakeWindow.prototype.isDestroyed = function isDestroyed() { return this.destroyed; };
  FakeWindow.prototype.focus = function focus() {};
  FakeWindow.prototype.show = function show() {};
  FakeWindow.prototype.setIgnoreMouseEvents = function setIgnoreMouseEvents() {};
  FakeWindow.prototype.setFocusable = function setFocusable() {};
  FakeWindow.prototype.setAlwaysOnTop = function setAlwaysOnTop() {};
  FakeWindow.prototype.setSkipTaskbar = function setSkipTaskbar() {};
  FakeWindow.prototype.setSize = function setSize() {};
  FakeWindow.prototype.getPosition = function getPosition() { return [100, 100]; };
  FakeWindow.prototype.loadFile = function loadFile(file) { this.loaded = file; return Promise.resolve(); };
  FakeWindow.prototype.on = function on(name, fn) {
    (this._events[name] || (this._events[name] = [])).push(fn);
  };
  FakeWindow.prototype.close = function close() {
    this.destroyed = true;
    for (const fn of this._events.closed || []) fn();
  };

  initContext({
    app: { getPath: () => tmpRoot },
    getMainWindow: () => ({
      isDestroyed: () => false,
      getPosition: () => [100, 100],
      webContents: { isDestroyed: () => false, send() {} },
    }),
  });
  ipcWindow.setWindowPort({
    BrowserWindow: FakeWindow,
    app: { getPath: () => tmpRoot, getAppPath: () => tmpRoot },
    screen: { getPrimaryDisplay: () => ({ workArea: { x: 0, y: 0, width: 1280, height: 720 } }) },
  });
  ipcWindow.register();
  return { ipcWindow, made };
}

function contractFromWindow(win) {
  const args = win && win.opts && win.opts.webPreferences && win.opts.webPreferences.additionalArguments;
  assert.ok(Array.isArray(args), '窗口 webPreferences 缺少 additionalArguments');
  const arg = args.find((a) => typeof a === 'string' && a.startsWith('--ipc-contract='));
  assert.ok(arg, `窗口没有收到 --ipc-contract= 注入: ${JSON.stringify(args)}`);
  return JSON.parse(arg.slice('--ipc-contract='.length));
}

test('迷你播放器 / 桌面歌词 / 舞台三个二级窗口创建时都注入 secondary 契约', () => {
  const { ipcWindow, made } = installWindowHarness();
  ipcWindow.createDesktopLyric('lyric');
  made[made.length - 1].close();
  ipcWindow.createDesktopLyric('stage');
  made[made.length - 1].close();
  ipcWindow.createMiniPlayer();

  const { channelsFor } = require('../src/shared/ipcContract');
  assert.equal(made.length, 3, '三次创建应各开一扇窗');
  for (const win of made) {
    const payload = contractFromWindow(win);
    assert.deepStrictEqual(new Set(payload.invoke), channelsFor('secondary', 'invoke'));
    assert.deepStrictEqual(new Set(payload.send), channelsFor('secondary', 'send'));
    assert.deepStrictEqual(new Set(payload.receive), channelsFor('secondary', 'receive'));
    assert.deepStrictEqual(payload.methods, {});
    assert.deepStrictEqual(payload.events, {});
  }
});

test('主窗口创建时注入 main 契约（方法与事件表齐全）', () => {
  const { createWindow } = require('../src/main/createWindow');
  const opened = [];
  function FakeMain(opts) {
    opened.push(opts);
    this.webContents = {
      on() {},
      setWindowOpenHandler() {},
      getURL: () => 'file:///app/dist/renderer/index.html',
      reload() {},
      isDestroyed: () => false,
      send() {},
    };
    this.loadFile = () => Promise.reject(new Error('renderer entry missing'));
    this.loadURL = () => Promise.resolve();
    this.on = () => {};
    this.hide = () => {};
  }
  createWindow({
    app: { isPackaged: true, getAppPath: () => tmpRoot },
    BrowserWindow: FakeMain,
    logger: { log() {}, warn() {} },
    safeSend() {},
    getDownloadQueue: () => [],
    getDownloadQueueEngine: () => null,
    trayMod: { isQuittingApp: () => false, getTray: () => null },
    bootT0: Date.now(),
  });
  const payload = contractFromWindow({ opts: opened[0] });
  const { channelsFor, METHODS, EVENTS } = require('../src/shared/ipcContract');
  assert.deepStrictEqual(new Set(payload.invoke), channelsFor('main', 'invoke'));
  assert.deepStrictEqual(new Set(payload.send), channelsFor('main', 'send'));
  assert.deepStrictEqual(new Set(payload.receive), channelsFor('main', 'receive'));
  assert.deepStrictEqual(payload.methods, METHODS);
  assert.deepStrictEqual(payload.events, EVENTS);
});

// ── 发现页播放舞台（模板 AST + 样式声明） ─────────────────

const DISCOVER = parseSfc(read('src/renderer/app/views/DiscoverView.vue'), { filename: 'DiscoverView.vue' });
assert.deepEqual(DISCOVER.errors, [], 'DiscoverView.vue 应能解析');
const TEMPLATE = DISCOVER.descriptor.template.ast;
const STYLE = DISCOVER.descriptor.styles.map((s) => s.content).join('\n');
const SETUP = DISCOVER.descriptor.scriptSetup.content;

function isElement(node) { return node.type === 1; }

function walk(node, visit) {
  if (!node || typeof node !== 'object') return;
  visit(node);
  for (const child of node.children || []) walk(child, visit);
}

function staticClasses(node) {
  const attr = (node.props || []).find((p) => p.type === 6 && p.name === 'class');
  return attr && attr.value ? String(attr.value.content).split(/\s+/).filter(Boolean) : [];
}

function directive(node, name, argName) {
  return (node.props || []).find((p) => {
    if (p.type !== 7 || p.name !== name) return false;
    if (argName === undefined) return true;
    return p.arg && p.arg.content === argName;
  });
}

function expOf(dir) {
  return dir && dir.exp ? String(dir.exp.content).replace(/\s+/g, ' ').trim() : '';
}

function interpolations(node) {
  const out = [];
  walk(node, (n) => {
    if (n.type === 5 && n.content) out.push(String(n.content.content).replace(/\s+/g, ' ').trim());
  });
  return out;
}

function elements(node) {
  const out = [];
  walk(node, (n) => { if (isElement(n)) out.push(n); });
  return out;
}

const STAGES = elements(TEMPLATE).filter((n) => (
  staticClasses(n).includes('stage') && staticClasses(n).includes('ly-card')
));
const PLAYING_STAGE = STAGES.find((n) => !staticClasses(n).includes('idle'));
const IDLE_STAGE = STAGES.find((n) => staticClasses(n).includes('idle'));

test('舞台模板：播放中只有一张铺底封面，歌名/歌手/歌词都在，空闲分支退回空底', () => {
  assert.ok(PLAYING_STAGE, '应有一个播放中的 stage');
  assert.ok(IDLE_STAGE, '应有一个空闲态的 stage');

  const stageDirs = PLAYING_STAGE.props.filter((p) => p.type === 7);
  assert.ok(
    stageDirs.some((p) => p.name === 'bind' && p.arg && p.arg.content === 'class' && /bare\s*:/.test(expOf(p))),
    '舞台应带 bare 态绑定（无封面时切换空底）',
  );

  const imgs = elements(PLAYING_STAGE).filter((n) => n.tag === 'img');
  assert.equal(imgs.length, 1, '舞台里只留一张铺底封面');
  const cover = imgs[0];
  assert.ok(staticClasses(cover).includes('wash'), '铺底封面应带 wash 类');
  assert.equal(expOf(directive(cover, 'bind', 'src')), 'player.current.cover');
  assert.match(expOf(directive(cover, 'if')), /player\.current\.cover\s*&&\s*!coverGone/);

  const hardCover = elements(PLAYING_STAGE).filter((n) => (
    staticClasses(n).some((c) => ['art', 'disc', 'cover'].includes(c))
  ));
  assert.deepEqual(hardCover.map((n) => n.tag), [], '舞台不再放硬封面块');

  const meta = elements(PLAYING_STAGE).find((n) => staticClasses(n).includes('meta'));
  assert.ok(meta, '舞台应有 meta（歌名 + 歌手）');
  assert.ok(interpolations(meta).includes('player.current.title'));
  assert.ok(interpolations(meta).some((x) => /player\.current\.artist\s*\|\|\s*t\('home\.unknownArtist'\)/.test(x)));

  const lyricsBox = elements(PLAYING_STAGE).find((n) => staticClasses(n).includes('lyrics'));
  assert.ok(lyricsBox, '舞台应有 lyrics 区');
  const curLine = elements(lyricsBox).find((n) => staticClasses(n).includes('line')
    && expOf(directive(n, 'bind', 'class')) === "lyricLines.cur ? 'cur' : 'gap'");
  assert.ok(curLine, '当前句应按 lyricLines.cur 切 cur/gap');

  const idleImgs = elements(IDLE_STAGE).filter((n) => n.tag === 'img');
  assert.deepEqual(idleImgs, [], '空闲态不放封面');
  assert.ok(
    interpolations(IDLE_STAGE).some((x) => /t\('home\.idleTitle'\)/.test(x)),
    '空闲态显示 idleTitle',
  );
  assert.ok(!elements(IDLE_STAGE).some((n) => staticClasses(n).includes('wash')), '空闲态没有 wash 封面');
});

test('切歌与封面加载失败都会复位封面状态', () => {
  assert.match(SETUP, /watch\(\s*\(\)\s*=>\s*player\.current\?\.cover\s*,\s*\(\)\s*=>\s*\{\s*coverGone\.value\s*=\s*false;?\s*\}\s*\)/);
  assert.match(SETUP, /function dropBrokenImg\(\): void \{\s*coverGone\.value\s*=\s*true;\s*\}/);
  assert.doesNotMatch(SETUP, /dropBrokenImg[\s\S]*?\.remove\(\)/);
});

test('舞台样式：封面半透明柔化，罩层压住中段，空底只用主题光斑', () => {
  const wash = requireRule(STYLE, '.wash');
  const opacity = Number.parseFloat(wash.opacity);
  assert.ok(Number.isFinite(opacity), '.wash 需要 opacity，不能铺不透明封面');
  assert.ok(opacity >= 0.5 && opacity <= 0.68, `封面透明度 ${opacity} 要么太实，要么淡到看不见`);

  const blur = /blur\(\s*(\d+(?:\.\d+)?)px\s*\)/.exec(wash.filter || '');
  assert.ok(blur, '.wash 需要轻微柔化，避免变回一块硬封面');
  const radius = Number(blur[1]);
  assert.ok(radius >= 4 && radius <= 14, `模糊 ${radius}px 会把封面洗成色块，或锐得像硬图`);

  const veil = requireRule(STYLE, '.veil');
  const stops = [...String(veil.background || '').matchAll(
    /color-mix\(\s*in srgb,\s*var\(\s*--bg\s*\)\s+(\d+)%[^)]*\)\s+(\d+)%/g,
  )];
  assert.ok(stops.length >= 3, '播放中的罩层仍用主题色渐变，保证歌词可读');
  const middle = stops.filter((m) => Number(m[2]) >= 15 && Number(m[2]) <= 85);
  assert.ok(middle.length >= 1, '歌词所在的中段需要罩层');
  for (const m of middle) {
    const mix = Number(m[1]);
    assert.ok(mix >= 16 && mix <= 28, `中段罩层 ${mix}% 会把封面盖住或让歌词失去依托`);
  }

  const bare = requireRule(STYLE, '.stage.bare .veil');
  const bg = String(bare.background || '');
  assert.match(bg, /var\(\s*--blob-1\s*\)/);
  assert.match(bg, /var\(\s*--blob-2\s*\)/);
  assert.doesNotMatch(bg, /url\(/);
});
