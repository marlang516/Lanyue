/**
 * 沉浸视觉共用的帧循环壳与数字/画布工具。
 *
 * 四个视觉模块（微尘、频谱、星尘、桌面两扇窗）都把时序交给这一份，
 * 这里钉住它只承诺的那几件事：满帧走 rAF、便宜档隔 frameMs、停与销毁后不再排帧。
 */

'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

async function mod(path) {
  return import('../src/renderer/app/core/' + path);
}

/** 假的 rAF/定时器 host：手动推进，不依赖真实时钟。 */
function fakeHost() {
  const log = [];
  let rafCb = null;
  let timerCb = null;
  let nextId = 1;
  return {
    log,
    host: {
      requestFrame(cb) {
        rafCb = cb;
        log.push('raf');
        return nextId++;
      },
      cancelFrame(id) {
        rafCb = null;
        log.push('cancel:' + id);
      },
      timeout(cb, ms) {
        timerCb = cb;
        log.push('timer:' + ms);
        return nextId++;
      },
      clearTimer(id) {
        timerCb = null;
        log.push('clear:' + id);
      },
    },
    rafNow(now) {
      const cb = rafCb;
      rafCb = null;
      if (cb) cb(now);
    },
    timerNow() {
      const cb = timerCb;
      timerCb = null;
      if (cb) cb();
    },
    pending() {
      return !!(rafCb || timerCb);
    },
  };
}

test('满帧档：每一帧都要下一根动画帧', async () => {
  const { createFrameLoop } = await mod('frameLoop.js');
  const fake = fakeHost();
  const seen = [];
  const loop = createFrameLoop(fake.host, (now) => {
    seen.push(now);
    return 0;
  });
  loop.start();
  assert.equal(loop.running(), true);
  fake.rafNow(10);
  fake.rafNow(26);
  assert.deepEqual(seen, [10, 26]);
  assert.equal(fake.pending(), true, '满帧档一帧接一帧，不该停');
  loop.stop();
  assert.equal(loop.running(), false);
  assert.equal(fake.pending(), false);
});

test('便宜档：按 frameMs 排定时器，到点再回动画帧', async () => {
  const { createFrameLoop } = await mod('frameLoop.js');
  const fake = fakeHost();
  const seen = [];
  const loop = createFrameLoop(fake.host, (now) => {
    seen.push(now);
    return 200;
  });
  loop.start();
  fake.rafNow(20);
  assert.equal(fake.pending(), true, '等待期间定时器在跑');
  assert.ok(fake.log.includes('timer:200'));
  fake.timerNow();
  assert.equal(loop.running(), true);
  fake.rafNow(240);
  assert.deepEqual(seen, [20, 240]);
  loop.stop();
  assert.equal(fake.pending(), false);
});

test('一帧返回 null 就不再排帧；dispose 之后 start 也不动', async () => {
  const { createFrameLoop } = await mod('frameLoop.js');
  const fake = fakeHost();
  let frames = 0;
  const loop = createFrameLoop(fake.host, () => {
    frames += 1;
    return frames >= 2 ? null : 0;
  });
  loop.start();
  fake.rafNow(1);
  assert.equal(fake.pending(), true);
  fake.rafNow(2);
  assert.equal(frames, 2);
  assert.equal(fake.pending(), false, '返回 null 后这一拍就到头了');
  assert.equal(loop.running(), false);

  loop.start();
  loop.dispose();
  const before = fake.log.length;
  loop.start();
  assert.equal(fake.log.length, before, '销毁后不再排帧');
  fake.timerNow();
  assert.equal(loop.running(), false);
});

test('已经在跑时 start 不重复排帧', async () => {
  const { createFrameLoop } = await mod('frameLoop.js');
  const fake = fakeHost();
  const loop = createFrameLoop(fake.host, () => 0);
  loop.start();
  loop.start();
  assert.equal(fake.log.filter((e) => e === 'raf').length, 1);
  loop.stop();
});

test('便宜档限频：满帧档每一拍都画，便宜档隔够 frameMs 才画', async () => {
  const { shouldPaintCheapFrame } = await mod('frameLoop.js');
  const full = { visible: true, tier: 'full', frameMs: 16 };
  const cheap = { visible: true, tier: 'cheap', frameMs: 200 };
  const off = { visible: false, tier: 'off', frameMs: 0 };
  assert.equal(shouldPaintCheapFrame(-1, 0, full, 200), true);
  assert.equal(shouldPaintCheapFrame(0, 1, full, 200), true);
  assert.equal(shouldPaintCheapFrame(0, 199, cheap, 200), false);
  assert.equal(shouldPaintCheapFrame(0, 200, cheap, 200), true);
  assert.equal(shouldPaintCheapFrame(0, 50, { visible: true, tier: 'cheap', frameMs: 0 }, 200), false);
  assert.equal(shouldPaintCheapFrame(-1, 50, { visible: true, tier: 'cheap', frameMs: 0 }, 200), true);
  assert.equal(shouldPaintCheapFrame(0, 10, off, 200), false);
  assert.equal(shouldPaintCheapFrame(0, 10, null, 200), false);
  assert.equal(shouldPaintCheapFrame(0, NaN, { visible: true, tier: 'cheap', frameMs: 200 }, 200), false);
});

test('surface 与隐藏态计划：认得的三种 surface，其余落回 main', async () => {
  const { asOverlaySurface, hiddenOverlayPlan } = await mod('frameLoop.js');
  assert.equal(asOverlaySurface('desktop'), 'desktop');
  assert.equal(asOverlaySurface('fullscreen'), 'fullscreen');
  assert.equal(asOverlaySurface('main'), 'main');
  assert.equal(asOverlaySurface('nope'), 'main');
  assert.equal(asOverlaySurface(undefined), 'main');
  assert.deepEqual(hiddenOverlayPlan('desktop'), {
    visible: false,
    tier: 'off',
    count: 0,
    frameMs: 0,
    blocksPointer: false,
    obstructsLyrics: false,
    animate: false,
    surface: 'desktop',
  });
});

test('clamp01 与 deltaSeconds：NaN、越界、切后台的一大跳', async () => {
  const { clamp01, deltaSeconds } = await mod('num.js');
  assert.equal(clamp01(NaN), 0);
  assert.equal(clamp01(Infinity), 0);
  assert.equal(clamp01(-1), 0);
  assert.equal(clamp01(0.25), 0.25);
  assert.equal(clamp01('0.5'), 0.5);
  assert.equal(clamp01(3), 1);
  assert.equal(clamp01(undefined), 0);
  assert.equal(deltaSeconds(16), 0.016);
  assert.equal(deltaSeconds(-5), 0);
  assert.equal(deltaSeconds(NaN), 0);
  assert.equal(deltaSeconds(90000), 0.4);
});

test('画布壳：按版面与 dpr 改缓冲区，dpr 封顶，太小或没上下文时不画', async () => {
  const { backingContext, clearBacking } = await mod('canvas2d.js');
  const calls = [];
  const ctx = {
    setTransform: (...a) => calls.push(['setTransform', a]),
    clearRect: (...a) => calls.push(['clearRect', a]),
  };
  const canvas = {
    clientWidth: 320,
    clientHeight: 180,
    width: 300,
    height: 150,
    getContext: () => ctx,
  };
  const prev = globalThis.window;
  try {
    globalThis.window = { devicePixelRatio: 3 };
    const got = backingContext(canvas, 320, 180);
    assert.equal(got, ctx);
    assert.equal(canvas.width, 640, 'dpr 封顶 2');
    assert.equal(canvas.height, 360);
    assert.deepEqual(calls[0], ['setTransform', [2, 0, 0, 2, 0, 0]]);

    const small = { ...canvas, getContext: () => ctx };
    assert.equal(backingContext(small, 1, 1), null, '不到 2×2 不算画过');
    assert.equal(backingContext(null, 320, 180), null);
    assert.equal(backingContext({ clientWidth: 320, clientHeight: 180 }, 320, 180), null);

    const star = { clientWidth: 320, clientHeight: 180, width: 0, height: 0, getContext: () => ctx };
    backingContext(star, 320, 180, 1.5);
    assert.equal(star.width, 480);
    assert.equal(star.height, 270);

    calls.length = 0;
    clearBacking({ width: 640, height: 360, getContext: () => ctx });
    assert.deepEqual(calls, [
      ['setTransform', [1, 0, 0, 1, 0, 0]],
      ['clearRect', [0, 0, 640, 360]],
    ]);
  } finally {
    if (prev === undefined) delete globalThis.window;
    else globalThis.window = prev;
  }
});
