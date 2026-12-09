/**
 * core/coldSwitch 单测：冷切 / 换源封印的迁移。
 *
 * 元素类型是泛型，这里用字符串占位，不需要 DOM。
 */
import test from 'node:test';
import assert from 'node:assert/strict';

const { createColdSwitch } = await import('../src/renderer/app/core/coldSwitch.ts');

test('begin：默认是封印中、无挂起目标、无 held 元素', () => {
  const sw = createColdSwitch();
  sw.begin();
  assert.equal(sw.active, true);
  assert.equal(sw.sawEnded, false);
  assert.equal(sw.pendingIndex, -1);
  assert.equal(sw.pendingKey, '');
  assert.equal(sw.heldEl, null);
});

test('begin：带上挂起目标与 held 元素', () => {
  const sw = createColdSwitch();
  sw.begin({ heldEl: 'el-a', pendingIndex: 3, pendingKey: 'k:netease' });
  assert.equal(sw.active, true);
  assert.equal(sw.pendingIndex, 3);
  assert.equal(sw.pendingKey, 'k:netease');
  assert.equal(sw.heldEl, 'el-a');
});

test('noteActiveEnded：只记 ended，不改封印与挂起目标', () => {
  const sw = createColdSwitch();
  sw.begin({ pendingIndex: 2 });
  sw.noteActiveEnded();
  assert.equal(sw.sawEnded, true);
  assert.equal(sw.active, true);
  assert.equal(sw.pendingIndex, 2);
});

test('takeHeldElement：取走后 held 清空，可重复取', () => {
  const sw = createColdSwitch();
  sw.begin({ heldEl: 'el-a' });
  assert.equal(sw.takeHeldElement(), 'el-a');
  assert.equal(sw.heldEl, null);
  assert.equal(sw.takeHeldElement(), null);
});

test('resetPending：只清挂起目标与 held，封印保持（非 hold 分支语义）', () => {
  const sw = createColdSwitch();
  sw.begin({ heldEl: 'el-a', pendingIndex: 1, pendingKey: 'k' });
  sw.resetPending();
  assert.equal(sw.active, true);
  assert.equal(sw.pendingIndex, -1);
  assert.equal(sw.pendingKey, '');
  assert.equal(sw.heldEl, null);
});

test('clear：全部归零（请求收口 / 用户取消）', () => {
  const sw = createColdSwitch();
  sw.begin({ heldEl: 'el-a', pendingIndex: 4, pendingKey: 'k', sawEnded: true });
  sw.clear();
  assert.equal(sw.active, false);
  assert.equal(sw.sawEnded, false);
  assert.equal(sw.pendingIndex, -1);
  assert.equal(sw.pendingKey, '');
  assert.equal(sw.heldEl, null);
});

test('shiftPending：没有挂起目标时是空操作', () => {
  const sw = createColdSwitch();
  let calls = 0;
  sw.shiftPending((idx) => { calls += 1; return idx; });
  assert.equal(calls, 0);
});

test('shiftPending：有挂起目标时应用映射（重排 / 删除共用）', () => {
  const sw = createColdSwitch();
  sw.begin({ pendingIndex: 5 });
  sw.shiftPending((idx) => idx - 2);
  assert.equal(sw.pendingIndex, 3);
});

test('begin 可重复调用：上一次的 sawEnded / held 不会残留', () => {
  const sw = createColdSwitch();
  sw.begin({ heldEl: 'old', sawEnded: true, pendingIndex: 9, pendingKey: 'old' });
  sw.begin();
  assert.equal(sw.sawEnded, false);
  assert.equal(sw.heldEl, null);
  assert.equal(sw.pendingIndex, -1);
  assert.equal(sw.pendingKey, '');
});
