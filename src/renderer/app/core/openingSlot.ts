/**
 * core/openingSlot.ts —— 「正在打开的元素」
 *
 * 冷切 / 换源时 play() 还挂着的元素。它必须被 pin 住：若被预热表拿去装别的歌，
 * 挂起的 play() 会被打断，这次点击就白点了。
 *
 * 两种打开方式：
 *   · 带请求序号（activateOnSpare）：只有发起它的那次请求能收回元素，
 *     后来的同曲请求可能正在用它。
 *   · 不带序号（同步交接 beginHandoff）：进入与离开都在同一个同步段里。
 *
 * 从 stores/player.ts 抽出：原先是一个模块级变量 + 一张 WeakMap，两处写入点
 * 各清一次，任何一处漏清都会让元素永久不可回收。
 */

export interface OpeningSlot<T extends object> {
  /** 正在打开的元素（没有则 null）。 */
  readonly el: T | null;
  /** 标记 el 正在打开；reqId 省略表示同步路径。 */
  begin(el: T, reqId?: number): void;
  /** el 是否正在打开（任意请求）。 */
  isOpening(el: T): boolean;
  /** el 是否由 reqId 打开。 */
  ownedBy(el: T, reqId: number): boolean;
  /** 请求收口：仍是它则清空并返回 true。 */
  release(el: T, reqId: number): boolean;
  /** 无条件清掉 el 的打开记录。 */
  settle(el: T): void;
}

export function createOpeningSlot<T extends object>(): OpeningSlot<T> {
  let current: T | null = null;
  const reqOf = new WeakMap<T, number | null>();

  return {
    get el() { return current; },

    begin(el, reqId) {
      current = el;
      reqOf.set(el, typeof reqId === 'number' ? reqId : null);
    },

    isOpening(el) {
      return reqOf.has(el);
    },

    ownedBy(el, reqId) {
      return reqOf.get(el) === reqId;
    },

    release(el, reqId) {
      if (reqOf.get(el) !== reqId) return false;
      reqOf.delete(el);
      if (current === el) current = null;
      return true;
    },

    settle(el) {
      reqOf.delete(el);
      if (current === el) current = null;
    },
  };
}
