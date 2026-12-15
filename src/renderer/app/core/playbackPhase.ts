/**
 * core/playbackPhase.ts —— 播放相位（显式有限状态机）
 *
 * 冷切、单源交接、交叉淡入淡出原先各写各的封印。这里按事件收成一台状态机，
 * 相位只回答「现在哪一种重叠在挡事件」。会话字段仍交给原来的小对象，
 * 搬家时不改它们的语义。
 *
 * 相位优先级与 player.ts 事件监听的判断顺序一致：
 *   handoff > crossfade > cold > loading > idle
 *
 * 已接入：交接、冷切 / 换源封印、交叉会话，以及调用方的 loading 标志。
 * loading 不另写一份：界面仍是那一个布尔，这里只在没有更高相位时把它报成 loading。
 *
 * 交接是同步的一小段，可能压在尚未收口的冷切上。beginHandoff 不清除冷切载荷：
 * 交接失败时冷切还在；交接成功后由调用方 clearCold。
 * startCrossfade 同样不清冷切——调用方先 cancelPendingPlay。
 */
import { createColdSwitch } from './coldSwitch';
import type { ColdSwitchOptions } from './coldSwitch';
import { createCrossfadeHold } from './crossfadeHold';
import type { CrossfadeSession, CrossfadeStart } from './crossfadeHold';
import { createHandoffSeal } from './handoffSeal';

export type PlaybackPhaseKind = 'idle' | 'loading' | 'cold' | 'handoff' | 'crossfade';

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
  /** 交接进行中。事件监听只读这一位，与原先 handoffSeal.active 相同。 */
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
  /**
   * 冷切、交接、交叉进行中：自动切歌不能往前跳。
   * 只有 loading 时不挡——立即换标题的那条路径本来就会在取流期间收到 timeupdate。
   */
  blocksAutoAdvance(): boolean;
}

export function createPlaybackPhase<TEl = unknown, TSong = unknown>(
  options: PlaybackPhaseOptions = {},
): PlaybackPhase<TEl, TSong> {
  const handoff = createHandoffSeal();
  const cold = createColdSwitch<TEl>();
  const hold = createCrossfadeHold<TEl, TSong>();
  const isLoading = typeof options.isLoading === 'function' ? options.isLoading : () => false;

  const currentKind = (): PlaybackPhaseKind => {
    if (handoff.active) return 'handoff';
    if (hold.active) return 'crossfade';
    if (cold.active) return 'cold';
    if (isLoading()) return 'loading';
    return 'idle';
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
    blocksAutoAdvance() {
      const kind = currentKind();
      return kind === 'handoff' || kind === 'crossfade' || kind === 'cold';
    },
  };
}
