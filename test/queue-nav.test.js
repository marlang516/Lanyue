/**
 * core/queueNav 单测（FR-F2：队列边界域收敛）
 *
 * 钉住从 player.ts 抽出的纯决策：模式轮换、上一首/下一首落点（含随机与越界回绕）、
 * 目标等于锚点时的分支判定、删队列后的指针迁移、拖拽换序的下标迁移。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  PLAY_MODES,
  nextMode,
  pickNavIndex,
  removeIndexTransition,
  resolveNextOnSame,
  shiftQueueIndex,
} from '../src/renderer/app/core/queueNav.ts';

test('nextMode：顺序 → 列表循环 → 单曲循环 → 随机 → 回到顺序', () => {
  let mode = 'order';
  const seen = [];
  for (let i = 0; i < PLAY_MODES.length; i++) {
    seen.push(mode);
    mode = nextMode(mode);
  }
  assert.deepEqual(seen, ['order', 'list-loop', 'single', 'shuffle']);
  assert.equal(mode, 'order', '四次轮换回到起点');
});

test('nextMode：未知模式回到首个（等价旧的 indexOf 找不到）', () => {
  assert.equal(nextMode('bogus'), 'order');
  assert.equal(nextMode(''), 'order');
});

test('pickNavIndex：空队列 → -1；长度为 0 或负数都不越界', () => {
  assert.equal(pickNavIndex({ length: 0, anchor: 0, mode: 'order', dir: 1 }), -1);
  assert.equal(pickNavIndex({ length: -3, anchor: 0, mode: 'shuffle', dir: -1 }), -1);
});

test('pickNavIndex：顺序模式越界夹端点，列表循环回绕', () => {
  assert.equal(pickNavIndex({ length: 5, anchor: 2, mode: 'order', dir: 1 }), 3);
  assert.equal(pickNavIndex({ length: 5, anchor: 2, mode: 'order', dir: -1 }), 1);
  assert.equal(pickNavIndex({ length: 5, anchor: 4, mode: 'order', dir: 1 }), 4, '队尾再按下一首留在最后一首');
  assert.equal(pickNavIndex({ length: 5, anchor: 0, mode: 'order', dir: -1 }), 0, '队首再按上一首留在第一首');
  assert.equal(pickNavIndex({ length: 5, anchor: 4, mode: 'list-loop', dir: 1 }), 0, '列表循环队尾回第一首');
  assert.equal(pickNavIndex({ length: 5, anchor: 0, mode: 'list-loop', dir: -1 }), 4, '列表循环队首回最后一首');
});

test('pickNavIndex：单曲循环永远锚点；随机不抽到锚点、长度 1 恒 0', () => {
  assert.equal(pickNavIndex({ length: 5, anchor: 3, mode: 'single', dir: 1 }), 3);
  assert.equal(pickNavIndex({ length: 5, anchor: 3, mode: 'single', dir: -1 }), 3);
  assert.equal(pickNavIndex({ length: 1, anchor: 0, mode: 'shuffle', dir: 1 }), 0);

  // 注入随机序列：先抽中锚点（被跳过），再抽到 0
  let calls = 0;
  const random = () => {
    calls++;
    // anchor=2, n=4：第一次 0.5*4=2（==anchor 重抽），之后 0.1*4=0
    return calls === 1 ? 0.5 : 0.1;
  };
  const idx = pickNavIndex({ length: 4, anchor: 2, mode: 'shuffle', dir: 1, random });
  assert.equal(idx, 0);
  assert.equal(calls, 2, '抽到锚点必须重抽');
});

test('pickNavIndex：随机源永远返回锚点时走有界兜底，不死循环', () => {
  const idx = pickNavIndex({ length: 4, anchor: 2, mode: 'shuffle', dir: 1, random: () => 0.5 });
  assert.equal(idx, 3, '兜底取 (anchor+1)%n，保证仍能前进且不是锚点');
});

test('resolveNextOnSame：顺序模式队尾区分自动/手动，循环/随机重播，其余停止', () => {
  assert.equal(resolveNextOnSame({ mode: 'order', auto: true, anchor: 2, length: 3 }), 'continue-end');
  assert.equal(resolveNextOnSame({ mode: 'order', auto: false, anchor: 2, length: 3 }), 'stay');
  assert.equal(resolveNextOnSame({ mode: 'list-loop', auto: false, anchor: 2, length: 3 }), 'restart');
  assert.equal(resolveNextOnSame({ mode: 'list-loop', auto: true, anchor: 2, length: 3 }), 'restart');
  assert.equal(resolveNextOnSame({ mode: 'shuffle', auto: false, anchor: 0, length: 1 }), 'restart');
});

test('resolveNextOnSame：单曲循环不在此函数决策（调用方先行处理）', () => {
  // 防御性：即便被问到 single，也不该导到 continue-end/restart
  const action = resolveNextOnSame({ mode: 'single', auto: true, anchor: 0, length: 1 });
  assert.equal(action === 'restart' || action === 'continue-end', false);
});

test('removeIndexTransition：删空、删当前之前、删当前、删当前之后、删队尾当前', () => {
  assert.deepEqual(removeIndexTransition({ index: 0, queueIdx: 0, length: 1 }), { queueIdx: -1, removedCurrent: true });

  // 删当前之前：指针前移
  assert.deepEqual(removeIndexTransition({ index: 0, queueIdx: 2, length: 4 }), { queueIdx: 1, removedCurrent: false });
  // 删当前之后：指针不动
  assert.deepEqual(removeIndexTransition({ index: 3, queueIdx: 1, length: 4 }), { queueIdx: 1, removedCurrent: false });
  // 删当前（中间）：落回原位置
  assert.deepEqual(removeIndexTransition({ index: 1, queueIdx: 1, length: 4 }), { queueIdx: 1, removedCurrent: true });
  // 删当前（队尾）：落回前一首
  assert.deepEqual(removeIndexTransition({ index: 3, queueIdx: 3, length: 4 }), { queueIdx: 2, removedCurrent: true });
  // 只有两项且删当前：落到唯一剩下的一首
  assert.deepEqual(removeIndexTransition({ index: 0, queueIdx: 0, length: 2 }), { queueIdx: 0, removedCurrent: true });
  assert.deepEqual(removeIndexTransition({ index: 1, queueIdx: 1, length: 2 }), { queueIdx: 0, removedCurrent: true });
});

test('shiftQueueIndex：拖拽换序的下标迁移（含 -1 与未受影响）', () => {
  assert.equal(shiftQueueIndex(-1, 0, 2), -1, '无当前项保持 -1');
  assert.equal(shiftQueueIndex(0, 0, 3), 3, '索引恰在被拖项上 → 跟随到目标位');
  // 把 0 拖到 3：原 idx=1 → 0；idx=2 → 1；idx=3 → 2
  assert.equal(shiftQueueIndex(1, 0, 3), 0);
  assert.equal(shiftQueueIndex(2, 0, 3), 1);
  assert.equal(shiftQueueIndex(3, 0, 3), 2);
  // 把 3 拖到 0：原 idx=0/1/2 都后移一位；idx=3 跟随到 0
  assert.equal(shiftQueueIndex(0, 3, 0), 1);
  assert.equal(shiftQueueIndex(2, 3, 0), 3);
  assert.equal(shiftQueueIndex(3, 3, 0), 0);
  // 不在区间内保持不变
  assert.equal(shiftQueueIndex(4, 0, 2), 4);
  assert.equal(shiftQueueIndex(0, 2, 3), 0);
});
