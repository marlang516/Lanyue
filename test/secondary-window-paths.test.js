/**
 * 二级窗口（桌面歌词 / 迷你播放器）页面路径回归。
 *
 * 主进程被打包成单文件 dist/main/index.js 后，__dirname 变成 <app>/dist/main，
 * 旧写法 `../../renderer/...` 会解析到 <app>/renderer/...（不存在）导致白窗。
 * 页面与 preload 必须从 app.getAppPath() 下的 dist/ 解析。
 */
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const Module = require('node:module');

const ROOT = path.join(__dirname, '..');

const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'lanyue-secondary-paths-'));
fs.mkdirSync(path.join(tmpRoot, 'dist', 'renderer'), { recursive: true });
fs.mkdirSync(path.join(tmpRoot, 'dist', 'preload'), { recursive: true });
for (const page of ['desktop-lyric.html', 'mini-player.html']) {
  fs.writeFileSync(path.join(tmpRoot, 'dist', 'renderer', page), '<!doctype html>');
}
fs.writeFileSync(path.join(tmpRoot, 'dist', 'preload', 'preload-secondary.js'), '');

const ipcHandlers = new Map();
const originalLoad = Module._load;
Module._load = function interceptedLoad(request, parent, isMain) {
  if (request === 'electron') {
    return {
      ipcMain: {
        handle(channel, fn) { ipcHandlers.set(`h:${channel}`, fn); },
        on(channel, fn) { ipcHandlers.set(channel, fn); },
      },
      app: { getPath: () => tmpRoot, getAppPath: () => tmpRoot },
      shell: { showItemInFolder() {}, openExternal() {} },
      dialog: { showOpenDialog: async () => ({ canceled: true, filePaths: [] }) },
      BrowserWindow: function BrowserWindow() {},
      screen: { getPrimaryDisplay: () => ({ workArea: { x: 0, y: 0, width: 1280, height: 720 } }) },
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

test('桌面歌词与迷你播放器页面按 app.getAppPath()/dist/renderer 解析', () => {
  assert.equal(ipcWindow.rendererPagePath('desktop-lyric.html'), path.join(tmpRoot, 'dist', 'renderer', 'desktop-lyric.html'));
  assert.equal(ipcWindow.rendererPagePath('mini-player.html'), path.join(tmpRoot, 'dist', 'renderer', 'mini-player.html'));
  assert.equal(ipcWindow.secondaryPreloadPath(), path.join(tmpRoot, 'dist', 'preload', 'preload-secondary.js'));
  assert.ok(fs.existsSync(ipcWindow.rendererPagePath('desktop-lyric.html')));
  assert.ok(fs.existsSync(ipcWindow.rendererPagePath('mini-player.html')));
});

test('两个二级窗口加载的页面文件真实存在，且使用 dist/preload', () => {
  made.length = 0;
  ipcWindow.createDesktopLyric('lyric');
  ipcWindow.createMiniPlayer();
  const [lyric, mini] = made;
  assert.ok(lyric && mini);
  for (const win of [lyric, mini]) {
    assert.ok(fs.existsSync(win.loaded), `页面不存在: ${win.loaded}`);
    assert.ok(win.opts.webPreferences.preload.endsWith(path.join('dist', 'preload', 'preload-secondary.js')));
  }
  assert.equal(path.basename(lyric.loaded), 'desktop-lyric.html');
  assert.equal(path.basename(mini.loaded), 'mini-player.html');
});

test('源码不再用相对 __dirname 的 ../../renderer 拼接二级窗口页面', () => {
  const src = fs.readFileSync(path.join(ROOT, 'src/main/ipc/window.js'), 'utf8');
  assert.doesNotMatch(src, /__dirname,\s*['"]\.\.\/\.\.\/renderer/);
  assert.doesNotMatch(src, /__dirname,\s*['"]\.\.\/\.\.\/preload/);
});
