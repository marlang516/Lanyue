/**
 * 睡眠定时的纯状态机（core/sleepTimer.ts）。
 *
 * 判据只有一份实现：倒计时到点 → 2 秒线性淡出 → 停；
 * 「播完当前曲」消费一次 ended，不让调用方继续切下一首；
 * 到点时已经暂停就安静收尾，不淡出也不回调。
 */
import test from 'node:test';
import assert from 'node:assert/strict';

import {
  SLEEP_END,
  SLEEP_FADE_MS,
  SLEEP_MAX_MINUTES,
  SLEEP_OFF,
  createSleepTimer,
  formatSleepRemaining,
  normalizeSleepPrefValue,
  sleepFadeGain,
} from '../src/renderer/app/core/sleepTimer.ts';

test('偏好档位规整：0 关、-1 播完当前曲、1..720 分钟，其余回 0', () => {
  assert.equal(normalizeSleepPrefValue(0), SLEEP_OFF);
  assert.equal(normalizeSleepPrefValue(-1), SLEEP_END);
  assert.equal(normalizeSleepPrefValue(15), 15);
  assert.equal(normalizeSleepPrefValue('30'), 30);
  assert.equal(normalizeSleepPrefValue(SLEEP_MAX_MINUTES), SLEEP_MAX_MINUTES);
  assert.equal(normalizeSleepPrefValue(SLEEP_MAX_MINUTES + 50), SLEEP_MAX_MINUTES);
  assert.equal(normalizeSleepPrefValue(5.9), 5);
  assert.equal(normalizeSleepPrefValue(-5), SLEEP_OFF);
  assert.equal(normalizeSleepPrefValue('abc'), SLEEP_OFF);
  assert.equal(normalizeSleepPrefValue(null), SLEEP_OFF);
  assert.equal(normalizeSleepPrefValue(undefined), SLEEP_OFF);
  assert.equal(normalizeSleepPrefValue(Infinity), SLEEP_OFF);
});

test('淡出增益：0 → 1，中段 0.5，到点归零且不回弹', () => {
  assert.equal(sleepFadeGain(0), 1);
  assert.equal(sleepFadeGain(SLEEP_FADE_MS / 2), 0.5);
  assert.equal(sleepFadeGain(SLEEP_FADE_MS), 0);
  assert.equal(sleepFadeGain(SLEEP_FADE_MS + 500), 0);
  assert.equal(sleepFadeGain(-100), 1, '负时间按起点处理');
  assert.equal(sleepFadeGain(250, 500), 0.5, '淡出时长可注入');
  assert.equal(sleepFadeGain(1000, 0), 0.5, '非法淡出时长回落到默认 2 秒');
  let prev = 1;
  for (let ms = 0; ms <= SLEEP_FADE_MS; ms += 100) {
    const g = sleepFadeGain(ms);
    assert.ok(g <= prev, `单调不升 @${ms}ms`);
    prev = g;
  }
});

test('剩余时间文案：m:ss，满一小时用 h:mm:ss，负数收成 0:00', () => {
  assert.equal(formatSleepRemaining(0), '0:00');
  assert.equal(formatSleepRemaining(-5000), '0:00');
  assert.equal(formatSleepRemaining(59000), '0:59');
  assert.equal(formatSleepRemaining(60000), '1:00');
  assert.equal(formatSleepRemaining(15 * 60_000), '15:00');
  assert.equal(formatSleepRemaining(120 * 60_000), '2:00:00');
  assert.equal(formatSleepRemaining(3661000), '1:01:01');
});

test('倒计时到点后淡出 2 秒再停；到点前不动音量', () => {
  const state = { playing: true, gained: [], stops: 0 };
  let now = 1000;
  const clockCtl = createSleepTimer({
    now: () => now,
    isPlaying: () => state.playing,
    setFade: (g) => { state.gained.push(g); },
    onStop: () => { state.stops += 1; },
  });
  assert.equal(clockCtl.phase(), 'off');
  assert.equal(clockCtl.remainingMs(), 0);

  assert.equal(clockCtl.armMinutes(15), 15);
  assert.equal(clockCtl.phase(), 'counting');
  assert.equal(clockCtl.remainingMs(), 15 * 60_000);

  clockCtl.tick(now + 15 * 60_000 - 1);
  assert.equal(clockCtl.phase(), 'counting');
  assert.equal(clockCtl.gain(), 1);
  assert.equal(state.stops, 0);

  now += 15 * 60_000;
  clockCtl.tick(now);
  assert.equal(clockCtl.phase(), 'fading');
  assert.equal(clockCtl.gain(), 1, '淡出起点仍是满音量');
  assert.equal(clockCtl.remainingMs(), 0);

  now += 1000;
  clockCtl.tick(now);
  assert.equal(clockCtl.gain(), 0.5);
  assert.equal(state.stops, 0, '淡出途中还没停');

  now += 1000;
  clockCtl.tick(now);
  assert.equal(clockCtl.phase(), 'off', '淡出归零即收尾');
  assert.equal(clockCtl.gain(), 1, '停后增益归位，下次播放不被压着');
  assert.equal(state.stops, 1);
});

test('tick 晚到不会拖长淡出：从应到点那一刻起算', () => {
  const state = { playing: true, gained: [], stops: 0 };
  const now = 0;
  const ctl = createSleepTimer({
    now: () => now,
    isPlaying: () => state.playing,
    setFade: (g) => { state.gained.push(g); },
    onStop: () => { state.stops += 1; },
  });
  ctl.armMinutes(1);
  ctl.tick(60_000 + 1500);
  assert.equal(ctl.phase(), 'fading');
  assert.equal(ctl.gain(), 0.25);
  ctl.tick(60_000 + 2000);
  assert.equal(ctl.phase(), 'off');
  assert.equal(state.stops, 1);
});

test('到点时已经手动暂停：安静收尾，不淡出不回调', () => {
  const state = { playing: true, gained: [], stops: 0 };
  const now = 0;
  const ctl = createSleepTimer({
    now: () => now,
    isPlaying: () => state.playing,
    setFade: (g) => { state.gained.push(g); },
    onStop: () => { state.stops += 1; },
  });
  ctl.armMinutes(1);
  state.playing = false;
  ctl.tick(120_000);
  assert.equal(ctl.phase(), 'off');
  assert.equal(ctl.gain(), 1);
  assert.deepEqual(state.gained, [], '没有动过音量');
  assert.equal(state.stops, 0, '暂停中到点不重复停');
});

test('「播完当前曲」只消费一次 ended，不淡出', () => {
  const state = { playing: true, gained: [], stops: 0 };
  const now = 0;
  const ctl = createSleepTimer({
    now: () => now,
    isPlaying: () => state.playing,
    setFade: (g) => { state.gained.push(g); },
    onStop: () => { state.stops += 1; },
  });
  ctl.armEnd();
  assert.equal(ctl.phase(), 'ending');
  ctl.tick(now + 10 * 60_000);
  assert.equal(ctl.phase(), 'ending', '倒计时不会把 ending 提前结束');
  assert.equal(ctl.onTrackEnded(), true);
  assert.equal(ctl.phase(), 'off');
  assert.equal(state.stops, 1);
  assert.deepEqual(state.gained, [], '曲末直接停，不淡出');
  assert.equal(ctl.onTrackEnded(), false, '定时已经消费掉，下一首恢复自动续播');

  // 没设定时的时候 ended 一律不管
  assert.equal(ctl.onTrackEnded(), false);
});

test('取消与非法档位：清干净且不回调 onStop', () => {
  const state = { playing: true, gained: [], stops: 0 };
  const now = 0;
  const ctl = createSleepTimer({
    now: () => now,
    isPlaying: () => state.playing,
    setFade: (g) => { state.gained.push(g); },
    onStop: () => { state.stops += 1; },
  });
  ctl.armMinutes(60);
  ctl.cancel();
  assert.equal(ctl.phase(), 'off');
  assert.equal(ctl.remainingMs(), 0);
  assert.equal(state.stops, 0);
  ctl.tick(now + 3600_000);
  assert.equal(state.stops, 0);

  ctl.armEnd();
  ctl.cancel();
  assert.equal(ctl.phase(), 'off');

  assert.equal(ctl.armMinutes(0), 0, '0 分钟等于取消');
  assert.equal(ctl.phase(), 'off');
  assert.equal(ctl.armMinutes(-1), 0, '-1 不是分钟档位');
  assert.equal(ctl.phase(), 'off');
  assert.equal(ctl.armMinutes(9999), SLEEP_MAX_MINUTES, '超过上限收成 12 小时');
  assert.equal(ctl.phase(), 'counting');
});

test('倒计时中途暂停不清定时：恢复播放后仍按原定时刻停', () => {
  const state = { playing: true, gained: [], stops: 0 };
  const now = 0;
  const ctl = createSleepTimer({
    now: () => now,
    isPlaying: () => state.playing,
    setFade: (g) => { state.gained.push(g); },
    onStop: () => { state.stops += 1; },
  });
  ctl.armMinutes(1);
  state.playing = false;
  ctl.tick(30_000);
  assert.equal(ctl.phase(), 'counting', '中途暂停不能清掉定时');
  state.playing = true;
  ctl.tick(60_000 + 500);
  assert.equal(ctl.phase(), 'fading');
  assert.equal(ctl.gain(), 0.75);
  ctl.tick(60_000 + 2000);
  assert.equal(ctl.phase(), 'off');
  assert.equal(state.stops, 1);
});

test('淡出途中播到曲末：ended 同样按睡眠停止消费，不放下一首', () => {
  const state = { playing: true, gained: [], stops: 0 };
  const now = 0;
  const ctl = createSleepTimer({
    now: () => now,
    isPlaying: () => state.playing,
    setFade: (g) => { state.gained.push(g); },
    onStop: () => { state.stops += 1; },
  });
  ctl.armMinutes(1);
  ctl.tick(60_000 + 500);
  assert.equal(ctl.phase(), 'fading');
  assert.equal(ctl.onTrackEnded(), true);
  assert.equal(ctl.phase(), 'off');
  assert.equal(state.stops, 1);
  assert.equal(ctl.onTrackEnded(), false, '已消费，下一首恢复自动续播');
});
