/**
 * 听歌记录 tracker 行为 runner。
 * 用 --experimental-strip-types 直接跑 src/renderer/app/core/scrobble.ts。
 */
import assert from 'node:assert/strict';
import { createScrobbleTracker, scrobbleThreshold } from '../src/renderer/app/core/scrobble.ts';

// 阈值：<30s 不可记录；否则一半，最多 4 分钟；时长未知按 4 分钟
assert.equal(scrobbleThreshold(10), null);
assert.equal(scrobbleThreshold(29.9), null);
assert.equal(scrobbleThreshold(30), 15);
assert.equal(scrobbleThreshold(100), 50);
assert.equal(scrobbleThreshold(600), 240);
assert.equal(scrobbleThreshold(0), 240);
assert.equal(scrobbleThreshold(-5), 240);

const track = (key, durationSec = 100, extra = {}) => ({
  key, title: `歌-${key}`, artist: '歌手', album: '专辑', durationSec, ...extra,
});

{
  const tr = createScrobbleTracker();
  const t0 = 1_700_000_000_000;
  // 开始播放：一次 playing_now
  let actions = tr.observe({ track: track('a'), playing: true, progress: 0, nowMs: t0 });
  assert.deepEqual(actions.map((a) => a.type), ['playing_now']);
  assert.equal(actions[0].timestamp, undefined);
  assert.equal(actions[0].duration, 100);

  // 进度按 1 秒推进，49 秒不发 scrobble
  for (let p = 1; p < 50; p += 1) {
    actions = tr.observe({ track: track('a'), playing: true, progress: p, nowMs: t0 + p * 1000 });
    assert.equal(actions.length, 0, `第 ${p} 秒不应发 scrobble`);
  }
  actions = tr.observe({ track: track('a'), playing: true, progress: 50, nowMs: t0 + 50_000 });
  assert.deepEqual(actions.map((a) => a.type), ['scrobble']);
  assert.equal(actions[0].timestamp, Math.floor(t0 / 1000));

  // 同一首不会重复 scrobble
  actions = tr.observe({ track: track('a'), playing: true, progress: 70, nowMs: t0 + 70_000 });
  assert.equal(actions.length, 0);
}

{
  // 时长未知（0）按 4 分钟兜底
  const tr = createScrobbleTracker();
  const t0 = 1_700_000_000_000;
  tr.observe({ track: track('u', 0), playing: true, progress: 0, nowMs: t0 });
  let scrobbledAt = -1;
  for (let p = 1; p <= 250; p += 1) {
    const actions = tr.observe({ track: track('u', 0), playing: true, progress: p, nowMs: t0 + p * 1000 });
    if (actions.some((a) => a.type === 'scrobble')) { scrobbledAt = p; break; }
  }
  assert.equal(scrobbledAt, 240);
}

{
  // 换歌前不够阈值 → 不 scrobble；换歌后发新 playing_now
  const tr = createScrobbleTracker();
  const t0 = 1_700_000_000_000;
  tr.observe({ track: track('b'), playing: true, progress: 0, nowMs: t0 });
  for (let p = 1; p <= 10; p += 1) tr.observe({ track: track('b'), playing: true, progress: p, nowMs: t0 + p * 1000 });
  const actions = tr.observe({ track: track('c'), playing: true, progress: 0, nowMs: t0 + 11_000 });
  assert.deepEqual(actions.map((a) => a.type), ['playing_now']);
  assert.equal(actions[0].title, '歌-c');
}

{
  // 拖动（进度大跳）不计入听歌时长
  const tr = createScrobbleTracker();
  const t0 = 1_700_000_000_000;
  tr.observe({ track: track('s'), playing: true, progress: 0, nowMs: t0 });
  const jumped = tr.observe({ track: track('s'), playing: true, progress: 20, nowMs: t0 + 1000 });
  assert.equal(jumped.length, 0, '跳进度不应触发 scrobble');
  // 跳过的 20 秒不算，仍需真实听满阈值的 50 秒（从 20 推到 70）
  let scrobbledAt = -1;
  for (let i = 1; i <= 50; i += 1) {
    const actions = tr.observe({ track: track('s'), playing: true, progress: 20 + i, nowMs: t0 + 1000 + i * 1000 });
    if (actions.some((a) => a.type === 'scrobble')) {
      scrobbledAt = 20 + i;
      break;
    }
  }
  assert.equal(scrobbledAt, 70, '跳过的 20 秒不能算，需真实听满 50 秒');
}

{
  // 暂停期间不累计；恢复后照常
  const tr = createScrobbleTracker();
  const t0 = 1_700_000_000_000;
  tr.observe({ track: track('p'), playing: true, progress: 0, nowMs: t0 });
  for (let p = 1; p <= 10; p += 1) tr.observe({ track: track('p'), playing: true, progress: p, nowMs: t0 + p * 1000 });
  const paused = tr.observe({ track: track('p'), playing: false, progress: 40, nowMs: t0 + 20_000 });
  assert.equal(paused.length, 0);
  assert.equal(tr.observe({ track: track('p'), playing: false, progress: 40, nowMs: t0 + 25_000 }).length, 0);
  let scrobbleAt = -1;
  for (let p = 41; p <= 80; p += 1) {
    const actions = tr.observe({ track: track('p'), playing: true, progress: p, nowMs: t0 + 25_000 + (p - 40) * 1000 });
    if (actions.some((a) => a.type === 'scrobble')) { scrobbleAt = p; break; }
  }
  assert.equal(scrobbleAt, 80, '暂停跳过的 30 秒不算，恢复后需再听 40 秒到 50 阈值');
}

{
  // 单曲循环回卷到开头：算新的一次收听（重新 playing_now + 可再次 scrobble）
  const tr = createScrobbleTracker();
  const t0 = 1_700_000_000_000;
  tr.observe({ track: track('l', 30), playing: true, progress: 0, nowMs: t0 });
  for (let p = 1; p <= 15; p += 1) tr.observe({ track: track('l', 30), playing: true, progress: p, nowMs: t0 + p * 1000 });
  const rolled = tr.observe({ track: track('l', 30), playing: true, progress: 0, nowMs: t0 + 31_000 });
  assert.deepEqual(rolled.map((a) => a.type), ['playing_now']);
  let second = false;
  for (let p = 1; p <= 15; p += 1) {
    const actions = tr.observe({ track: track('l', 30), playing: true, progress: p, nowMs: t0 + 31_000 + p * 1000 });
    if (actions.some((a) => a.type === 'scrobble')) second = true;
  }
  assert.equal(second, true, '第二遍应能再次 scrobble');
}

{
  // 不足 30 秒的歌永不记录
  const tr = createScrobbleTracker();
  const t0 = 1_700_000_000_000;
  tr.observe({ track: track('x', 20), playing: true, progress: 0, nowMs: t0 });
  let any = false;
  for (let p = 1; p <= 20; p += 1) {
    const actions = tr.observe({ track: track('x', 20), playing: true, progress: p, nowMs: t0 + p * 1000 });
    if (actions.some((a) => a.type === 'scrobble')) any = true;
  }
  assert.equal(any, false);
}

{
  // 缺标题/歌手不上报
  const tr = createScrobbleTracker();
  const actions = tr.observe({
    track: { key: 'n', title: ' ', artist: '', durationSec: 100 }, playing: true, progress: 0, nowMs: 0,
  });
  assert.deepEqual(actions, []);
}

console.log('scrobble tracker runner ok');
