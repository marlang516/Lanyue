/**
 * 起播 / 换源纯决策单测：planPlaySong / planPlayMiss / planPlayThrow / planSourceSwitch。
 *
 * 这些真值表直接决定 playSong 走哪条阶段（立刻换标题、冷切保原声、换源封 ended、
 * 失败回落），把分支从 store 里抽出来后在这里逐条钉住。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { register } from 'node:module';

register(new URL('./esm-ts-resolve.mjs', import.meta.url).href, {
  parentURL: import.meta.url,
});

const {
  locateSongInQueue,
  planPlayMiss,
  planPlaySong,
  planPlayedSuccess,
  planPlayThrow,
  planSourceSwitch,
} = await import('../src/renderer/app/stores/player/playPlan.ts');

const song = (id, source = 'netease') => ({ id, source, title: '歌' + id, duration: 180000 });

function base(over = {}) {
  return {
    request: {},
    song: song('a'),
    current: null,
    queue: [],
    queueIdx: -1,
    activeHasAudio: false,
    activeHasSrc: false,
    targetBuffered: false,
    ...over,
  };
}

test('planPlaySong：无在播音时立刻换当前曲并重置冷切', () => {
  const queue = [song('a'), song('b')];
  const plan = planPlaySong(base({ queue, queueIdx: 0 }));
  assert.equal(plan.switching, false);
  assert.equal(plan.sameSong, false);
  assert.equal(plan.index, 0);
  assert.equal(plan.holdCurrent, false);
  assert.equal(plan.coldMode, 'reset');
  assert.equal(plan.shouldTryCrossfade, true);
  assert.equal(plan.applyImmediately, true);
  assert.equal(plan.seedQueueImmediately, false);
  assert.equal(plan.seedProgressImmediately, true);
  assert.equal(plan.loadLyricsImmediately, true);
  assert.equal(plan.armNeighborsEarly, true);
});

test('planPlaySong：request.index 优先，缺省回落 queueIdx', () => {
  assert.equal(planPlaySong(base({ queueIdx: 3, request: { index: 7 } })).index, 7);
  assert.equal(planPlaySong(base({ queueIdx: 3 })).index, 3);
  assert.equal(planPlaySong(base({ queueIdx: 3, request: { index: 1.5 } })).index, 3);
});

test('planPlaySong：当前曲还在出声且目标未预热 → 冷切按住当前曲', () => {
  const queue = [song('old'), song('new')];
  const plan = planPlaySong(base({
    song: song('new'),
    current: song('old'),
    queue,
    queueIdx: 0,
    request: { index: 1 },
    activeHasAudio: true,
    activeHasSrc: true,
  }));
  assert.equal(plan.holdCurrent, true);
  assert.equal(plan.targetInQueue, true);
  assert.equal(plan.coldMode, 'hold-target');
  assert.equal(plan.applyImmediately, false);
  assert.equal(plan.seedProgressImmediately, false);
  assert.equal(plan.loadLyricsImmediately, false);
  assert.equal(plan.armNeighborsEarly, false);
});

test('planPlaySong：冷切目标不在队列里 → hold 不带待定下标', () => {
  const plan = planPlaySong(base({
    song: song('outside'),
    current: song('old'),
    queue: [song('old')],
    queueIdx: 0,
    request: { index: 5 },
    activeHasAudio: true,
    activeHasSrc: true,
  }));
  assert.equal(plan.holdCurrent, true);
  assert.equal(plan.targetInQueue, false);
  assert.equal(plan.coldMode, 'hold');
});

test('planPlaySong：目标已预热则硬切，不按住当前曲', () => {
  const plan = planPlaySong(base({
    song: song('new'),
    current: song('old'),
    queue: [song('old'), song('new')],
    queueIdx: 0,
    request: { index: 1 },
    activeHasAudio: true,
    activeHasSrc: true,
    targetBuffered: true,
  }));
  assert.equal(plan.holdCurrent, false);
  assert.equal(plan.coldMode, 'reset');
});

test('planPlaySong：换源不等同新起播，封住当前元素的 ended', () => {
  const plan = planPlaySong(base({
    song: song('a'),
    current: song('a'),
    queue: [song('a')],
    queueIdx: 0,
    request: { avoidSource: 'netease' },
    activeHasAudio: true,
    activeHasSrc: true,
  }));
  assert.equal(plan.switching, true);
  assert.equal(plan.sameSong, true);
  assert.equal(plan.holdCurrent, false);
  assert.equal(plan.coldMode, 'seal-switch');
  assert.equal(plan.seedProgressImmediately, false);
  assert.equal(plan.loadLyricsImmediately, false);
  assert.equal(plan.armNeighborsEarly, false);
  assert.equal(plan.shouldTryCrossfade, false);
});

test('planPlaySong：换源但没有在播元素时不封 ended', () => {
  const plan = planPlaySong(base({
    song: song('a'),
    current: song('a'),
    queue: [song('a')],
    queueIdx: 0,
    request: { avoidSource: 'netease' },
  }));
  assert.equal(plan.coldMode, 'reset');
  assert.equal(plan.loadLyricsImmediately, false);
});

test('planPlaySong：forceHard 跳过交叉尝试；换整列只在立刻生效时写队列', () => {
  const hard = planPlaySong(base({ request: { forceHard: true } }));
  assert.equal(hard.shouldTryCrossfade, false);
  const immediate = planPlaySong(base({ request: { queueOnSuccess: [song('a')] } }));
  assert.equal(immediate.queued, true);
  assert.equal(immediate.seedQueueImmediately, true);
  const held = planPlaySong(base({
    request: { queueOnSuccess: [song('a')] },
    current: song('old'),
    activeHasAudio: true,
    activeHasSrc: true,
  }));
  assert.equal(held.holdCurrent, true);
  assert.equal(held.seedQueueImmediately, false, '冷切时改队列要等成功以后');
});

test('planPlayedSuccess：按住当前曲时区分队列内定位与队列外点播', () => {
  assert.equal(planPlayedSuccess({ holdCurrent: false, queued: false, targetInQueue: false }), 'none');
  assert.equal(planPlayedSuccess({ holdCurrent: true, queued: false, targetInQueue: false }), 'hold-outside');
  assert.equal(planPlayedSuccess({ holdCurrent: true, queued: false, targetInQueue: true }), 'hold-queue');
  assert.equal(planPlayedSuccess({ holdCurrent: true, queued: true, targetInQueue: false }), 'hold-queue');
});

test('planPlayMiss：取流失败按场景保留原声或回落', () => {
  const switchingKeep = planPlayMiss({
    switching: true, holdCurrent: false, hasActiveSrc: true, coldEnded: false, activePaused: false,
  });
  assert.deepEqual(switchingKeep, { markStopped: false, playing: true, pauseActive: false, resetProgress: false });

  const switchingEnded = planPlayMiss({
    switching: true, holdCurrent: false, hasActiveSrc: true, coldEnded: true, activePaused: true,
  });
  assert.deepEqual(switchingEnded, { markStopped: true, playing: null, pauseActive: false, resetProgress: false });

  const hold = planPlayMiss({
    switching: false, holdCurrent: true, hasActiveSrc: true, coldEnded: false, activePaused: true,
  });
  assert.deepEqual(hold, { markStopped: false, playing: false, pauseActive: false, resetProgress: false });

  const cold = planPlayMiss({
    switching: false, holdCurrent: false, hasActiveSrc: false, coldEnded: false, activePaused: true,
  });
  assert.deepEqual(cold, { markStopped: false, playing: false, pauseActive: true, resetProgress: true });
});

test('planPlayThrow：换源且原声还在时不动播放态', () => {
  assert.deepEqual(
    planPlayThrow({ switching: true, holdCurrent: false, hasActiveSrc: true, activePaused: false }),
    { playing: null },
  );
  assert.deepEqual(
    planPlayThrow({ switching: true, holdCurrent: false, hasActiveSrc: true, activePaused: true }),
    { playing: null },
  );
  assert.deepEqual(
    planPlayThrow({ switching: false, holdCurrent: true, hasActiveSrc: true, activePaused: false }),
    { playing: true },
  );
  assert.deepEqual(
    planPlayThrow({ switching: false, holdCurrent: true, hasActiveSrc: false, activePaused: true }),
    { playing: false },
  );
  assert.deepEqual(
    planPlayThrow({ switching: false, holdCurrent: false, hasActiveSrc: false, activePaused: true }),
    { playing: false },
  );
});

test('locateSongInQueue：提示位对上就用，否则按 key 找', () => {
  const queue = [song('x'), song('a'), song('b')];
  assert.equal(locateSongInQueue(queue, song('b'), 2), 2);
  assert.equal(locateSongInQueue(queue, song('b'), 0), 2);
  assert.equal(locateSongInQueue(queue, song('missing'), 1), -1);
  assert.equal(locateSongInQueue([], song('a'), 0), -1);
});

test('planSourceSwitch：没歌 / 电台 / 加载中 / 无合法源名都拒绝', () => {
  assert.equal(planSourceSwitch({ current: null, loading: false, playSource: '', queueIdx: 0 }), null);
  assert.equal(planSourceSwitch({
    current: song('1', 'drop'), loading: false, playSource: '', queueIdx: 0,
  }), null);
  assert.equal(planSourceSwitch({
    current: song('1'), loading: true, playSource: '', queueIdx: 0,
  }), null);
  assert.equal(planSourceSwitch({
    current: song('1'), loading: false, playSource: 'bad source!', queueIdx: 0,
  }), null);
  const plan = planSourceSwitch({
    current: song('1'), loading: false, playSource: 'migu', queueIdx: 4,
  });
  assert.equal(plan.song.id, '1');
  assert.equal(plan.index, 4);
  assert.equal(plan.avoidSource, 'migu');
});

test('planSourceSwitch：没写 playSource 时退回曲目源或本地源', () => {
  const fromSource = planSourceSwitch({
    current: song('1', 'netease'), loading: false, playSource: '', queueIdx: 0,
  });
  assert.equal(fromSource.avoidSource, 'netease');
  const local = planSourceSwitch({
    current: { ...song('1', 'netease'), filePath: 'D:/a.mp3' },
    loading: false,
    playSource: '',
    queueIdx: 0,
  });
  assert.equal(local.avoidSource, 'local');
});
