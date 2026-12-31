/**
 * core/gapless 单测：何时可以无缝自动接下一首、曲末两个定时点怎么算。
 */
import test from 'node:test';
import assert from 'node:assert/strict';

const {
  GAPLESS_PREF_KEY,
  GAPLESS_PRE_MS,
  GAPLESS_ARM_WINDOW_MS,
  canGaplessAdvance,
  gaplessRemainingMs,
  planGaplessLead,
} = await import('../src/renderer/app/core/gapless.ts');

const base = {
  enabled: true,
  mode: 'order',
  nextIndex: 1,
  currentIndex: 0,
  hasBuffer: true,
};

test('prefs 键字面量固定为 gaplessEnabled', () => {
  assert.equal(GAPLESS_PREF_KEY, 'gaplessEnabled');
});

test('列表内顺序 / 列表循环、开着开关、下一首已预热时才走无缝', () => {
  assert.equal(canGaplessAdvance(base), true);
  assert.equal(canGaplessAdvance({ ...base, mode: 'list-loop' }), true);
});

test('关掉开关、随机、单曲循环、下一首没预热都不走无缝', () => {
  assert.equal(canGaplessAdvance({ ...base, enabled: false }), false);
  assert.equal(canGaplessAdvance({ ...base, enabled: undefined }), false);
  assert.equal(canGaplessAdvance({ ...base, mode: 'shuffle' }), false);
  assert.equal(canGaplessAdvance({ ...base, mode: 'single' }), false);
  assert.equal(canGaplessAdvance({ ...base, hasBuffer: false }), false);
});

test('交接 / 交叉 / 冷切进行中，或睡眠定时在收尾，都不抢跑', () => {
  assert.equal(canGaplessAdvance({ ...base, handoff: true }), false);
  assert.equal(canGaplessAdvance({ ...base, crossfade: true }), false);
  assert.equal(canGaplessAdvance({ ...base, coldSwitch: true }), false);
  assert.equal(canGaplessAdvance({ ...base, sleepPhase: 'ending' }), false);
  assert.equal(canGaplessAdvance({ ...base, sleepPhase: 'fading' }), false);
  assert.equal(canGaplessAdvance({ ...base, sleepPhase: 'counting' }), true, '普通倒计时不阻止连播');
});

test('没有下一首或下一首是自己时不走无缝', () => {
  assert.equal(canGaplessAdvance({ ...base, nextIndex: null }), false);
  assert.equal(canGaplessAdvance({ ...base, nextIndex: -1 }), false);
  assert.equal(canGaplessAdvance({ ...base, nextIndex: 0, currentIndex: 0 }), false);
});

test('剩余真实时间按倍速折算，未知返回 null', () => {
  assert.equal(gaplessRemainingMs(180, 170, 1), 10000);
  assert.equal(gaplessRemainingMs(180, 170, 2), 5000);
  assert.equal(gaplessRemainingMs(NaN, 10, 1), null);
  assert.equal(gaplessRemainingMs(180, 10, 0), 170000, '脏倍速按 1 处理');
});

test('曲末窗口内给出提前预热与交界交换两个时间点', () => {
  const plan = planGaplessLead(500);
  assert.deepEqual(plan, {
    prestartInMs: 500 - GAPLESS_PRE_MS,
    swapInMs: 500,
  });
  assert.equal(planGaplessLead(GAPLESS_ARM_WINDOW_MS + 1), null, '离结尾太远不排期');
  assert.equal(planGaplessLead(0), null, '已经结束');
  assert.equal(planGaplessLead(null), null);
});

test('已经进入预热提前量时立即预热、到点交换', () => {
  const plan = planGaplessLead(GAPLESS_PRE_MS / 2);
  assert.deepEqual(plan, { prestartInMs: 0, swapInMs: GAPLESS_PRE_MS / 2 });
});
