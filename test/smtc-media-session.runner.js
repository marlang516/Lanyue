/**
 * 系统媒体控制（SMTC）纯判据的行为断言。
 * 由 test/smtc-media-session.test.js 以 --experimental-strip-types 拉起。
 */
import assert from 'node:assert/strict';
import {
  SEEK_STEP_SECONDS,
  buildPositionState,
  resolveMediaAction,
  clampSeekTarget,
  shouldPushPosition,
} from '../src/renderer/app/core/smtc.ts';

assert.equal(SEEK_STEP_SECONDS, 10);

// buildPositionState：三条硬约束（否则 Chromium 抛 TypeError 拒收整份进度）
assert.equal(buildPositionState({ duration: 0, position: 5 }), null, '未知时长不推进度');
assert.equal(buildPositionState({ duration: NaN, position: 5 }), null);
assert.equal(buildPositionState({ duration: -3, position: 5 }), null);
assert.deepEqual(buildPositionState({ duration: 200, position: 30, rate: 1.25 }), {
  duration: 200, position: 30, playbackRate: 1.25,
});
assert.deepEqual(buildPositionState({ duration: 200, position: 999 }), {
  duration: 200, position: 200, playbackRate: 1,
}, 'position 必须夹在时长内');
assert.deepEqual(buildPositionState({ duration: 200, position: -4 }), {
  duration: 200, position: 0, playbackRate: 1,
});
assert.deepEqual(buildPositionState({ duration: 200, position: 5, rate: 0 }), {
  duration: 200, position: 5, playbackRate: 1,
}, 'rate<=0 非法，回落 1');
assert.deepEqual(buildPositionState({ duration: 200, position: NaN }), {
  duration: 200, position: 0, playbackRate: 1,
});

// resolveMediaAction：幂等意图，不能盲 toggle
assert.equal(resolveMediaAction('play', false), 'toggle');
assert.equal(resolveMediaAction('play', true), 'none');
assert.equal(resolveMediaAction('pause', true), 'toggle');
assert.equal(resolveMediaAction('pause', false), 'none');
assert.equal(resolveMediaAction('stop', true), 'toggle');
assert.equal(resolveMediaAction('stop', false), 'none');
assert.equal(resolveMediaAction('unknown', true), 'none');

// clampSeekTarget
assert.equal(clampSeekTarget(-5, 100), 0);
assert.equal(clampSeekTarget(150, 100), 100);
assert.equal(clampSeekTarget(42, 100), 42);
assert.equal(clampSeekTarget(42, 0), 42, '时长未知时只保证非负');
assert.equal(clampSeekTarget(-1, NaN), 0);

// shouldPushPosition：首次 / 换曲 / 倍速 / seek / 10s 纠偏 才推
const base = { duration: 200, position: 30, playbackRate: 1 };
assert.equal(shouldPushPosition(null, base, 1000), true, '首次必推');
const prev = { ...base, at: 1000 };
assert.equal(shouldPushPosition(prev, { ...base, position: 31 }, 2000), false, '1s 正常外推不必重复推');
assert.equal(shouldPushPosition(prev, { ...base, position: 90 }, 2000), true, 'seek 导致位置跳变要推');
assert.equal(shouldPushPosition(prev, { duration: 180, position: 30, playbackRate: 1 }, 2000), true, '换曲时长变化要推');
assert.equal(shouldPushPosition(prev, { ...base, playbackRate: 1.5 }, 2000), true, '倍速变化要推');
assert.equal(shouldPushPosition(prev, { ...base, position: 40 }, 12000), true, '超过 10s 推一次纠偏');
assert.equal(shouldPushPosition(prev, { ...base, position: 31 }, 2000), false);


console.log('smtc media session runner ok');

// 无封面占位
const { PLACEHOLDER_ARTWORK, artworkFor } = await import('../src/renderer/app/core/smtc.ts');
assert.ok(PLACEHOLDER_ARTWORK.startsWith('data:image/svg+xml,'), '占位封面应是内联 SVG');
assert.equal(artworkFor(''), PLACEHOLDER_ARTWORK);
assert.equal(artworkFor(null), PLACEHOLDER_ARTWORK);
assert.equal(artworkFor('   '), PLACEHOLDER_ARTWORK);
assert.equal(artworkFor('https://img.example/a.jpg'), 'https://img.example/a.jpg');

console.log('smtc artwork runner ok');
