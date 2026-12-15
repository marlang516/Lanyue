/**
 * 续播秒数只用一次；没有榜的平台不和有榜的混在一起。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { clampProgressSec, createResumePoint } from '../src/renderer/app/core/resumePoint.ts';
import { chartlessPlatformIds } from '../src/renderer/app/core/chartlessPlatforms.ts';

test('进度秒数：非法和 0 记成 0，正数原样留下', () => {
  assert.equal(clampProgressSec(undefined), 0);
  assert.equal(clampProgressSec(-3), 0);
  assert.equal(clampProgressSec(12.5), 12.5);
});

test('续播点只对同一首歌生效一次，换歌就丢掉', () => {
  const point = createResumePoint();
  point.arm('netease:1', 40);
  assert.equal(point.take('qq:2'), 0);
  point.arm('netease:1', 40);
  assert.equal(point.take('netease:1'), 40);
  assert.equal(point.take('netease:1'), 0);
});

test('没有榜的平台单独列出来', () => {
  const ids = chartlessPlatformIds(
    ['netease', 'qq', 'kuwo', 'migu', ''],
    ['netease', 'qq', 'bilibili', 'kugou'],
  );
  assert.deepEqual(ids, ['kuwo', 'migu']);
});

test('clampProgressSec：字符串数字可接受，非有限值 / 空值一律 0', () => {
  assert.equal(clampProgressSec('12.5'), 12.5);
  assert.equal(clampProgressSec('abc'), 0);
  assert.equal(clampProgressSec(null), 0);
  assert.equal(clampProgressSec(NaN), 0);
  assert.equal(clampProgressSec(Infinity), 0);
  assert.equal(clampProgressSec(0), 0);
});

test('peek：只看不用，重复读不消耗续播点', () => {
  const point = createResumePoint();
  point.arm('netease:1', 30);
  assert.equal(point.peek('netease:1'), 30);
  assert.equal(point.peek('netease:1'), 30, 'peek 不应消耗');
  assert.equal(point.take('netease:1'), 30, 'peek 之后 take 仍能拿到');
  assert.equal(point.peek('netease:1'), 0, 'take 之后就没有了');
});

test('peek：key 不匹配返回 0，且不会误清已存的续播点', () => {
  const point = createResumePoint();
  point.arm('netease:1', 30);
  assert.equal(point.peek('qq:2'), 0);
  assert.equal(point.take('netease:1'), 30, 'peek 错 key 不能把记录清掉');
});

test('take：用错 key 视为换歌，丢弃已存的续播点', () => {
  const point = createResumePoint();
  point.arm('netease:1', 30);
  assert.equal(point.take('qq:2'), 0);
  assert.equal(point.peek('netease:1'), 0, '换歌后旧续播点应已丢弃');
  assert.equal(point.take('netease:1'), 0);
});

test('arm：非法秒数记 0、不残留旧正数；空 key 直接清空', () => {
  const point = createResumePoint();
  point.arm('netease:1', 40);
  point.arm('netease:1', -5);
  assert.equal(point.peek('netease:1'), 0);
  assert.equal(point.take('netease:1'), 0);

  point.arm('netease:1', 30);
  point.arm('', 30);
  assert.equal(point.peek('netease:1'), 0);
  assert.equal(point.take('netease:1'), 0);
});

test('arm：同一首再次 arm 覆盖为最新秒数', () => {
  const point = createResumePoint();
  point.arm('netease:1', 10);
  point.arm('netease:1', 25);
  assert.equal(point.take('netease:1'), 25);
});
