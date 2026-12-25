/**
 * core/elementOwnership 单测：音频元素的归属、备用池与回收。
 *
 * 纯逻辑：元素用普通对象占位（只需 src / removeAttribute / load / pause），
 * createElement / isPinned / park 由测试注入，不需要 DOM。
 */
import test from 'node:test';
import assert from 'node:assert/strict';

const { createElementOwnership } = await import('../src/renderer/app/core/elementOwnership.ts');

function makeEl(name) {
  return {
    name,
    src: '',
    loads: 0,
    paused: false,
    removeAttribute(attr) { if (attr === 'src') this.src = ''; },
    load() { this.loads += 1; },
    pause() { this.paused = true; },
  };
}

function setup(poolSize = 3) {
  const created = [];
  const pinned = new Set();
  const parked = [];
  const own = createElementOwnership({
    createElement: () => {
      const el = makeEl('e' + created.length);
      created.push(el);
      return el;
    },
    isPinned: (el) => pinned.has(el),
    park: (el) => { parked.push(el); },
    poolSize,
  });
  return { own, created, pinned, parked };
}

test('bindOwner / keyOf / ownerOf：同一元素只归属一个键，改绑清掉旧键', () => {
  const { own } = setup();
  const el = own.takeSpare();
  own.bindOwner(el, 'k:a');
  assert.equal(own.keyOf(el), 'k:a');
  assert.equal(own.ownerOf('k:a'), el);

  own.bindOwner(el, 'k:b');
  assert.equal(own.keyOf(el), 'k:b');
  assert.equal(own.ownerOf('k:b'), el);
  assert.equal(own.ownerOf('k:a'), undefined, '改绑后旧键不能还指向该元素');
});

test('bindOwner 幂等：同键重复绑定不产生第二份归属', () => {
  const { own } = setup();
  const el = own.takeSpare();
  own.bindOwner(el, 'k');
  own.bindOwner(el, 'k');
  assert.equal(own.keyOf(el), 'k');
  assert.equal(own.ownerOf('k'), el);
});

test('unbindOwner：只摘自己的键，别的元素归属不受影响', () => {
  const { own } = setup();
  const a = own.elementFor('a');
  const b = own.elementFor('b');
  own.unbindOwner(a);
  assert.equal(own.keyOf(a), null);
  assert.equal(own.ownerOf('a'), undefined);
  assert.equal(own.ownerOf('b'), b, '解绑 a 不能动到 b');
});

test('elementFor：同键复用同一元素，新键另取一个', () => {
  const { own } = setup();
  const a1 = own.elementFor('a');
  const a2 = own.elementFor('a');
  assert.equal(a1, a2);
  const b = own.elementFor('b');
  assert.notEqual(b, a1);
  assert.equal(own.keyOf(a1), 'a');
  assert.equal(own.keyOf(b), 'b');
});

test('takeSpare：优先复用备用池，不再新建', () => {
  const { own, created } = setup();
  const a = own.elementFor('a');
  own.recycleElement(a);
  assert.equal(created.length, 1);

  const taken = own.takeSpare();
  assert.equal(taken, a, '备用池里的元素应被优先复用');
  assert.equal(created.length, 1, '复用备用元素不应新建');
});

test('池满时回收未 pin 的归属元素，而不是无限新建', () => {
  const { own, created } = setup(2);
  const a = own.elementFor('a');
  const b = own.elementFor('b');
  assert.equal(created.length, 2);

  const c = own.elementFor('c');
  assert.equal(created.length, 2, '池满后不得再新建元素');
  assert.ok(c === a || c === b, '应复用已有元素');
  assert.equal(own.ownerOf('c'), c);
  assert.ok(own.ownerOf('a') === undefined || own.ownerOf('b') === undefined,
    '被回收的那个键应不再归属任何元素');
});

test('被 pin 住的元素绝不回收：宁可超池也不打断挂起的 play()', () => {
  const { own, created, pinned } = setup(1);
  const a = own.elementFor('a');
  pinned.add(a);

  const b = own.elementFor('b');
  assert.notEqual(b, a, '被 pin 的元素不能被拿去装别的歌');
  assert.equal(created.length, 2, '为遵守 pin 只能新建（允许临时超池）');
  assert.equal(own.ownerOf('a'), a, 'a 的归属保持不变');
});

test('releaseElement：未 pin 的元素回收并回池；被 pin 的只跳过', () => {
  const { own, created, pinned, parked } = setup();
  const a = own.elementFor('a');
  own.setUrl(a, 'file:///a.mp3');

  own.releaseElement('a');
  assert.equal(own.ownerOf('a'), undefined);
  assert.equal(own.urlOf(a), null);
  assert.ok(parked.includes(a), '回收必须经过 park（音量写点在播放器）');
  assert.equal(a.src, '');
  assert.ok(a.loads >= 1, '回收要 load() 释放旧字节');

  assert.equal(own.takeSpare(), a);
  assert.equal(created.length, 1);

  const c = own.elementFor('c');
  pinned.add(c);
  const parkedBefore = parked.length;
  own.releaseElement('c');
  assert.equal(own.ownerOf('c'), c, '被 pin 的元素不能从归属表摘掉');
  assert.equal(parked.length, parkedBefore, '被 pin 的元素不能被 park');
});

test('recycleElement：清键清地址、park、清 src、回池，且不重复入池', () => {
  const { own, parked } = setup();
  const a = own.elementFor('a');
  own.setUrl(a, 'file:///a.mp3');
  own.recycleElement(a);

  assert.equal(own.keyOf(a), null);
  assert.equal(own.urlOf(a), null);
  assert.ok(parked.includes(a));
  assert.equal(a.src, '');

  own.recycleElement(a);
  assert.equal(own.takeSpare(), a);
  assert.notEqual(own.takeSpare(), a, '池里只应有一只 a，第二次取不应再拿到它');
});

test('setUrl：写入 / 清除地址（null 视为清除）', () => {
  const { own } = setup();
  const a = own.elementFor('a');
  own.setUrl(a, 'https://x/a.mp3');
  assert.equal(own.urlOf(a), 'https://x/a.mp3');
  own.setUrl(a, null);
  assert.equal(own.urlOf(a), null);
});

test('防泄漏：备用池中被 pin 的元素不被丢弃，反复取用不会无限新建 <audio>', () => {
  const { own, created, pinned } = setup(2);
  const active = own.takeSpare();
  pinned.add(active);

  let prevPinned = null;
  for (let i = 0; i < 10; i++) {
    const el = own.takeSpare();
    // 取用之后才解除上一轮的 pin：让「归还备用池时仍被 pin」成为常态
    if (prevPinned) pinned.delete(prevPinned);
    pinned.add(el);
    own.recycleElement(el);
    prevPinned = el;
  }
  assert.ok(created.length <= 3, `10 轮复用最多临时新建 3 只元素，实际新建 ${created.length} 只`);
});

test('created：只统计真正新建的元素，复用不计', () => {
  const { own } = setup();
  assert.equal(own.created, 0);
  const a = own.elementFor('a');
  assert.equal(own.created, 1);

  own.elementFor('a');
  assert.equal(own.created, 1, '同键复用不计入新建');

  own.recycleElement(a);
  own.takeSpare();
  assert.equal(own.created, 1, '复用备用池不计入新建');
});
