/**
 * core/listKeyboard.ts —— 列表键盘导航（纯函数）
 *
 * ↑/↓ 移动高亮行，Home/End 跳首尾，Enter 触发当前行的主动作，Esc 清除高亮。
 * 焦点模型是 roving tabindex：同一时刻只有一个行 tabindex=0，其余 -1，
 * Tab 键就不会在几千行里走一遍（状态逻辑抽到这里，组件只管落 DOM）。
 *
 * 这里只算「下一步该是什么」，不碰 DOM —— 便于单测，也便于两个表格复用。
 */

/** 当前导航状态 */
export interface KeyboardNavState {
  /** 高亮行下标；-1 = 没有高亮 */
  index: number;
  /** 总行数 */
  count: number;
}

/** 一次按键产生的动作 */
export interface KeyboardNavAction {
  /** move = 移动高亮；activate = 触发主动作；clear = 清除高亮 */
  type: 'move' | 'activate' | 'clear';
  /** 动作作用的下标；clear 时为 -1 */
  index: number;
}

/** 不处理的按键 */
export type KeyboardNavActionResult = KeyboardNavAction | null;

/**
 * 把一次按键翻译成导航动作。
 *
 * 规则：
 *   ↓ / ↑      移动一行；还没有高亮时落到首行
 *   Home / End 首行 / 末行
 *   Enter      触发高亮行的主动作（没有高亮则不动作）
 *   Escape     清除高亮
 *   其它键     null（不拦键）
 */
export function resolveKeyboardAction(
  key: string,
  state: KeyboardNavState,
): KeyboardNavActionResult {
  const count = Math.max(0, Math.floor(Number(state?.count) || 0));
  if (count === 0) return null;
  // 注意：不能用 `Number(x) || -1` 取索引 —— 下标 0 是合法值，
  // 而 0 在 || 右边是假值，会被当成「没有高亮」：
  // 于是从第 0 行按 ↓ 原地不动（键盘导航在首行卡死），
  // 在第 0 行按 Enter 也什么都不触发。
  const rawIndex = Number(state?.index);
  const current = Number.isFinite(rawIndex) ? Math.floor(rawIndex) : -1;
  const clamped = current < 0 ? -1 : Math.min(count - 1, current);

  switch (key) {
    case 'ArrowDown': {
      const next = clamped < 0 ? 0 : Math.min(count - 1, clamped + 1);
      return { type: 'move', index: next };
    }
    case 'ArrowUp': {
      const next = clamped < 0 ? 0 : Math.max(0, clamped - 1);
      return { type: 'move', index: next };
    }
    case 'Home':
      return { type: 'move', index: 0 };
    case 'End':
      return { type: 'move', index: count - 1 };
    case 'Enter':
      return clamped < 0 ? null : { type: 'activate', index: clamped };
    case 'Escape':
      return { type: 'clear', index: -1 };
    default:
      return null;
  }
}

/**
 * roving tabindex：只有高亮行能被 Tab 命中。
 *
 * 没有高亮时（-1）让**当前渲染出来的第一行**兜底，而不是固定第 0 行 ——
 * 窗口化之后第 0 行可能压根没渲染，兜底行必须在渲染范围里，
 * 否则 Tab 进不去这张表。
 *
 * @param index 当前行下标
 * @param activeIndex 高亮行下标；-1 = 无高亮
 * @param count 总行数
 * @param firstRendered 当前渲染窗口的首行下标（无高亮时的兜底行）
 */
export function tabIndexFor(
  index: number,
  activeIndex: number,
  count: number,
  firstRendered = 0,
): number {
  const n = Math.max(0, Math.floor(Number(count) || 0));
  if (n === 0) return -1;
  // 同上：高亮下标 0 是合法值，不能用 || -1 把它当成「无高亮」。
  const rawActive = Number(activeIndex);
  const active = Number.isFinite(rawActive) ? Math.floor(rawActive) : -1;
  if (active >= 0 && active < n) return index === active ? 0 : -1;
  const first = Math.max(0, Math.floor(Number(firstRendered) || 0));
  return index === first ? 0 : -1;
}
