/**
 * 出声转移表的特征测试。
 *
 * 冷切、交接、交叉、loading 四种相位上，timeupdate / play / pause / ended / error
 * 该做什么，由 core/playbackPhase 的一张表决定。这里钉住原先监听的判断顺序，
 * 元素用普通对象占位，不需要 DOM。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { register } from 'node:module';

register(new URL('./esm-ts-resolve.mjs', import.meta.url).href, {
  parentURL: import.meta.url,
});

const { createPlaybackPhase } = await import('../src/renderer/app/core/playbackPhase.ts');

const active = { id: 'active' };
const spare = { id: 'spare' };
const from = { id: 'from' };
const to = { id: 'to' };

function ctx(el, extra = {}) {
  return {
    active: Object.prototype.hasOwnProperty.call(extra, 'active') ? extra.active : el,
    ownsClock: extra.ownsClock !== false,
    hasSrc: extra.hasSrc !== false,
  };
}

function route(phase, event, el, extra) {
  return phase.routeAudio(event, el, ctx(el, extra));
}

function pair(phase, fromEl = from, toEl = to) {
  phase.startCrossfade({
    fromEl,
    toEl,
    toSong: { title: 'B' },
    toIndex: 2,
    fromSong: { title: 'A' },
    fromIndex: 1,
  });
}

test('idle：只有当前元素、而且键对得上，才推动界面', () => {
  const phase = createPlaybackPhase();
  assert.equal(phase.kind, 'idle');
  assert.deepEqual(route(phase, 'timeupdate', active), {
    action: 'sync-progress-and-maybe-fade',
    kind: 'idle',
  });
  assert.equal(route(phase, 'timeupdate', active, { ownsClock: false }).action, 'ignore');
  assert.equal(route(phase, 'timeupdate', spare, { active }).action, 'ignore');
  assert.equal(route(phase, 'play', active).action, 'mark-playing');
  assert.equal(route(phase, 'play', spare, { active }).action, 'ignore');
  assert.equal(route(phase, 'pause', active).action, 'mark-paused');
  assert.equal(route(phase, 'pause', spare, { active }).action, 'ignore');
  assert.equal(route(phase, 'ended', active).action, 'advance');
  assert.equal(route(phase, 'ended', spare, { active }).action, 'ignore');
  assert.equal(route(phase, 'error', active).action, 'report-error');
  assert.equal(route(phase, 'error', active, { hasSrc: false }).action, 'ignore');
  assert.equal(route(phase, 'error', spare, { active }).action, 'ignore');
  assert.equal(phase.coldSawEnded, false);
});

test('loading：事件与 idle 相同，ended 照样切下一首', () => {
  const phase = createPlaybackPhase({ isLoading: () => true });
  assert.equal(phase.kind, 'loading');
  assert.equal(route(phase, 'timeupdate', active).action, 'sync-progress-and-maybe-fade');
  assert.equal(route(phase, 'timeupdate', active).kind, 'loading');
  assert.equal(route(phase, 'play', active).action, 'mark-playing');
  assert.equal(route(phase, 'pause', active).action, 'mark-paused');
  assert.equal(route(phase, 'ended', active).action, 'advance');
  assert.equal(route(phase, 'ended', spare, { active }).action, 'ignore');
  assert.equal(route(phase, 'error', active).action, 'report-error');
  assert.equal(route(phase, 'error', spare, { active, hasSrc: true }).action, 'ignore');
  assert.equal(phase.blocksAutoAdvance(), false);
});

test('cold：当前曲 ended 只记账，不推进；备用元素的 error 丢掉', () => {
  const phase = createPlaybackPhase();
  phase.beginCold({ pendingIndex: 4, pendingKey: 'next' });
  assert.equal(route(phase, 'ended', active).action, 'note-cold-ended');
  assert.equal(phase.kind, 'cold');
  assert.equal(phase.coldSawEnded, true);
  assert.equal(phase.pendingIndex, 4);
  assert.equal(route(phase, 'ended', active).action, 'note-cold-ended');
  assert.equal(route(phase, 'ended', spare, { active }).action, 'ignore');
  assert.equal(route(phase, 'error', spare, { active }).action, 'ignore');
  assert.equal(route(phase, 'error', active).action, 'report-error');
  assert.equal(route(phase, 'play', active).action, 'mark-playing');
  assert.equal(route(phase, 'pause', active).action, 'mark-paused');
  assert.equal(route(phase, 'timeupdate', active).action, 'sync-progress-and-maybe-fade');
  assert.equal(route(phase, 'timeupdate', spare, { active }).action, 'ignore');
});

test('cold 期间正在打开的备用元素：事件一律忽略，相位仍是 cold', () => {
  const phase = createPlaybackPhase();
  phase.beginCold({ heldEl: active });
  phase.beginOpening(spare, 3);
  assert.equal(phase.kind, 'cold');
  assert.equal(phase.openingEl, spare);
  assert.equal(phase.isOpening(spare), true);
  for (const event of ['timeupdate', 'play', 'pause', 'ended', 'error']) {
    assert.equal(route(phase, event, spare, { active }).action, 'ignore', event);
  }
  assert.equal(route(phase, 'ended', active).action, 'note-cold-ended');
  assert.equal(phase.coldSawEnded, true);
  assert.equal(phase.releaseOpening(spare, 9), false);
  assert.equal(phase.releaseOpening(spare, 3), true);
  assert.equal(phase.openingEl, null);
  assert.equal(phase.kind, 'cold');
});

test('handoff：五种事件全部吞掉，压在冷切上时也不记 ended', () => {
  const phase = createPlaybackPhase();
  phase.beginCold({ pendingIndex: 1, pendingKey: 'k' });
  phase.beginHandoff();
  for (const event of ['timeupdate', 'play', 'pause', 'ended', 'error']) {
    const transition = route(phase, event, active);
    assert.equal(transition.action, 'ignore', event);
    assert.equal(transition.kind, 'handoff', event);
  }
  assert.equal(phase.coldSawEnded, false);
  assert.equal(phase.coldActive, true);
  phase.endHandoff();
  assert.equal(phase.kind, 'cold');
  assert.equal(route(phase, 'ended', active).action, 'note-cold-ended');
  assert.equal(phase.coldSawEnded, true);
});

test('crossfade：出去的一路不报播放，暂停两路都不是用户暂停', () => {
  const phase = createPlaybackPhase();
  pair(phase);
  assert.equal(phase.kind, 'crossfade');
  assert.equal(route(phase, 'play', from, { active: from }).action, 'ignore');
  assert.equal(route(phase, 'play', to, { active: from }).action, 'ignore');
  assert.equal(route(phase, 'pause', from, { active: from }).action, 'ignore');
  assert.equal(route(phase, 'pause', to, { active: from }).action, 'ignore');
  assert.equal(route(phase, 'pause', spare, { active: from }).action, 'ignore');
  assert.equal(route(phase, 'ended', from, { active: from }).action, 'ignore');
  assert.equal(route(phase, 'ended', to, { active: from }).action, 'ignore');
  assert.equal(route(phase, 'timeupdate', from, { active: from }).action, 'sync-progress-and-maybe-fade');
  assert.equal(route(phase, 'timeupdate', to, { active: from, ownsClock: false }).action, 'ignore');
  assert.equal(route(phase, 'error', to, { active: from, hasSrc: false }).action, 'incoming-error');
  assert.equal(route(phase, 'error', from, { active: from }).action, 'report-error');
});

test('crossfade 中点之后：进来的那路接管进度，哪怕还不是 active、键也对不上', () => {
  const phase = createPlaybackPhase();
  pair(phase);
  phase.markCrossfadeMetaSwapped();
  assert.equal(
    route(phase, 'timeupdate', to, { active: from, ownsClock: false }).action,
    'sync-progress',
  );
  assert.equal(route(phase, 'timeupdate', to, { active: to }).action, 'sync-progress');
  assert.equal(route(phase, 'play', to, { active: to }).action, 'mark-playing');
  assert.equal(route(phase, 'play', from, { active: to }).action, 'ignore');
  assert.equal(route(phase, 'pause', to, { active: to }).action, 'ignore');
  assert.equal(route(phase, 'ended', to, { active: to }).action, 'ignore');
});

test('冷切还没清就叠上交叉：当前元素 ended 先记账，不按交叉忽略', () => {
  const phase = createPlaybackPhase();
  phase.beginCold();
  pair(phase, active, to);
  assert.equal(phase.kind, 'crossfade');
  assert.equal(phase.coldActive, true);
  assert.equal(route(phase, 'ended', active, { active }).action, 'note-cold-ended');
  assert.equal(phase.coldSawEnded, true);
  assert.equal(route(phase, 'ended', to, { active }).action, 'ignore');
});

test('四种相位来回切：事件跟着当前相位走', () => {
  let loading = false;
  const phase = createPlaybackPhase({ isLoading: () => loading });

  assert.equal(route(phase, 'ended', active).action, 'advance');

  loading = true;
  assert.equal(route(phase, 'ended', active).kind, 'loading');
  assert.equal(route(phase, 'ended', active).action, 'advance');

  phase.beginCold({ pendingIndex: 2, pendingKey: 'k' });
  assert.equal(route(phase, 'ended', active).action, 'note-cold-ended');
  assert.equal(phase.kind, 'cold');
  assert.equal(phase.loading, true);

  phase.beginOpening(to);
  phase.beginHandoff();
  assert.equal(phase.kind, 'handoff');
  assert.equal(route(phase, 'play', to, { active: to }).action, 'ignore');
  assert.equal(phase.coldSawEnded, true, '交接期间的事件不再改冷切账');
  phase.settleOpening(to);
  phase.endHandoff();
  assert.equal(phase.kind, 'cold');
  assert.equal(phase.isOpening(to), false);

  phase.clearCold();
  assert.equal(phase.kind, 'loading');
  loading = false;
  assert.equal(phase.kind, 'idle');

  pair(phase);
  assert.equal(route(phase, 'pause', from, { active: from }).action, 'ignore');
  assert.equal(route(phase, 'error', to, { active: from }).action, 'incoming-error');
  phase.takeCrossfade();
  assert.equal(phase.kind, 'idle');
  assert.equal(route(phase, 'ended', from, { active: from }).action, 'advance');
});
