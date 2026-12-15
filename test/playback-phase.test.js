/**
 * core/playbackPhase 单测：交接相位。
 *
 * 先钉住从 handoffSeal / coldSwitch 搬过来的语义，再让 player.ts 改读这台状态机。
 * 纯状态，不需要 DOM。loading 由调用方的回调映进来，不另写一份。
 *
 * 交接和冷切会叠在一起：交接失败时冷切载荷必须还在；
 * 交接成功后调用方 clearCold，相位仍停在 handoff，直到 endHandoff。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { register } from 'node:module';

// playbackPhase 内部是无后缀相对 import，node --test 不走 Vite。
register(new URL('./esm-ts-resolve.mjs', import.meta.url).href, {
  parentURL: import.meta.url,
});

const { createPlaybackPhase } = await import('../src/renderer/app/core/playbackPhase.ts');

test('默认 idle，没有交接', () => {
  const phase = createPlaybackPhase();
  assert.equal(phase.kind, 'idle');
  assert.equal(phase.handoffActive, false);
});

test('beginHandoff：进入 handoff；重复 begin 仍是 handoff', () => {
  const phase = createPlaybackPhase();
  phase.beginHandoff();
  assert.equal(phase.kind, 'handoff');
  assert.equal(phase.handoffActive, true);
  phase.beginHandoff();
  assert.equal(phase.kind, 'handoff');
  assert.equal(phase.handoffActive, true);
});

test('endHandoff：回到 idle；未 begin 就 end 保持 idle', () => {
  const phase = createPlaybackPhase();
  phase.endHandoff();
  assert.equal(phase.kind, 'idle');
  assert.equal(phase.handoffActive, false);
  phase.beginHandoff();
  phase.endHandoff();
  assert.equal(phase.kind, 'idle');
  assert.equal(phase.handoffActive, false);
  phase.endHandoff();
  assert.equal(phase.kind, 'idle');
});

test('beginHandoff / endHandoff 可以再次成对', () => {
  const phase = createPlaybackPhase();
  phase.beginHandoff();
  phase.endHandoff();
  phase.beginHandoff();
  assert.equal(phase.kind, 'handoff');
  phase.endHandoff();
  assert.equal(phase.kind, 'idle');
  assert.equal(phase.handoffActive, false);
});

test('beginCold：默认是 cold，无挂起目标', () => {
  const phase = createPlaybackPhase();
  phase.beginCold();
  assert.equal(phase.kind, 'cold');
  assert.equal(phase.coldActive, true);
  assert.equal(phase.coldSawEnded, false);
  assert.equal(phase.pendingIndex, -1);
  assert.equal(phase.pendingKey, '');
  assert.equal(phase.handoffActive, false);
});

test('beginCold：带上挂起目标与 held 元素', () => {
  const phase = createPlaybackPhase();
  phase.beginCold({ heldEl: 'el-a', pendingIndex: 3, pendingKey: 'k:netease' });
  assert.equal(phase.kind, 'cold');
  assert.equal(phase.pendingIndex, 3);
  assert.equal(phase.pendingKey, 'k:netease');
  assert.equal(phase.takeHeldElement(), 'el-a');
  assert.equal(phase.takeHeldElement(), null);
  assert.equal(phase.kind, 'cold', '取走 held 不解除封印');
});

test('noteColdEnded：只记 ended，不改封印与挂起目标', () => {
  const phase = createPlaybackPhase();
  phase.beginCold({ pendingIndex: 2, pendingKey: 'k' });
  phase.noteColdEnded();
  assert.equal(phase.coldSawEnded, true);
  assert.equal(phase.kind, 'cold');
  assert.equal(phase.pendingIndex, 2);
  assert.equal(phase.pendingKey, 'k');
});

test('resetColdPending：只清挂起目标与 held，封印保持', () => {
  const phase = createPlaybackPhase();
  phase.beginCold({ heldEl: 'el-a', pendingIndex: 1, pendingKey: 'k', sawEnded: true });
  phase.resetColdPending();
  assert.equal(phase.kind, 'cold');
  assert.equal(phase.coldActive, true);
  assert.equal(phase.coldSawEnded, true);
  assert.equal(phase.pendingIndex, -1);
  assert.equal(phase.pendingKey, '');
  assert.equal(phase.takeHeldElement(), null);
});

test('clearCold：回到 idle', () => {
  const phase = createPlaybackPhase();
  phase.beginCold({ heldEl: 'el-a', pendingIndex: 4, pendingKey: 'k', sawEnded: true });
  phase.clearCold();
  assert.equal(phase.kind, 'idle');
  assert.equal(phase.coldActive, false);
  assert.equal(phase.coldSawEnded, false);
  assert.equal(phase.pendingIndex, -1);
  assert.equal(phase.pendingKey, '');
  assert.equal(phase.takeHeldElement(), null);
});

test('shiftColdPending：没有挂起目标时是空操作，有则应用映射', () => {
  const phase = createPlaybackPhase();
  let calls = 0;
  phase.shiftColdPending((idx) => { calls += 1; return idx; });
  assert.equal(calls, 0);
  phase.beginCold({ pendingIndex: 5 });
  phase.shiftColdPending((idx) => idx - 2);
  assert.equal(phase.pendingIndex, 3);
});

test('beginCold 可重复调用：上一次的 sawEnded / held / 挂起目标不残留', () => {
  const phase = createPlaybackPhase();
  phase.beginCold({ heldEl: 'old', sawEnded: true, pendingIndex: 9, pendingKey: 'old' });
  phase.beginCold();
  assert.equal(phase.coldSawEnded, false);
  assert.equal(phase.pendingIndex, -1);
  assert.equal(phase.pendingKey, '');
  assert.equal(phase.takeHeldElement(), null);
  assert.equal(phase.kind, 'cold');
});

test('交接压在冷切上：不丢冷切载荷，结束后回到 cold', () => {
  const phase = createPlaybackPhase();
  phase.beginCold({ heldEl: 'el-a', pendingIndex: 2, pendingKey: 'k', sawEnded: true });
  phase.beginHandoff();
  assert.equal(phase.kind, 'handoff');
  assert.equal(phase.handoffActive, true);
  assert.equal(phase.coldActive, true);
  assert.equal(phase.coldSawEnded, true);
  assert.equal(phase.pendingIndex, 2);
  assert.equal(phase.pendingKey, 'k');
  phase.endHandoff();
  assert.equal(phase.kind, 'cold');
  assert.equal(phase.handoffActive, false);
  assert.equal(phase.takeHeldElement(), 'el-a');
});

test('交接成功后先清冷切：相位仍是 handoff，收口才回 idle', () => {
  const phase = createPlaybackPhase();
  phase.beginCold({ pendingIndex: 1, pendingKey: 'k' });
  phase.beginHandoff();
  phase.clearCold();
  assert.equal(phase.kind, 'handoff');
  assert.equal(phase.coldActive, false);
  assert.equal(phase.pendingIndex, -1);
  phase.endHandoff();
  assert.equal(phase.kind, 'idle');
  assert.equal(phase.handoffActive, false);
});

function startPair(phase) {
  phase.startCrossfade({
    fromEl: 'from',
    toEl: 'to',
    toSong: { title: 'B' },
    toIndex: 2,
    fromSong: { title: 'A' },
    fromIndex: 1,
  });
}

test('默认没有交叉会话', () => {
  const phase = createPlaybackPhase();
  assert.equal(phase.crossfadeActive, false);
  assert.equal(phase.crossfade, null);
  assert.equal(phase.crossfadeKeepSide(), null);
  assert.equal(phase.markCrossfadeMetaSwapped(), false);
  assert.equal(phase.takeCrossfade(), null);
  assert.equal(phase.kind, 'idle');
});

test('startCrossfade：记两路，中点前留下出去的那路', () => {
  const phase = createPlaybackPhase();
  startPair(phase);
  assert.equal(phase.kind, 'crossfade');
  assert.equal(phase.crossfadeActive, true);
  assert.equal(phase.crossfade.fromEl, 'from');
  assert.equal(phase.crossfade.toEl, 'to');
  assert.equal(phase.crossfade.toIndex, 2);
  assert.equal(phase.crossfade.metaSwapped, false);
  assert.equal(phase.crossfadeKeepSide(), 'from');
});

test('startCrossfade：已有会话时换成新的一次，旧的中点标记不残留', () => {
  const phase = createPlaybackPhase();
  startPair(phase);
  phase.markCrossfadeMetaSwapped();
  phase.startCrossfade({
    fromEl: 'from2',
    toEl: 'to2',
    toSong: { title: 'C' },
    toIndex: 4,
    fromSong: null,
    fromIndex: -1,
  });
  assert.equal(phase.crossfade.fromEl, 'from2');
  assert.equal(phase.crossfade.metaSwapped, false);
  assert.equal(phase.crossfadeKeepSide(), 'from');
  assert.equal(phase.kind, 'crossfade');
});

test('markCrossfadeMetaSwapped：只在第一次返回 true，之后留下进来的那路', () => {
  const phase = createPlaybackPhase();
  startPair(phase);
  assert.equal(phase.markCrossfadeMetaSwapped(), true);
  assert.equal(phase.crossfade.metaSwapped, true);
  assert.equal(phase.crossfadeKeepSide(), 'to');
  assert.equal(phase.markCrossfadeMetaSwapped(), false);
});

test('takeCrossfade：取走后会话清空，冷切还在则回到 cold', () => {
  const phase = createPlaybackPhase();
  phase.beginCold({ pendingIndex: 3, pendingKey: 'k' });
  startPair(phase);
  phase.markCrossfadeMetaSwapped();
  assert.equal(phase.kind, 'crossfade');
  assert.equal(phase.coldActive, true, '开始交叉不清冷切，调用方自己先取消在飞请求');
  assert.equal(phase.pendingIndex, 3);
  const taken = phase.takeCrossfade();
  assert.equal(taken.toEl, 'to');
  assert.equal(taken.metaSwapped, true);
  assert.equal(phase.crossfade, null);
  assert.equal(phase.kind, 'cold');
  assert.equal(phase.takeCrossfade(), null);
});

test('交接盖住交叉：结束交接后回到 crossfade，会话还在', () => {
  const phase = createPlaybackPhase();
  startPair(phase);
  phase.beginHandoff();
  assert.equal(phase.kind, 'handoff');
  assert.equal(phase.crossfadeActive, true);
  assert.equal(phase.crossfade.toEl, 'to');
  phase.endHandoff();
  assert.equal(phase.kind, 'crossfade');
  assert.equal(phase.crossfade.fromEl, 'from');
});

test('loading 单独出现时相位是 loading，不挡住自动切歌', () => {
  let loading = false;
  const phase = createPlaybackPhase({ isLoading: () => loading });
  assert.equal(phase.kind, 'idle');
  assert.equal(phase.loading, false);
  assert.equal(phase.blocksAutoAdvance(), false);
  loading = true;
  assert.equal(phase.kind, 'loading');
  assert.equal(phase.loading, true);
  assert.equal(phase.blocksAutoAdvance(), false);
  loading = false;
  assert.equal(phase.kind, 'idle');
});

test('冷切盖住 loading：收口后若仍在加载则回到 loading', () => {
  let loading = true;
  const phase = createPlaybackPhase({ isLoading: () => loading });
  phase.beginCold({ pendingIndex: 1, pendingKey: 'k' });
  assert.equal(phase.kind, 'cold');
  assert.equal(phase.loading, true);
  assert.equal(phase.blocksAutoAdvance(), true);
  phase.clearCold();
  assert.equal(phase.kind, 'loading');
  assert.equal(phase.blocksAutoAdvance(), false);
  assert.equal(phase.pendingIndex, -1);
  loading = false;
  assert.equal(phase.kind, 'idle');
});

test('打开槽收在相位里：不占相位，序号不符不收回', () => {
  const phase = createPlaybackPhase();
  const el = { id: 'spare' };
  const other = { id: 'other' };
  assert.equal(phase.openingEl, null);
  assert.equal(phase.isOpening(el), false);
  phase.beginOpening(el, 7);
  assert.equal(phase.kind, 'idle');
  assert.equal(phase.openingEl, el);
  assert.equal(phase.isOpening(el), true);
  assert.equal(phase.openingOwnedBy(el, 7), true);
  assert.equal(phase.openingOwnedBy(el, 8), false);
  assert.equal(phase.releaseOpening(el, 8), false);
  assert.equal(phase.isOpening(el), true);
  phase.beginOpening(other, 9);
  assert.equal(phase.openingEl, other);
  assert.equal(phase.isOpening(el), true);
  assert.equal(phase.releaseOpening(el, 7), true);
  assert.equal(phase.openingEl, other);
  phase.settleOpening(other);
  assert.equal(phase.isOpening(other), false);
  assert.equal(phase.openingEl, null);
  assert.equal(phase.kind, 'idle');
});

test('同步打开不拥有序号：ownedBy 恒为 false，settle 清掉', () => {
  const phase = createPlaybackPhase();
  const el = { id: 'to' };
  phase.beginHandoff();
  phase.beginOpening(el);
  assert.equal(phase.kind, 'handoff');
  assert.equal(phase.openingOwnedBy(el, 0), false);
  phase.settleOpening(el);
  phase.endHandoff();
  assert.equal(phase.isOpening(el), false);
  assert.equal(phase.kind, 'idle');
});

test('非对象问 isOpening 不算打开中，release 返回 false', () => {
  const phase = createPlaybackPhase();
  assert.equal(phase.isOpening('el-a'), false);
  assert.equal(phase.releaseOpening('el-a', 1), false);
  assert.equal(phase.openingOwnedBy('el-a', 1), false);
});

test('交接和交叉都挡住自动切歌，即使界面不在 loading', () => {
  const phase = createPlaybackPhase({ isLoading: () => false });
  phase.beginHandoff();
  assert.equal(phase.blocksAutoAdvance(), true);
  phase.endHandoff();
  phase.startCrossfade({
    fromEl: 'from',
    toEl: 'to',
    toSong: { title: 'B' },
    toIndex: 1,
    fromSong: null,
    fromIndex: 0,
  });
  assert.equal(phase.kind, 'crossfade');
  assert.equal(phase.blocksAutoAdvance(), true);
  phase.takeCrossfade();
  assert.equal(phase.blocksAutoAdvance(), false);
  assert.equal(phase.kind, 'idle');
});
