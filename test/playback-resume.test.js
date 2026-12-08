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
