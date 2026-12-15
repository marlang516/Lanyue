/**
 * core/playbackPhase 单测：交接相位。
 *
 * 先钉住从 handoffSeal 搬过来的开关语义，再让 player.ts 改读这台状态机。
 * 纯状态，不需要 DOM。冷切 / 交叉还没接进来，这里不断言它们。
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
