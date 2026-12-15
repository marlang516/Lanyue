/**
 * core/playbackPhase 单测：交接相位。
 *
 * 先钉住从 handoffSeal / coldSwitch 搬过来的语义，再让 player.ts 改读这台状态机。
 * 纯状态，不需要 DOM。交叉还没接进来，这里不断言它。
 *
 * 交接和冷切会叠在一起：交接失败时冷切载荷必须还在；
 * 交接成功后调用方 clearCold，相位仍停在 handoff，直到 endHandoff。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { register } from 'node:module';

// playbackPhase 内部是无后缀相对 import，node --test 不走 Vite。
register(new URL('./esm-ts-resolve.mjs', import.meta.url).href, {
  parentURL: import.meta.url,
});

const { createPlaybackPhase } = await import('../src/renderer/app/core/playbackPhase.ts');

test('默认 idle，没有交接', () => {
  const phase = createPlaybackPhase();
  assert.equal(phase.kind, 'idle');
  assert.equal(phase.handoffActive, false);
});

test('beginHandoff：进入 handoff；重复 begin 仍是 handoff', () => {
  const phase = createPlaybackPhase();
  phase.beginHandoff();
  assert.equal(phase.kind, 'handoff');
  assert.equal(phase.handoffActive, true);
  phase.beginHandoff();
  assert.equal(phase.kind, 'handoff');
  assert.equal(phase.handoffActive, true);
});

test('endHandoff：回到 idle；未 begin 就 end 保持 idle', () => {
  const phase = createPlaybackPhase();
  phase.endHandoff();
  assert.equal(phase.kind, 'idle');
  assert.equal(phase.handoffActive, false);
  phase.beginHandoff();
  phase.endHandoff();
  assert.equal(phase.kind, 'idle');
  assert.equal(phase.handoffActive, false);
  phase.endHandoff();
  assert.equal(phase.kind, 'idle');
});

test('beginHandoff / endHandoff 可以再次成对', () => {
  const phase = createPlaybackPhase();
  phase.beginHandoff();
  phase.endHandoff();
  phase.beginHandoff();
  assert.equal(phase.kind, 'handoff');
  phase.endHandoff();
  assert.equal(phase.kind, 'idle');
  assert.equal(phase.handoffActive, false);
});

test('beginCold：默认是 cold，无挂起目标', () => {
  const phase = createPlaybackPhase();
  phase.beginCold();
  assert.equal(phase.kind, 'cold');
  assert.equal(phase.coldActive, true);
  assert.equal(phase.coldSawEnded, false);
  assert.equal(phase.pendingIndex, -1);
  assert.equal(phase.pendingKey, '');
  assert.equal(phase.handoffActive, false);
});

test('beginCold：带上挂起目标与 held 元素', () => {
  const phase = createPlaybackPhase();
  phase.beginCold({ heldEl: 'el-a', pendingIndex: 3, pendingKey: 'k:netease' });
  assert.equal(phase.kind, 'cold');
  assert.equal(phase.pendingIndex, 3);
  assert.equal(phase.pendingKey, 'k:netease');
  assert.equal(phase.takeHeldElement(), 'el-a');
  assert.equal(phase.takeHeldElement(), null);
  assert.equal(phase.kind, 'cold', '取走 held 不解除封印');
});

test('noteColdEnded：只记 ended，不改封印与挂起目标', () => {
  const phase = createPlaybackPhase();
  phase.beginCold({ pendingIndex: 2, pendingKey: 'k' });
  phase.noteColdEnded();
  assert.equal(phase.coldSawEnded, true);
  assert.equal(phase.kind, 'cold');
  assert.equal(phase.pendingIndex, 2);
  assert.equal(phase.pendingKey, 'k');
});

test('resetColdPending：只清挂起目标与 held，封印保持', () => {
  const phase = createPlaybackPhase();
  phase.beginCold({ heldEl: 'el-a', pendingIndex: 1, pendingKey: 'k', sawEnded: true });
  phase.resetColdPending();
  assert.equal(phase.kind, 'cold');
  assert.equal(phase.coldActive, true);
  assert.equal(phase.coldSawEnded, true);
  assert.equal(phase.pendingIndex, -1);
  assert.equal(phase.pendingKey, '');
  assert.equal(phase.takeHeldElement(), null);
});

test('clearCold：回到 idle', () => {
  const phase = createPlaybackPhase();
  phase.beginCold({ heldEl: 'el-a', pendingIndex: 4, pendingKey: 'k', sawEnded: true });
  phase.clearCold();
  assert.equal(phase.kind, 'idle');
  assert.equal(phase.coldActive, false);
  assert.equal(phase.coldSawEnded, false);
  assert.equal(phase.pendingIndex, -1);
  assert.equal(phase.pendingKey, '');
  assert.equal(phase.takeHeldElement(), null);
});

test('shiftColdPending：没有挂起目标时是空操作，有则应用映射', () => {
  const phase = createPlaybackPhase();
  let calls = 0;
  phase.shiftColdPending((idx) => { calls += 1; return idx; });
  assert.equal(calls, 0);
  phase.beginCold({ pendingIndex: 5 });
  phase.shiftColdPending((idx) => idx - 2);
  assert.equal(phase.pendingIndex, 3);
});

test('beginCold 可重复调用：上一次的 sawEnded / held / 挂起目标不残留', () => {
  const phase = createPlaybackPhase();
  phase.beginCold({ heldEl: 'old', sawEnded: true, pendingIndex: 9, pendingKey: 'old' });
  phase.beginCold();
  assert.equal(phase.coldSawEnded, false);
  assert.equal(phase.pendingIndex, -1);
  assert.equal(phase.pendingKey, '');
  assert.equal(phase.takeHeldElement(), null);
  assert.equal(phase.kind, 'cold');
});

test('交接压在冷切上：不丢冷切载荷，结束后回到 cold', () => {
  const phase = createPlaybackPhase();
  phase.beginCold({ heldEl: 'el-a', pendingIndex: 2, pendingKey: 'k', sawEnded: true });
  phase.beginHandoff();
  assert.equal(phase.kind, 'handoff');
  assert.equal(phase.handoffActive, true);
  assert.equal(phase.coldActive, true);
  assert.equal(phase.coldSawEnded, true);
  assert.equal(phase.pendingIndex, 2);
  assert.equal(phase.pendingKey, 'k');
  phase.endHandoff();
  assert.equal(phase.kind, 'cold');
  assert.equal(phase.handoffActive, false);
  assert.equal(phase.takeHeldElement(), 'el-a');
});

test('交接成功后先清冷切：相位仍是 handoff，收口才回 idle', () => {
  const phase = createPlaybackPhase();
  phase.beginCold({ pendingIndex: 1, pendingKey: 'k' });
  phase.beginHandoff();
  phase.clearCold();
  assert.equal(phase.kind, 'handoff');
  assert.equal(phase.coldActive, false);
  assert.equal(phase.pendingIndex, -1);
  phase.endHandoff();
  assert.equal(phase.kind, 'idle');
  assert.equal(phase.handoffActive, false);
});
