/**
 * core/crossfadeHold.ts —— 一次交叉淡入淡出的会话
 *
 * 从 stores/player.ts 抽出。交叉进行时同时握着出去 / 进来两路元素，
 * 以及中点是否已经把「正在听的那首」换成进来的歌。这些字段总是一起出现：
 * 漏清会话会让进度、暂停和自动切歌认错元素。
 *
 * 本模块只保管这一次会话，不推进时钟、不写 audio.volume。
 * 元素和曲目类型是泛型，测试不用 DOM。
 */

export interface CrossfadeSession<TEl, TSong> {
  readonly fromEl: TEl;
  readonly toEl: TEl;
  readonly toSong: TSong;
  readonly toIndex: number;
  readonly fromSong: TSong | null;
  readonly fromIndex: number;
  /** 中点已过：界面和系统媒体键已经换成进来的那首。 */
  readonly metaSwapped: boolean;
}

export interface CrossfadeStart<TEl, TSong> {
  fromEl: TEl;
  toEl: TEl;
  toSong: TSong;
  toIndex: number;
  fromSong: TSong | null;
  fromIndex: number;
}

export interface CrossfadeHold<TEl, TSong> {
  /** 有一次交叉还没收口。 */
  readonly active: boolean;
  readonly current: CrossfadeSession<TEl, TSong> | null;
  /** 开始一次交叉。已有会话时直接换成这一次（与原先整体赋值相同）。 */
  start(_input: CrossfadeStart<TEl, TSong>): void;
  /** 取走并清空。没有会话时返回 null。 */
  take(): CrossfadeSession<TEl, TSong> | null;
  /**
   * 中点换歌只记一次。尚未交换时记上并返回 true；
   * 已经交换过、或当前没有会话，返回 false。
   */
  markMetaSwapped(): boolean;
  /** 收交叉时该留下的一路：中点前是出去的，中点后是进来的。没有会话时返回 null。 */
  keepSide(): 'from' | 'to' | null;
}

export function createCrossfadeHold<TEl, TSong>(): CrossfadeHold<TEl, TSong> {
  let current: {
    fromEl: TEl;
    toEl: TEl;
    toSong: TSong;
    toIndex: number;
    fromSong: TSong | null;
    fromIndex: number;
    metaSwapped: boolean;
  } | null = null;

  return {
    get active() { return current !== null; },
    get current() { return current; },

    start(input) {
      current = {
        fromEl: input.fromEl,
        toEl: input.toEl,
        toSong: input.toSong,
        toIndex: input.toIndex,
        fromSong: input.fromSong,
        fromIndex: input.fromIndex,
        metaSwapped: false,
      };
    },

    take() {
      const session = current;
      current = null;
      return session;
    },

    markMetaSwapped() {
      if (!current || current.metaSwapped) return false;
      current.metaSwapped = true;
      return true;
    },

    keepSide() {
      if (!current) return null;
      return current.metaSwapped ? 'to' : 'from';
    },
  };
}
