/**
 * core/coldSwitch.ts —— 冷切 / 换源等待期间的「封印」状态
 *
 * 从 stores/player.ts 抽出的第二块状态。冷切歌（新流在备用元素上取流 / play）
 * 与播放条换源共用这一组标志：
 *
 *   active        封印中：当前元素的 pause / ended 不是用户操作，不能推进队列
 *   sawEnded      封印期间当前元素已经 ended：切换失败就停在原曲，不再往前跳
 *   pendingIndex  在飞切换的目标下标（-1 = 没有）：「下一首 / 上一首」按它算
 *   pendingKey    在飞切换的曲目键：这首被删 / 拖走时这次切换作废
 *   heldEl        冷切开始时正在出声的元素：目标消失时回到它
 *
 * 为什么单独成模块：这五个字段总是一起读写，散在长函数里时任何一次漏清
 * 都会留下「永久封印」（界面卡在 loading、按暂停没反应）。收敛成一个对象后
 * 每个迁移都有名字，也能脱离 DOM 单测（元素类型是泛型，测试用字符串占位）。
 */

export interface ColdSwitchOptions<T> {
  /** 冷切开始时正在出声的元素。 */
  heldEl?: T | null;
  /** 在飞切换的目标下标。 */
  pendingIndex?: number;
  /** 在飞切换的曲目键。 */
  pendingKey?: string;
  /** 当前元素是否已经 ended（换源封印用真实值，冷切恒为 false）。 */
  sawEnded?: boolean;
}

export interface ColdSwitch<T> {
  readonly active: boolean;
  readonly sawEnded: boolean;
  readonly pendingIndex: number;
  readonly pendingKey: string;
  readonly heldEl: T | null;
  /** 开始一次封印（冷切 hold 当前元素，或换源期间封住 ended）。 */
  begin(opts?: ColdSwitchOptions<T>): void;
  /** 只清挂起目标与 held 元素，不动封印（非 hold 分支用）。 */
  resetPending(): void;
  /** 全部清零：请求收口或用户取消。 */
  clear(): void;
  /** 封印期间当前元素 ended。 */
  noteActiveEnded(): void;
  /** 取走 held 元素（调用方负责归还或回收）。 */
  takeHeldElement(): T | null;
  /**
   * 队列变化后同步挂起下标；没有挂起目标时是空操作。
   * shift 由调用方给（domain-free：本模块不认识队列语义）。
   */
  shiftPending(shift: (idx: number) => number): void;
}

export function createColdSwitch<T>(): ColdSwitch<T> {
  let active = false;
  let sawEnded = false;
  let pendingIndex = -1;
  let pendingKey = '';
  let heldEl: T | null = null;

  return {
    get active() { return active; },
    get sawEnded() { return sawEnded; },
    get pendingIndex() { return pendingIndex; },
    get pendingKey() { return pendingKey; },
    get heldEl() { return heldEl; },

    begin(opts = {}) {
      active = true;
      sawEnded = opts.sawEnded === true;
      pendingIndex = Number.isInteger(opts.pendingIndex) ? (opts.pendingIndex as number) : -1;
      pendingKey = typeof opts.pendingKey === 'string' ? opts.pendingKey : '';
      heldEl = opts.heldEl ?? null;
    },

    resetPending() {
      pendingIndex = -1;
      pendingKey = '';
      heldEl = null;
    },

    clear() {
      active = false;
      sawEnded = false;
      pendingIndex = -1;
      pendingKey = '';
      heldEl = null;
    },

    noteActiveEnded() {
      sawEnded = true;
    },

    takeHeldElement() {
      const el = heldEl;
      heldEl = null;
      return el;
    },

    shiftPending(shift) {
      if (pendingIndex >= 0) pendingIndex = shift(pendingIndex);
    },
  };
}
