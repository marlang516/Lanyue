/**
 * core/openingSlot 单测：「正在打开的元素」的归属与收回。
 *
 * 元素类型是泛型对象，这里用普通对象占位，不需要 DOM。
 */
import test from 'node:test';
import assert from 'node:assert/strict';

const { createOpeningSlot } = await import('../src/renderer/app/core/openingSlot.ts');

const elA = { name: 'a' };
const elB = { name: 'b' };

test('begin + isOpening：标记后即为打开中', () => {
  const slot = createOpeningSlot();
  assert.equal(slot.isOpening(elA), false);
  slot.begin(elA, 1);
  assert.equal(slot.isOpening(elA), true);
  assert.equal(slot.el, elA);
});

test('ownedBy：只有带该序号的请求拥有元素', () => {
  const slot = createOpeningSlot();
  slot.begin(elA, 7);
  assert.equal(slot.ownedBy(elA, 7), true);
  assert.equal(slot.ownedBy(elA, 8), false);
});

test('release：序号不符时不收回（后来的请求可能正在用）', () => {
  const slot = createOpeningSlot();
  slot.begin(elA, 7);
  assert.equal(slot.release(elA, 8), false);
  assert.equal(slot.isOpening(elA), true);
  assert.equal(slot.release(elA, 7), true);
  assert.equal(slot.isOpening(elA), false);
  assert.equal(slot.el, null);
});

test('settle：无条件清掉，不关心是谁打开的（同步交接路径）', () => {
  const slot = createOpeningSlot();
  slot.begin(elA);
  assert.equal(slot.isOpening(elA), true);
  slot.settle(elA);
  assert.equal(slot.isOpening(elA), false);
  assert.equal(slot.el, null);
});

test('两个元素先后打开：current 跟最后一次，旧记录各自独立', () => {
  const slot = createOpeningSlot();
  slot.begin(elA, 1);
  slot.begin(elB, 2);
  assert.equal(slot.el, elB);
  assert.equal(slot.isOpening(elA), true);
  slot.release(elA, 1);
  assert.equal(slot.isOpening(elA), false);
  assert.equal(slot.el, elB);
});

test('同步 begin 不拥有任何序号：ownedBy 恒为 false', () => {
  const slot = createOpeningSlot();
  slot.begin(elA);
  assert.equal(slot.ownedBy(elA, 0), false);
  assert.equal(slot.ownedBy(elA, -1), false);
});
