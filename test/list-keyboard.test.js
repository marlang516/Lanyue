/**
 * core/listKeyboard 单测：键盘导航与 roving tabindex 的纯逻辑。
 *
 * 重点两条不变量（实现里专门写注释防回归）：
 *   1. 下标 0 是合法高亮，不能用 || -1 当成「无高亮」，否则首行 ↓/Enter 卡死；
 *   2. 越界 / 非有限下标按「无高亮」处理，`count` 一律向下取整且不小于 0。
 */
import test from 'node:test';
import assert from 'node:assert/strict';

const { resolveKeyboardAction, tabIndexFor } = await import('../src/renderer/app/core/listKeyboard.ts');

const act = (key, index, count) => resolveKeyboardAction(key, { index, count });

test('没有行时任何键都不动作', () => {
  for (const count of [0, -3, NaN, undefined]) {
    assert.equal(act('ArrowDown', 0, count), null);
    assert.equal(act('ArrowUp', 0, count), null);
    assert.equal(act('Enter', 0, count), null);
    assert.equal(act('Escape', 0, count), null);
  }
});

test('无高亮：↓/↑ 都落到首行，Home/End 跳首尾，Enter 不动作', () => {
  assert.deepEqual(act('ArrowDown', -1, 5), { type: 'move', index: 0 });
  assert.deepEqual(act('ArrowUp', -1, 5), { type: 'move', index: 0 });
  assert.deepEqual(act('Home', -1, 5), { type: 'move', index: 0 });
  assert.deepEqual(act('End', -1, 5), { type: 'move', index: 4 });
  assert.equal(act('Enter', -1, 5), null);
});

test('高亮 0 是合法值：↓ 到 1、↑ 留在 0、Enter 触发第 0 行', () => {
  assert.deepEqual(act('ArrowDown', 0, 5), { type: 'move', index: 1 });
  assert.deepEqual(act('ArrowUp', 0, 5), { type: 'move', index: 0 });
  assert.deepEqual(act('Enter', 0, 5), { type: 'activate', index: 0 });
});

test('中间行上下移动', () => {
  assert.deepEqual(act('ArrowDown', 2, 5), { type: 'move', index: 3 });
  assert.deepEqual(act('ArrowUp', 2, 5), { type: 'move', index: 1 });
});

test('末行 ↓ 夹住不越界', () => {
  assert.deepEqual(act('ArrowDown', 4, 5), { type: 'move', index: 4 });
  assert.deepEqual(act('Enter', 4, 5), { type: 'activate', index: 4 });
});

test('越界下标夹到末行', () => {
  assert.deepEqual(act('ArrowDown', 10, 5), { type: 'move', index: 4 });
  assert.deepEqual(act('ArrowUp', 10, 5), { type: 'move', index: 3 });
  assert.deepEqual(act('Enter', 10, 5), { type: 'activate', index: 4 });
});

test('负 / 非有限下标视为无高亮', () => {
  assert.deepEqual(act('ArrowDown', -5, 5), { type: 'move', index: 0 });
  assert.equal(act('Enter', -5, 5), null);
  assert.deepEqual(act('ArrowDown', NaN, 5), { type: 'move', index: 0 });
  assert.equal(act('Enter', NaN, 5), null);
});

test('Home / End / 未知键', () => {
  assert.deepEqual(act('Home', 2, 5), { type: 'move', index: 0 });
  assert.deepEqual(act('End', 2, 5), { type: 'move', index: 4 });
  assert.equal(act('a', 2, 5), null);
  assert.equal(act('Tab', 2, 5), null);
});

test('Escape 总是清除高亮', () => {
  assert.deepEqual(act('Escape', 2, 5), { type: 'clear', index: -1 });
  assert.deepEqual(act('Escape', -1, 5), { type: 'clear', index: -1 });
});

test('小数 count / index 向下取整', () => {
  assert.deepEqual(act('End', 0, 3.9), { type: 'move', index: 2 });
  assert.deepEqual(act('ArrowDown', 1.7, 5), { type: 'move', index: 2 });
});

test('tabIndexFor：没有行一律 -1', () => {
  assert.equal(tabIndexFor(0, -1, 0), -1);
  assert.equal(tabIndexFor(0, 0, 0), -1);
});

test('tabIndexFor：有高亮时只有高亮行可 Tab', () => {
  assert.equal(tabIndexFor(0, 0, 5), 0, '高亮 0 是合法值');
  assert.equal(tabIndexFor(1, 0, 5), -1);
  assert.equal(tabIndexFor(3, 3, 5), 0);
  assert.equal(tabIndexFor(0, 3, 5), -1);
});

test('tabIndexFor：无高亮兜底到渲染窗口首行（而非固定第 0 行）', () => {
  assert.equal(tabIndexFor(0, -1, 5), 0);
  assert.equal(tabIndexFor(1, -1, 5), -1);
  assert.equal(tabIndexFor(2, -1, 5, 2), 0);
  assert.equal(tabIndexFor(0, -1, 5, 2), -1);
});

test('tabIndexFor：高亮越界 / NaN 回退到首渲染行', () => {
  assert.equal(tabIndexFor(2, 99, 5, 2), 0);
  assert.equal(tabIndexFor(2, NaN, 5, 2), 0);
  assert.equal(tabIndexFor(0, 99, 5, 2), -1);
});

test('tabIndexFor：firstRendered 非法按 0 处理，count 向下取整', () => {
  assert.equal(tabIndexFor(0, -1, 5, NaN), 0);
  assert.equal(tabIndexFor(0, -1, 5, -3), 0);
  assert.equal(tabIndexFor(2, 2, 3.9), 0);
  assert.equal(tabIndexFor(3, 2, 3.9), -1);
});
