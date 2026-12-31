/**
 * 桌面歌词条版式 → 窗口高度自适应。
 *
 * 窗口边界就是正文命中区域：单行 / 双行 / 滚动各用不同高度，切换版式时
 * 主进程按 shared/desktopLyricWindow.js 的规格 setSize；舞台投桌面保持整屏，
 * 不能被歌词条版式缩成一条。
 */
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const Module = require('node:module');

const ROOT = path.join(__dirname, '..');
const WORK = { x: 8, y: 16, width: 1440, height: 900 };
const ipcHandlers = new Map();
const originalLoad = Module._load;
Module._load = function interceptedLoad(request, parent, isMain) {
  if (request === 'electron') {
    return {
      ipcMain: {
        handle(channel, fn) { ipcHandlers.set(`h:${channel}`, fn); },
        on(channel, fn) { ipcHandlers.set(channel, fn); },
      },
      app: { getPath: () => '/tmp/lanyue-lyric-layout' },
      shell: { showItemInFolder() {}, openExternal() {} },
      dialog: { showOpenDialog: async () => ({ canceled: true, filePaths: [] }) },
      BrowserWindow: function BrowserWindow() {},
      screen: { getPrimaryDisplay: () => ({ workArea: WORK }) },
    };
  }
  return originalLoad(request, parent, isMain);
};

const ipcWindow = require(path.join(ROOT, 'src/main/ipc/window'));
const { desktopLyricSize, desktopLyricHeight } = require(path.join(ROOT, 'src/shared/desktopLyricWindow'));
const { init: initContext } = require(path.join(ROOT, 'src/main/context'));
Module._load = originalLoad;

const made = [];
const secondarySends = [];
let wcSeq = 1;

function FakeWindow(opts) {
  this.opts = { ...opts };
  this.calls = [];
  this.destroyed = false;
  this._events = {};
  this.webContents = {
    id: wcSeq++,
    _events: {},
    on(name, fn) { (this._events[name] || (this._events[name] = [])).push(fn); },
    send(channel, data) { secondarySends.push([channel, data]); },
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
FakeWindow.prototype.setBounds = function setBounds(bounds) { this.bounds = bounds; };
FakeWindow.prototype.setSize = function setSize(w, h) { this.calls.push(['setSize', w, h]); };
FakeWindow.prototype.loadFile = function loadFile(file) { this.loaded = file; };
FakeWindow.prototype.on = function on(name, fn) {
  (this._events[name] || (this._events[name] = [])).push(fn);
};
FakeWindow.prototype.close = function close() {
  this.destroyed = true;
  for (const fn of this._events.closed || []) fn();
};

initContext({
  app: { getPath: () => '/tmp/lanyue-lyric-layout' },
  getMainWindow: () => ({
    isDestroyed: () => false,
    webContents: { isDestroyed: () => false, send() {} },
  }),
});

ipcWindow.setWindowPort({
  BrowserWindow: FakeWindow,
  screen: { getPrimaryDisplay: () => ({ workArea: WORK }) },
});
ipcWindow.register();

const { event: MAIN_EVENT } = require('./helpers/ipcTrust').install();

function sizeCalls(win) {
  return win.calls.filter((entry) => Array.isArray(entry) && entry[0] === 'setSize');
}

test('窗口高度规格：单行 < 双行 < 滚动，未知版式回落滚动', () => {
  assert.equal(desktopLyricHeight('single'), 88);
  assert.equal(desktopLyricHeight('double'), 116);
  assert.equal(desktopLyricHeight('scroll'), 144);
  assert.equal(desktopLyricHeight('nope'), 144);
  assert.deepEqual(desktopLyricSize('single'), { width: 760, height: 88 });
});

test('桌面歌词条按版式调整窗口高度，重复版式不再 setSize', () => {
  const win = ipcWindow.createDesktopLyric('lyric');
  assert.equal(win.opts.width, 760);
  assert.equal(win.opts.height, 144, '默认滚动版式');

  ipcHandlers.get('desktop-lyric-update')(MAIN_EVENT, { lyricLayout: 'single' });
  assert.deepEqual(sizeCalls(win).at(-1), ['setSize', 760, 88]);
  assert.equal(secondarySends.at(-1)[1].lyricLayout, 'single', '数据仍原样转发给歌词窗');

  ipcHandlers.get('desktop-lyric-update')(MAIN_EVENT, { lyricLayout: 'single' });
  assert.equal(sizeCalls(win).length, 1, '同一版式重复推送不再动窗口');

  ipcHandlers.get('desktop-lyric-update')(MAIN_EVENT, { lyricLayout: 'double' });
  assert.deepEqual(sizeCalls(win).at(-1), ['setSize', 760, 116]);

  ipcHandlers.get('desktop-lyric-update')(MAIN_EVENT, { lyricLayout: 'scroll' });
  assert.deepEqual(sizeCalls(win).at(-1), ['setSize', 760, 144]);

  ipcHandlers.get('desktop-lyric-update')(MAIN_EVENT, { lyricLayout: 'bogus' });
  assert.equal(sizeCalls(win).length, 3, '未知版式不缩窗口');

  ipcHandlers.get('desktop-lyric-close')(MAIN_EVENT);
  assert.equal(win.destroyed, true);
});

test('舞台投桌面保持整屏规格，不被歌词条版式缩成一条', () => {
  const win = ipcWindow.createDesktopLyric('stage');
  assert.equal(win.opts.width, WORK.width);
  assert.equal(win.opts.height, WORK.height);
  const before = sizeCalls(win).length;
  ipcHandlers.get('desktop-lyric-update')(MAIN_EVENT, { lyricLayout: 'single', stage: true });
  assert.equal(sizeCalls(win).length, before, '舞台模式不按版式 setSize');
  assert.equal(win.bounds.width, WORK.width);
  assert.equal(win.bounds.height, WORK.height);
  ipcHandlers.get('desktop-lyric-close')(MAIN_EVENT);
});
