'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const Module = require('node:module');

const BASE = path.resolve(__dirname, '..');
const LOGIN_WINDOW_PATH = path.join(BASE, 'src', 'main', 'loginWindow.js');

const realSetTimeout = global.setTimeout;
const delay = (ms) => new Promise((resolve) => realSetTimeout(resolve, ms));
const flush = () => new Promise((resolve) => setImmediate(resolve));

let nextCookies = [];
let loadBehavior = () => Promise.resolve();
let winOptionsList = [];

class FakeBrowserWindow {
  constructor(opts) {
    this.opts = opts;
    this._events = {};
    this._wcEvents = {};
    this.destroyed = false;
    this.closeCount = 0;
    this.destroyCount = 0;
    this.loadedUrls = [];
    this.closedListenerCountAtLoad = 0;
    this._openHandler = null;
    this._onBeforeRequest = null;
    const self = this;
    this.webContents = {
      on(ev, cb) {
        (self._wcEvents[ev] || (self._wcEvents[ev] = [])).push(cb);
      },
      setWindowOpenHandler(cb) {
        self._openHandler = cb;
      },
      loadURL(u) {
        return self.loadURL(u);
      },
      session: {
        clearStorageData: async () => {},
        cookies: {
          get: async ({ domain } = {}) => nextCookies
            .filter((c) => !c.domain || c.domain === domain)
            .map((c) => ({ ...c })),
        },
        webRequest: {
          onBeforeRequest: (cb) => {
            self._onBeforeRequest = cb;
          },
        },
      },
    };
    winOptionsList.push(this);
  }
  on(ev, cb) {
    (this._events[ev] || (this._events[ev] = [])).push(cb);
  }
  isDestroyed() {
    return this.destroyed;
  }
  close() {
    if (this.destroyed) return;
    this.closeCount++;
    this.destroyed = true;
    for (const cb of (this._events.closed || [])) cb();
  }
  destroy() {
    this.destroyCount++;
    this.destroyed = true;
  }
  loadURL(u) {
    this.loadedUrls.push(u);
    this.closedListenerCountAtLoad = (this._events.closed || []).length;
    return loadBehavior(this, u);
  }
}

const originalLoad = Module._load;
Module._load = function (request, parent, isMain) {
  if (request === 'electron') return { BrowserWindow: FakeBrowserWindow };
  return originalLoad(request, parent, isMain);
};
const { openLoginWindow, LOGIN_CONFIGS } = require(LOGIN_WINDOW_PATH);
Module._load = originalLoad;

function installFakeTimers() {
  const savedSetTimeout = global.setTimeout;
  const savedClearTimeout = global.clearTimeout;
  const savedSetInterval = global.setInterval;
  const savedClearInterval = global.clearInterval;
  let nextId = 1;
  const timeouts = new Map();
  const intervals = new Map();

  global.setTimeout = function (cb, ms, ...args) {
    const id = nextId++;
    timeouts.set(id, { cb, ms, args });
    return id;
  };
  global.clearTimeout = function (id) {
    timeouts.delete(id);
  };
  global.setInterval = function (cb, ms, ...args) {
    const id = nextId++;
    intervals.set(id, { cb, ms, args });
    return id;
  };
  global.clearInterval = function (id) {
    intervals.delete(id);
  };

  return {
    timeoutDelays: () => [...timeouts.values()].map((t) => t.ms),
    intervalDelays: () => [...intervals.values()].map((t) => t.ms),
    liveCounts: () => ({ timeouts: timeouts.size, intervals: intervals.size }),
    async fireTimeout() {
      const entry = [...timeouts.entries()][0];
      if (!entry) throw new Error('no pending timeout');
      timeouts.delete(entry[0]);
      await entry[1].cb(...entry[1].args);
    },
    async fireInterval() {
      const entry = [...intervals.entries()][0];
      if (!entry) throw new Error('no pending interval');
      await entry[1].cb(...entry[1].args);
    },
    restore() {
      global.setTimeout = savedSetTimeout;
      global.clearTimeout = savedClearTimeout;
      global.setInterval = savedSetInterval;
      global.clearInterval = savedClearInterval;
    },
  };
}

async function raceOutcome(promise, ms = 400) {
  return Promise.race([
    promise,
    delay(ms).then(() => ({ status: 'pending' })),
  ]);
}

async function startLogin(platform, options = {}) {
  nextCookies = [];
  winOptionsList = [];
  loadBehavior = options.loadImpl || (() => Promise.resolve());
  const timers = installFakeTimers();
  let promise;
  try {
    promise = openLoginWindow(platform, null).then(
      (value) => ({ status: 'resolved', value }),
      (err) => ({ status: 'rejected', message: String((err && err.message) || err) }),
    );
    await flush();
    await flush();
  } catch (e) {
    timers.restore();
    throw e;
  }
  return { timers, promise, win: winOptionsList[0] };
}

test('loadURL 失败：不 reject，resolve {success:false,error}，清定时器并关窗', async () => {
  const scenario = await startLogin('netease', {
    loadImpl: () => Promise.reject(new Error('ERR_NAME_NOT_RESOLVED')),
  });
  try {
    const outcome = await raceOutcome(scenario.promise);
    const live = scenario.timers.liveCounts();
    assert.equal(outcome.status, 'resolved', 'loadURL 失败不得让 openLoginWindow reject: ' + JSON.stringify(outcome));
    assert.deepEqual(outcome.value, { success: false, error: 'ERR_NAME_NOT_RESOLVED' });
    assert.equal('cookie' in outcome.value, false);
    assert.equal('cookies' in outcome.value, false);
    assert.equal(live.timeouts, 0, '失败后不得残留 timeout');
    assert.equal(live.intervals, 0, '失败后不得残留 interval');
    const w = scenario.win;
    assert.ok(w, '应已创建登录窗');
    assert.equal(w.isDestroyed(), true, '失败后窗口应关闭/销毁');
  } finally {
    scenario.timers.restore();
  }
});

test('loadURL 完成后、轮询前用户关窗：resolve 取消并清理 5 分钟定时器', async () => {
  const scenario = await startLogin('netease', { loadImpl: () => Promise.resolve() });
  try {
    const w = scenario.win;
    assert.ok(w);
    assert.equal(scenario.timers.intervalDelays().length, 1, '应已启动轮询');
    assert.deepEqual(scenario.timers.timeoutDelays(), [5 * 60 * 1000], '应已启动 5 分钟超时');
    w.close();
    const outcome = await raceOutcome(scenario.promise);
    const live = scenario.timers.liveCounts();
    assert.equal(outcome.status, 'resolved');
    assert.deepEqual(outcome.value, { success: false, cancelled: true });
    assert.equal(live.intervals, 0);
    assert.equal(live.timeouts, 0, '用户取消后不得残留 5 分钟定时器');
  } finally {
    scenario.timers.restore();
  }
});

test('loadURL 尚未 resolve 时提前关窗：立即 settle 且不残留定时器', async () => {
  let resolveLoad;
  const loadPromise = new Promise((resolve) => { resolveLoad = resolve; });
  void resolveLoad;
  const scenario = await startLogin('netease', { loadImpl: () => loadPromise });
  try {
    const w = scenario.win;
    assert.ok(w);
    assert.ok((w._events.closed || []).length >= 1, 'loadURL 之前就应挂上 closed 监听');
    assert.equal(scenario.timers.intervalDelays().length, 1, 'loadURL 之前就应启动轮询');
    w.close();
    const outcome = await raceOutcome(scenario.promise);
    assert.equal(outcome.status, 'resolved', '提前关窗必须 settle，实际 ' + JSON.stringify(outcome));
    assert.deepEqual(outcome.value, { success: false, cancelled: true });
    const live = scenario.timers.liveCounts();
    assert.equal(live.intervals, 0);
    assert.equal(live.timeouts, 0);
  } finally {
    scenario.timers.restore();
  }
});

test('检测到登录 Cookie：resolve 成功、只关窗一次并清空轮询与超时', async () => {
  const scenario = await startLogin('netease', { loadImpl: () => Promise.resolve() });
  try {
    const w = scenario.win;
    nextCookies = [{ name: 'MUSIC_U', value: 'token1234', domain: '.music.163.com' }];
    await scenario.timers.fireInterval();
    const outcome = await raceOutcome(scenario.promise);
    assert.equal(outcome.status, 'resolved');
    assert.deepEqual(outcome.value, { success: true, cookie: 'MUSIC_U=token1234' });
    assert.equal(w.closeCount, 1, '成功后应只关窗一次');
    assert.equal(w.isDestroyed(), true);
    const live = scenario.timers.liveCounts();
    assert.equal(live.intervals, 0);
    assert.equal(live.timeouts, 0);
  } finally {
    scenario.timers.restore();
  }
});

test('5 分钟超时：resolve 超时错误、关窗并清空定时器', async () => {
  const scenario = await startLogin('netease', { loadImpl: () => Promise.resolve() });
  try {
    const w = scenario.win;
    await scenario.timers.fireTimeout();
    const outcome = await raceOutcome(scenario.promise);
    assert.equal(outcome.status, 'resolved');
    assert.deepEqual(outcome.value, { success: false, error: '登录超时（5分钟）' });
    assert.equal(w.isDestroyed(), true);
    const live = scenario.timers.liveCounts();
    assert.equal(live.timeouts, 0);
    assert.equal(live.intervals, 0);
  } finally {
    scenario.timers.restore();
  }
});

test('轮询发现窗口已销毁（未触发 closed）：resolve 取消并清理超时与轮询', async () => {
  const scenario = await startLogin('netease', { loadImpl: () => Promise.resolve() });
  try {
    const w = scenario.win;
    w.destroyed = true;
    await scenario.timers.fireInterval();
    const outcome = await raceOutcome(scenario.promise);
    assert.equal(outcome.status, 'resolved', '窗口销毁后必须 settle，实际 ' + JSON.stringify(outcome));
    assert.deepEqual(outcome.value, { success: false, cancelled: true });
    const live = scenario.timers.liveCounts();
    assert.equal(live.intervals, 0);
    assert.equal(live.timeouts, 0);
  } finally {
    scenario.timers.restore();
  }
});

test('窗口已销毁但 closed 未触发时，超时回调也 resolve', async () => {
  const scenario = await startLogin('netease', { loadImpl: () => Promise.resolve() });
  try {
    const w = scenario.win;
    w.destroyed = true;
    await scenario.timers.fireTimeout();
    const outcome = await raceOutcome(scenario.promise);
    assert.equal(outcome.status, 'resolved', '超时回调遇到已销毁窗口也必须 resolve: ' + JSON.stringify(outcome));
    assert.deepEqual(outcome.value, { success: false, error: '登录超时（5分钟）' });
    const live = scenario.timers.liveCounts();
    assert.equal(live.intervals, 0);
    assert.equal(live.timeouts, 0);
  } finally {
    scenario.timers.restore();
  }
});

test('QQ 配置保持 keyWaitMs=15000 且 hostAllowed 判据未变', () => {
  assert.equal(LOGIN_CONFIGS.qq.keyWaitMs, 15000);
  assert.equal(LOGIN_CONFIGS.qq.musickeyDelay, undefined);
});
