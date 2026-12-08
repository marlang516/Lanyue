/**
 * system-power：shutdown / sleep 必须先经主进程确认框，默认按钮是取消。
 * quit 保持直接退出。睡眠定时器通道已随旧渲染层删除，这里没有自动到点调用方。
 */
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const os = require('node:os');
const path = require('node:path');
const cp = require('node:child_process');

const ROOT = path.join(__dirname, '..');
const handlers = new Map();
const execs = [];
const dialogs = [];
let nextResponse = 0;
let quitCount = 0;
const parentWin = { id: 'sender-window' };

const Module = require('node:module');
const originalLoad = Module._load;
Module._load = function interceptedLoad(request, parent, isMain) {
  if (request === 'electron') {
    return {
      ipcMain: { handle: (channel, fn) => handlers.set(channel, fn), on: () => {} },
      app: { getPath: () => os.tmpdir(), quit() { quitCount += 1; } },
      shell: { showItemInFolder() {} },
      dialog: { showOpenDialog: async () => ({ canceled: true, filePaths: [] }) },
      BrowserWindow: class { static getAllWindows() { return []; } },
    };
  }
  return originalLoad(request, parent, isMain);
};

const origExec = cp.exec;
cp.exec = (cmd, cb) => {
  execs.push(String(cmd));
  if (typeof cb === 'function') cb(null);
};

const ipcWindow = require(path.join(ROOT, 'src/main/ipc/window'));
Module._load = originalLoad;

ipcWindow.setWindowPort({
  app: { getPath: () => os.tmpdir(), quit() { quitCount += 1; } },
  shell: { showItemInFolder() {} },
  dialog: {
    showOpenDialog: async () => ({ canceled: true, filePaths: [] }),
    showMessageBox: async (win, opts) => {
      dialogs.push({ win, opts });
      return { response: nextResponse };
    },
  },
  BrowserWindow: {
    fromWebContents() { return parentWin; },
    getAllWindows() { return []; },
  },
});
ipcWindow.register();

const { ENVELOPE_KEY } = require(path.join(ROOT, 'src/shared/ipcContract'));
const { event: TEST_EVENT } = require('./helpers/ipcTrust').install();

async function invoke(action) {
  const fn = handlers.get('system-power');
  assert.ok(fn, 'system-power 未注册');
  const env = await fn(TEST_EVENT, action);
  assert.equal(env && env[ENVELOPE_KEY], 1);
  assert.equal(env.ok, true, JSON.stringify(env));
  return env.data;
}

test.after(() => { cp.exec = origExec; });

test('quit 不弹确认框，直接退出', async () => {
  dialogs.length = 0;
  execs.length = 0;
  const before = quitCount;
  const data = await invoke('quit');
  assert.equal(data.ok, true);
  assert.equal(dialogs.length, 0);
  assert.equal(execs.length, 0);
  assert.equal(quitCount, before + 1);
});

test('shutdown 默认取消：不 exec', async () => {
  assert.equal(process.platform, 'win32');
  dialogs.length = 0;
  execs.length = 0;
  nextResponse = 0;
  const data = await invoke('shutdown');
  assert.equal(data.ok, false);
  assert.equal(execs.length, 0);
  assert.equal(dialogs.length, 1);
  assert.equal(dialogs[0].win, parentWin);
  assert.equal(dialogs[0].opts.defaultId, 0);
  assert.equal(dialogs[0].opts.cancelId, 0);
  assert.equal(dialogs[0].opts.buttons[0], '取消');
});

test('shutdown 确认后才 exec 关机命令', async () => {
  dialogs.length = 0;
  execs.length = 0;
  nextResponse = 1;
  const data = await invoke('shutdown');
  assert.equal(data.ok, true);
  assert.deepEqual(execs, ['shutdown /s /t 0']);
});

test('sleep 未确认不 exec，确认后才 exec', async () => {
  dialogs.length = 0;
  execs.length = 0;
  nextResponse = 0;
  const cancelled = await invoke('sleep');
  assert.equal(cancelled.ok, false);
  assert.equal(execs.length, 0);
  nextResponse = 1;
  const data = await invoke('sleep');
  assert.equal(data.ok, true);
  assert.equal(execs.length, 1);
  assert.match(execs[0], /SetSuspendState/);
});
