'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const BASE = path.resolve(__dirname, '..');
const MOD_PATH = path.join(BASE, 'src', 'utils', 'onlineLrc.js');
const LOGGER_PATH = path.join(BASE, 'src', 'utils', 'logger.js');
const onlineLrc = require(MOD_PATH);
const logger = require(LOGGER_PATH);

const realSetTimeout = global.setTimeout;
const delay = (ms) => new Promise((resolve) => realSetTimeout(resolve, ms));
const flush = () => new Promise((resolve) => setImmediate(resolve));

function installFakeTimers() {
  const savedSetTimeout = global.setTimeout;
  const savedClearTimeout = global.clearTimeout;
  const pending = new Map();
  let nextId = 1;
  global.setTimeout = function (cb, ms, ...args) {
    const id = nextId++;
    pending.set(id, { cb, ms, args });
    return id;
  };
  global.clearTimeout = function (id) {
    pending.delete(id);
  };
  return {
    pending: () => [...pending.values()].map((t) => t.ms),
    fireTimeout() {
      const entry = [...pending.entries()][0];
      if (!entry) throw new Error('no pending timeout');
      pending.delete(entry[0]);
      entry[1].cb(...entry[1].args);
    },
    restore() {
      global.setTimeout = savedSetTimeout;
      global.clearTimeout = savedClearTimeout;
    },
  };
}

async function makeTempAudio() {
  const dir = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'lanyue-online-lrc-'));
  const audio = path.join(dir, 'song.mp3');
  const sidecar = path.join(dir, 'song.lrc');
  await fs.promises.writeFile(audio, Buffer.from('fake-audio-bytes'));
  return { dir, audio, sidecar };
}

function cleanupDir(dir) {
  return fs.promises.rm(dir, { recursive: true, force: true });
}

function startRun(filePath, deps) {
  const events = [];
  let resolveNotify;
  const notified = new Promise((resolve) => { resolveNotify = resolve; });
  onlineLrc.setOnlineLrcNotifier((payload) => {
    events.push(payload);
    if (payload && payload.filePath === filePath) resolveNotify(payload);
  });
  const fake = installFakeTimers();
  onlineLrc.scheduleOnlineLrcFetch(filePath, deps);
  return {
    fake,
    events,
    async waitNotify(ms = 800) {
      const result = await Promise.race([
        notified.then((payload) => ({ kind: 'notified', payload })),
        delay(ms).then(() => ({ kind: 'timeout' })),
      ]);
      await flush();
      return result;
    },
  };
}

test('成功落盘 sidecar（UTF-8 BOM）并写 _done，TTL 内再次 schedule 不重复拉取', async () => {
  onlineLrc._reset();
  const { dir, audio, sidecar } = await makeTempAudio();
  let getLyricsCalls = 0;
  const deps = {
    readAudioMetadata: async () => ({ title: '测试歌', artist: '歌手' }),
    getLyrics: async () => {
      getLyricsCalls++;
      return { lrc: '[00:00.00]hello' };
    },
  };
  try {
    const first = startRun(audio, deps);
    let outcome;
    try {
      outcome = await first.waitNotify();
      assert.equal(first.fake.pending().length, 0, '成功后不得残留 10s 超时定时器，实际: ' + JSON.stringify(first.fake.pending()));
    } finally {
      first.fake.restore();
    }
    assert.equal(outcome.kind, 'notified', '应收到 fetched 通知');
    assert.equal(outcome.payload.source, 'fetched');
    assert.equal(outcome.payload.lrc, '[00:00.00]hello');
    assert.equal(getLyricsCalls, 1);

    const bytes = await fs.promises.readFile(sidecar);
    assert.deepEqual([...bytes.subarray(0, 3)], [0xef, 0xbb, 0xbf], 'sidecar 应以 UTF-8 BOM 开头');
    assert.equal(bytes.subarray(3).toString('utf8'), '[00:00.00]hello');

    const second = startRun(audio, deps);
    try {
      await delay(80);
      assert.equal(getLyricsCalls, 1, '成功结果为 TTL 内再次 schedule 不应重复调用 getLyrics');
      assert.equal(second.events.length, 0, '命中 _done 不应重复通知');
      assert.equal(second.fake.pending().length, 0, '命中 _done 不应创建超时定时器');
    } finally {
      second.fake.restore();
    }
  } finally {
    await cleanupDir(dir);
  }
});

test('已有非空 sidecar 时跳过网络拉取（getLyrics 0 次、不通知、不覆盖）', async () => {
  onlineLrc._reset();
  const { dir, audio, sidecar } = await makeTempAudio();
  await fs.promises.writeFile(sidecar, 'existing lrc', 'utf8');
  let getLyricsCalls = 0;
  const deps = {
    readAudioMetadata: async () => ({ title: '测试歌', artist: '歌手' }),
    getLyrics: async () => {
      getLyricsCalls++;
      return { lrc: '[00:00.00]new' };
    },
  };
  try {
    const run = startRun(audio, deps);
    try {
      await delay(100);
      await flush();
      assert.equal(getLyricsCalls, 0, '已有非空 sidecar 不应再调用 getLyrics');
      assert.equal(run.events.length, 0, '已有 sidecar 不应重复通知');
      assert.equal(run.fake.pending().length, 0, '跳过时不应创建超时定时器');
    } finally {
      run.fake.restore();
    }
    assert.equal(await fs.promises.readFile(sidecar, 'utf8'), 'existing lrc', '已有 sidecar 不应被覆盖');
  } finally {
    await cleanupDir(dir);
  }
});

test('sidecar 写入失败：logger.warn、不写 _done 可重试；修复后成功才写 _done', async () => {
  onlineLrc._reset();
  const { dir, audio, sidecar } = await makeTempAudio();
  let getLyricsCalls = 0;
  const deps = {
    readAudioMetadata: async () => ({ title: '写失败歌', artist: '歌手' }),
    getLyrics: async () => {
      getLyricsCalls++;
      return { lrc: '[00:00.00]hello' };
    },
  };
  const originalWarn = logger.warn;
  const warnMessages = [];
  logger.warn = (...args) => {
    warnMessages.push(args.map((a) => String(a)).join(' '));
  };
  const originalWriteFile = fs.promises.writeFile;
  try {
    fs.promises.writeFile = async () => {
      throw new Error('disk full');
    };
    const first = startRun(audio, deps);
    let firstOutcome;
    try {
      firstOutcome = await first.waitNotify();
      assert.equal(first.fake.pending().length, 0, '写失败后也不得残留超时定时器');
    } finally {
      first.fake.restore();
      fs.promises.writeFile = originalWriteFile;
    }
    assert.equal(firstOutcome.kind, 'notified');
    assert.equal(firstOutcome.payload.source, 'fetched');
    assert.equal(getLyricsCalls, 1);
    assert.ok(
      warnMessages.some((m) => /写入失败|disk full/i.test(m)),
      '写失败应 logger.warn，实际: ' + JSON.stringify(warnMessages),
    );
    await assert.rejects(() => fs.promises.stat(sidecar), /ENOENT/, '写失败不应留下 sidecar');

    const second = startRun(audio, deps);
    let secondOutcome;
    try {
      secondOutcome = await second.waitNotify();
      assert.equal(second.fake.pending().length, 0);
    } finally {
      second.fake.restore();
    }
    assert.equal(secondOutcome.kind, 'notified');
    assert.equal(secondOutcome.payload.source, 'fetched');
    assert.equal(getLyricsCalls, 2, '写失败后再次 schedule 应重试');
    const bytes = await fs.promises.readFile(sidecar);
    assert.deepEqual([...bytes.subarray(0, 3)], [0xef, 0xbb, 0xbf]);

    const third = startRun(audio, deps);
    try {
      await delay(80);
      assert.equal(getLyricsCalls, 2, '成功写入后才写 _done，后续 schedule 不再重拉');
      assert.equal(third.events.length, 0);
    } finally {
      third.fake.restore();
    }
  } finally {
    logger.warn = originalWarn;
    fs.promises.writeFile = originalWriteFile;
    await cleanupDir(dir);
  }
});

test('空结果写入 _done：TTL 内不重拉，假时钟推进 30 分钟后可重拉', async () => {
  onlineLrc._reset();
  const { dir, audio } = await makeTempAudio();
  const realDateNow = Date.now;
  let now = realDateNow();
  Date.now = () => now;
  let getLyricsCalls = 0;
  const deps = {
    readAudioMetadata: async () => ({ title: '空歌词歌', artist: '歌手' }),
    getLyrics: async () => {
      getLyricsCalls++;
      return { lrc: '' };
    },
  };
  try {
    const first = startRun(audio, deps);
    let outcome;
    try {
      outcome = await first.waitNotify();
      assert.equal(first.fake.pending().length, 0, '空结果也不得残留超时定时器');
    } finally {
      first.fake.restore();
    }
    assert.equal(outcome.kind, 'notified');
    assert.equal(outcome.payload.source, 'empty');
    assert.equal(getLyricsCalls, 1);

    const second = startRun(audio, deps);
    try {
      await delay(80);
      assert.equal(getLyricsCalls, 1, 'TTL 内不重拉');
    } finally {
      second.fake.restore();
    }

    now += onlineLrc.ONLINE_LRC_TTL_MS + 1000;
    const third = startRun(audio, deps);
    let thirdOutcome;
    try {
      thirdOutcome = await third.waitNotify();
      assert.equal(third.fake.pending().length, 0);
    } finally {
      third.fake.restore();
    }
    assert.equal(thirdOutcome.kind, 'notified');
    assert.equal(thirdOutcome.payload.source, 'empty');
    assert.equal(getLyricsCalls, 2, 'TTL 过期后应重新拉取');
  } finally {
    Date.now = realDateNow;
    await cleanupDir(dir);
  }
});

test('拉取异常写入 _done 并通知 error：TTL 内不重拉，过期后重试', async () => {
  onlineLrc._reset();
  const { dir, audio } = await makeTempAudio();
  const realDateNow = Date.now;
  let now = realDateNow();
  Date.now = () => now;
  let getLyricsCalls = 0;
  const deps = {
    readAudioMetadata: async () => ({ title: '异常歌', artist: '歌手' }),
    getLyrics: async () => {
      getLyricsCalls++;
      throw new Error('network down');
    },
  };
  try {
    const first = startRun(audio, deps);
    let outcome;
    try {
      outcome = await first.waitNotify();
      assert.equal(first.fake.pending().length, 0, '异常后不得残留超时定时器');
    } finally {
      first.fake.restore();
    }
    assert.equal(outcome.kind, 'notified');
    assert.equal(outcome.payload.source, 'error');
    assert.match(outcome.payload.error, /network down/);
    assert.equal(getLyricsCalls, 1);

    const second = startRun(audio, deps);
    try {
      await delay(80);
      assert.equal(getLyricsCalls, 1, 'TTL 内不重拉');
    } finally {
      second.fake.restore();
    }

    now += onlineLrc.ONLINE_LRC_TTL_MS + 1000;
    const third = startRun(audio, deps);
    let thirdOutcome;
    try {
      thirdOutcome = await third.waitNotify();
      assert.equal(third.fake.pending().length, 0);
    } finally {
      third.fake.restore();
    }
    assert.equal(thirdOutcome.kind, 'notified');
    assert.equal(thirdOutcome.payload.source, 'error');
    assert.equal(getLyricsCalls, 2, 'TTL 过期后应重新尝试');
  } finally {
    Date.now = realDateNow;
    await cleanupDir(dir);
  }
});

test('getLyrics 超时时按空结果通知并写 _done，定时器不残留', async () => {
  onlineLrc._reset();
  const { dir, audio } = await makeTempAudio();
  let getLyricsCalls = 0;
  const deps = {
    readAudioMetadata: async () => ({ title: '超时歌', artist: '歌手' }),
    getLyrics: () => {
      getLyricsCalls++;
      return new Promise(() => {});
    },
  };
  try {
    const run = startRun(audio, deps);
    try {
      await flush();
      await flush();
      assert.deepEqual(run.fake.pending(), [onlineLrc.ONLINE_LRC_TIMEOUT_MS], '应建立 10s 超时定时器');
      run.fake.fireTimeout();
      const outcome = await run.waitNotify();
      assert.equal(outcome.kind, 'notified');
      assert.equal(outcome.payload.source, 'empty');
      assert.equal(outcome.payload.lrc, '');
      assert.equal(getLyricsCalls, 1);
      assert.equal(run.fake.pending().length, 0, '超时触发后不残留定时器');
    } finally {
      run.fake.restore();
    }
    const again = startRun(audio, deps);
    try {
      await delay(80);
      assert.equal(getLyricsCalls, 1, '超时结果 TTL 内不重拉');
      assert.equal(again.events.length, 0);
    } finally {
      again.fake.restore();
    }
  } finally {
    await cleanupDir(dir);
  }
});

test('_done 有界：大量路径后淘汰最旧项，近期项仍命中', async () => {
  onlineLrc._reset();
  const doneMax = typeof onlineLrc.ONLINE_LRC_DONE_MAX === 'number' ? onlineLrc.ONLINE_LRC_DONE_MAX : 5000;
  const reads = new Map();
  const deps = {
    readAudioMetadata: async (fp) => {
      reads.set(fp, (reads.get(fp) || 0) + 1);
      return { title: '', artist: '' };
    },
    getLyrics: async () => ({ lrc: '' }),
  };
  const total = doneMax + 1;
  const firstPath = '/virtual/done-0.mp3';
  const lastPath = '/virtual/done-' + (total - 1) + '.mp3';
  for (let i = 0; i < total; i++) {
    onlineLrc.scheduleOnlineLrcFetch('/virtual/done-' + i + '.mp3', deps);
  }
  const waitForProcessed = async (expectedTotal, timeoutMs) => {
    const start = Date.now();
    for (;;) {
      let sum = 0;
      for (const v of reads.values()) sum += v;
      if (sum >= expectedTotal) return sum;
      if (Date.now() - start > timeoutMs) {
        throw new Error('等待排空任务超时：期望 ' + expectedTotal + '，实际 ' + sum);
      }
      await delay(5);
    }
  };
  await waitForProcessed(total, 15000);
  assert.equal(reads.get(firstPath), 1);

  onlineLrc.scheduleOnlineLrcFetch(firstPath, deps);
  await waitForProcessed(total + 1, 5000);
  assert.equal(reads.get(firstPath), 2, '最旧路径应被淘汰并重新处理（_done 无界则仍命中不会重读）');

  onlineLrc.scheduleOnlineLrcFetch(lastPath, deps);
  await delay(100);
  assert.equal(reads.get(lastPath), 1, '近期路径应仍在 _done 内');
});
