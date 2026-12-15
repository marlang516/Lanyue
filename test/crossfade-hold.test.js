/**
 * core/crossfadeHold 单测：一次交叉会话的开始、中点换歌与取走。
 *
 * 元素和曲目用普通对象占位，不需要 DOM，也不推进淡入淡出时钟。
 */
import test from 'node:test';
import assert from 'node:assert/strict';

const { createCrossfadeHold } = await import('../src/renderer/app/core/crossfadeHold.ts');

function startPair(hold) {
  hold.start({
    fromEl: 'from',
    toEl: 'to',
    toSong: { title: 'B' },
    toIndex: 2,
    fromSong: { title: 'A' },
    fromIndex: 1,
  });
}

test('默认没有会话', () => {
  const hold = createCrossfadeHold();
  assert.equal(hold.active, false);
  assert.equal(hold.current, null);
  assert.equal(hold.keepSide(), null);
  assert.equal(hold.markMetaSwapped(), false);
  assert.equal(hold.take(), null);
});

test('start：记两路元素与目标曲，中点尚未换歌', () => {
  const hold = createCrossfadeHold();
  startPair(hold);
  assert.equal(hold.active, true);
  assert.equal(hold.current.fromEl, 'from');
  assert.equal(hold.current.toEl, 'to');
  assert.equal(hold.current.toIndex, 2);
  assert.equal(hold.current.fromIndex, 1);
  assert.equal(hold.current.metaSwapped, false);
  assert.equal(hold.keepSide(), 'from', '中点前留下出去的那路');
});

test('start：已有会话时换成新的一次，旧的中点标记不残留', () => {
  const hold = createCrossfadeHold();
  startPair(hold);
  hold.markMetaSwapped();
  hold.start({
    fromEl: 'from2',
    toEl: 'to2',
    toSong: { title: 'C' },
    toIndex: 4,
    fromSong: null,
    fromIndex: -1,
  });
  assert.equal(hold.current.fromEl, 'from2');
  assert.equal(hold.current.metaSwapped, false);
  assert.equal(hold.keepSide(), 'from');
});

test('markMetaSwapped：只在第一次返回 true，之后留下进来的那路', () => {
  const hold = createCrossfadeHold();
  startPair(hold);
  assert.equal(hold.markMetaSwapped(), true);
  assert.equal(hold.current.metaSwapped, true);
  assert.equal(hold.keepSide(), 'to');
  assert.equal(hold.markMetaSwapped(), false, '中点换歌不能记第二次');
  assert.equal(hold.current.metaSwapped, true);
});

test('take：取走后会话清空，取到的是中点已换过的那份', () => {
  const hold = createCrossfadeHold();
  startPair(hold);
  hold.markMetaSwapped();
  const taken = hold.take();
  assert.equal(taken.toEl, 'to');
  assert.equal(taken.metaSwapped, true);
  assert.equal(hold.active, false);
  assert.equal(hold.current, null);
  assert.equal(hold.take(), null);
});
