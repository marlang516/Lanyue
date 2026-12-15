/**
 * core/playbackPhase.ts —— 播放相位（显式有限状态机）
 *
 * 冷切、单源交接、交叉淡入淡出原先各写各的封印。这里按事件收成一台状态机，
 * 相位只回答「现在哪一种重叠在挡事件」。会话字段仍交给原来的小对象，
 * 搬家时不改它们的语义。正在打开的元素也在这台机器里，不另占一个相位。
 *
 * 相位优先级与出声转移表的判断顺序一致：
 *   handoff > crossfade > cold > loading > idle
 *
 * 已接入：交接、冷切 / 换源封印、交叉会话、打开槽，以及调用方的 loading 标志。
 * loading 不另写一份：界面仍是那一个布尔，这里只在没有更高相位时把它报成 loading。
 * loading 不改出声事件——转移表里没有它的行，和 idle 走同一列。
 *
 * 交接是同步的一小段，可能压在尚未收口的冷切上。beginHandoff 不清除冷切载荷：
 * 交接失败时冷切还在；交接成功后由调用方 clearCold。
 * startCrossfade 同样不清冷切——调用方先 cancelPendingPlay。
 *
 * 出声事件（timeupdate / play / pause / ended / error）只查下面那张表：
 * 状态事实 × 事件 → 动作。行序就是原先监听里的判断序，先匹配先生效。
 * 表内会改相位载荷的只有一格：冷切期间当前元素 ended，记下 sawEnded，相位仍是 cold。
 */
import { createColdSwitch } from './coldSwitch';
import type { ColdSwitchOptions } from './coldSwitch';
import { createCrossfadeHold } from './crossfadeHold';
import type { CrossfadeSession, CrossfadeStart } from './crossfadeHold';
import { createHandoffSeal } from './handoffSeal';
import { createOpeningSlot } from './openingSlot';

export type PlaybackPhaseKind = 'idle' | 'loading' | 'cold' | 'handoff' | 'crossfade';

/** 元素自己冒出来的出声事件。监听只报名字，不在外面按身份分支。 */
export type AudioEventName = 'timeupdate' | 'play' | 'pause' | 'ended' | 'error';

/**
 * 转移表给出的动作。调用方照着做界面副作用；
 * note-cold-ended 的状态变化已经在 routeAudio 里落账。
 */
export type AudioAction =
  | 'ignore'
  | 'sync-progress'
  | 'sync-progress-and-maybe-fade'
  | 'mark-playing'
  | 'mark-paused'
  | 'note-cold-ended'
  | 'advance'
  | 'incoming-error'
  | 'report-error';

export interface AudioRouteContext<TEl> {
  /** 正在出声的元素。交叉中点之后可能已经换成进来的那路。 */
  active: TEl | null;
  /**
   * 这个元素的曲目键是否就是界面正在显示的那首。
   * 切歌失败时元素还是上一首，进度不能再跟它走。
   */
  ownsClock: boolean;
  /** 元素还有地址。删掉当前曲后摘了地址的 error 不算播放失败。 */
  hasSrc: boolean;
}

export interface AudioTransition {
  action: AudioAction;
  /** 这条事件落账之后的相位。多数事件不改相位。 */
  kind: PlaybackPhaseKind;
}

interface AudioFacts {
  event: AudioEventName;
  handoff: boolean;
  crossfade: boolean;
  metaSwapped: boolean;
  cold: boolean;
  isActive: boolean;
  isFrom: boolean;
  isTo: boolean;
  ownsClock: boolean;
  hasSrc: boolean;
}

interface AudioRule {
  event: AudioEventName | '*';
  when: (facts: AudioFacts) => boolean;
  action: AudioAction;
}

/**
 * 出声转移表。顺序敏感：交接先吞掉一切；冷切的 ended 比交叉的忽略更先；
 * 交叉进来那路的 error 比「不是当前元素」更先。
 * loading 没有自己的行。
 */
const AUDIO_TRANSITION_TABLE: readonly AudioRule[] = [
  { event: '*', when: (f) => f.handoff, action: 'ignore' },

  { event: 'timeupdate', when: (f) => f.crossfade && f.metaSwapped && f.isTo, action: 'sync-progress' },
  { event: 'timeupdate', when: (f) => !f.isActive || !f.ownsClock, action: 'ignore' },
  { event: 'timeupdate', when: () => true, action: 'sync-progress-and-maybe-fade' },

  { event: 'play', when: (f) => f.crossfade && f.isFrom, action: 'ignore' },
  { event: 'play', when: (f) => !f.isActive, action: 'ignore' },
  { event: 'play', when: () => true, action: 'mark-playing' },

  { event: 'pause', when: (f) => f.crossfade && (f.isFrom || f.isTo), action: 'ignore' },
  { event: 'pause', when: (f) => !f.isActive, action: 'ignore' },
  { event: 'pause', when: () => true, action: 'mark-paused' },

  { event: 'ended', when: (f) => f.cold && f.isActive, action: 'note-cold-ended' },
  { event: 'ended', when: (f) => f.crossfade && (f.isFrom || f.isTo), action: 'ignore' },
  { event: 'ended', when: (f) => !f.isActive, action: 'ignore' },
  { event: 'ended', when: () => true, action: 'advance' },

  { event: 'error', when: (f) => f.crossfade && f.isTo, action: 'incoming-error' },
  { event: 'error', when: (f) => f.cold && !f.isActive, action: 'ignore' },
  { event: 'error', when: (f) => !f.isActive || !f.hasSrc, action: 'ignore' },
  { event: 'error', when: () => true, action: 'report-error' },
];

function matchAudio(facts: AudioFacts): AudioAction {
  for (const rule of AUDIO_TRANSITION_TABLE) {
    if (rule.event !== '*' && rule.event !== facts.event) continue;
    if (rule.when(facts)) return rule.action;
  }
  return 'ignore';
}

export interface PlaybackPhaseOptions {
  /**
   * 界面上的 loading。冷切等待期间它也是 true，相位仍报 cold。
   * 缺省当作没在加载。
   */
  isLoading?: () => boolean;
}

export interface PlaybackPhase<TEl, TSong> {
  /** 当前相位。交接盖住交叉，交叉盖住冷切，冷切盖住 loading，loading 盖住空闲。 */
  readonly kind: PlaybackPhaseKind;
  /** 交接进行中。与原先 handoffSeal.active 相同。 */
  readonly handoffActive: boolean;
  /** 冷切 / 换源封印中。与原先 coldSwitch.active 相同，不因交接而清掉。 */
  readonly coldActive: boolean;
  /** 封印期间当前元素已经 ended。 */
  readonly coldSawEnded: boolean;
  /** 在飞切换的目标下标（-1 = 没有）。 */
  readonly pendingIndex: number;
  /** 在飞切换的曲目键。 */
  readonly pendingKey: string;
  /** 开始一次交接封印。重复调用仍是 handoff，不改冷切载荷。 */
  beginHandoff(): void;
  /** 交接收口。未开始就调用不改变相位；交叉还在则回到 crossfade，否则冷切还在则回到 cold。 */
  endHandoff(): void;
  /** 开始一次冷切 / 换源封印。重复调用按这一次的参数重写，不残留上一次。 */
  beginCold(opts?: ColdSwitchOptions<TEl>): void;
  /** 只清挂起目标与 held 元素，封印保持。 */
  resetColdPending(): void;
  /** 冷切全部归零。交接或交叉还在时相位不因此回到 idle。 */
  clearCold(): void;
  /** 封印期间当前元素 ended。不解除封印。 */
  noteColdEnded(): void;
  /** 取走冷切开始时正在出声的元素。 */
  takeHeldElement(): TEl | null;
  /** 队列变化后同步挂起下标。没有挂起目标时是空操作。 */
  shiftColdPending(shift: (idx: number) => number): void;
  /** 正在进行的交叉会话。没有则 null。与原先 xfade.current 相同。 */
  readonly crossfade: CrossfadeSession<TEl, TSong> | null;
  /** 有一次交叉还没收口。 */
  readonly crossfadeActive: boolean;
  /** 开始一次交叉。已有会话时换成这一次，不碰冷切 / 交接。 */
  startCrossfade(input: CrossfadeStart<TEl, TSong>): void;
  /** 取走并清空交叉会话。 */
  takeCrossfade(): CrossfadeSession<TEl, TSong> | null;
  /** 中点换歌只记一次。尚无会话时返回 false。 */
  markCrossfadeMetaSwapped(): boolean;
  /** 收交叉时该留下的一路。没有会话时返回 null。 */
  crossfadeKeepSide(): 'from' | 'to' | null;
  /** 调用方此刻是否在 loading。与 kind 无关，冷切期间也可以是 true。 */
  readonly loading: boolean;
  /** 正在打开的元素（没有则 null）。不单独占相位。 */
  readonly openingEl: TEl | null;
  /** 标记 el 正在打开；reqId 省略表示同步路径。元素必须是对象。 */
  beginOpening(el: TEl, reqId?: number): void;
  /** el 是否正在打开（任意请求）。 */
  isOpening(el: TEl): boolean;
  /** el 是否由 reqId 打开。 */
  openingOwnedBy(el: TEl, reqId: number): boolean;
  /** 请求收口：仍是它则清空并返回 true。 */
  releaseOpening(el: TEl, reqId: number): boolean;
  /** 无条件清掉 el 的打开记录。 */
  settleOpening(el: TEl): void;
  /**
   * 出声事件走转移表。元素身份只在这里比较一次。
   * 冷切上的 ended 会把 sawEnded 记下，调用方不用再 noteColdEnded。
   */
  routeAudio(event: AudioEventName, el: TEl, ctx: AudioRouteContext<TEl>): AudioTransition;
  /**
   * 冷切、交接、交叉进行中：自动切歌不能往前跳。
   * 只有 loading 时不挡——立即换标题的那条路径本来就会在取流期间收到 timeupdate。
   */
  blocksAutoAdvance(): boolean;
}

function asOpeningElement<TEl>(el: TEl): object | null {
  if (typeof el === 'object' && el !== null) return el;
  if (typeof el === 'function') return el;
  return null;
}

export function createPlaybackPhase<TEl = unknown, TSong = unknown>(
  options: PlaybackPhaseOptions = {},
): PlaybackPhase<TEl, TSong> {
  const handoff = createHandoffSeal();
  const cold = createColdSwitch<TEl>();
  const hold = createCrossfadeHold<TEl, TSong>();
  const opening = createOpeningSlot<object>();
  const isLoading = typeof options.isLoading === 'function' ? options.isLoading : () => false;

  const currentKind = (): PlaybackPhaseKind => {
    if (handoff.active) return 'handoff';
    if (hold.active) return 'crossfade';
    if (cold.active) return 'cold';
    if (isLoading()) return 'loading';
    return 'idle';
  };

  const requireOpening = (el: TEl): object => {
    const target = asOpeningElement(el);
    if (!target) throw new TypeError('opening slot expects an object element');
    return target;
  };

  return {
    get kind() {
      return currentKind();
    },
    get handoffActive() {
      return handoff.active;
    },
    get coldActive() {
      return cold.active;
    },
    get coldSawEnded() {
      return cold.sawEnded;
    },
    get pendingIndex() {
      return cold.pendingIndex;
    },
    get pendingKey() {
      return cold.pendingKey;
    },
    beginHandoff() {
      handoff.begin();
    },
    endHandoff() {
      handoff.end();
    },
    beginCold(opts) {
      cold.begin(opts);
    },
    resetColdPending() {
      cold.resetPending();
    },
    clearCold() {
      cold.clear();
    },
    noteColdEnded() {
      cold.noteActiveEnded();
    },
    takeHeldElement() {
      return cold.takeHeldElement();
    },
    shiftColdPending(shift) {
      cold.shiftPending(shift);
    },
    get crossfade() {
      return hold.current;
    },
    get crossfadeActive() {
      return hold.active;
    },
    startCrossfade(input) {
      hold.start(input);
    },
    takeCrossfade() {
      return hold.take();
    },
    markCrossfadeMetaSwapped() {
      return hold.markMetaSwapped();
    },
    crossfadeKeepSide() {
      return hold.keepSide();
    },
    get loading() {
      return isLoading();
    },
    get openingEl() {
      const current = opening.el;
      return current === null ? null : (current as TEl);
    },
    beginOpening(el, reqId) {
      opening.begin(requireOpening(el), reqId);
    },
    isOpening(el) {
      const target = asOpeningElement(el);
      return target !== null && opening.isOpening(target);
    },
    openingOwnedBy(el, reqId) {
      const target = asOpeningElement(el);
      return target !== null && opening.ownedBy(target, reqId);
    },
    releaseOpening(el, reqId) {
      const target = asOpeningElement(el);
      if (!target) return false;
      return opening.release(target, reqId);
    },
    settleOpening(el) {
      const target = asOpeningElement(el);
      if (!target) return;
      opening.settle(target);
    },
    routeAudio(event, el, ctx) {
      const session = hold.current;
      const action = matchAudio({
        event,
        handoff: handoff.active,
        crossfade: hold.active,
        metaSwapped: !!(session && session.metaSwapped),
        cold: cold.active,
        isActive: ctx.active === el,
        isFrom: !!(session && session.fromEl === el),
        isTo: !!(session && session.toEl === el),
        ownsClock: ctx.ownsClock === true,
        hasSrc: ctx.hasSrc === true,
      });
      if (action === 'note-cold-ended') cold.noteActiveEnded();
      return { action, kind: currentKind() };
    },
    blocksAutoAdvance() {
      const kind = currentKind();
      return kind === 'handoff' || kind === 'crossfade' || kind === 'cold';
    },
  };
}
