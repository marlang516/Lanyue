/**
 * 播放队列导航与边界决策（FR-F2「队列边界」域收敛）
 *
 * 从 stores/player.ts 抽出的纯决策函数：不触碰元素、时钟、IPC、响应式状态，
 * 只回答「在给定队列长度/当前锚点/模式下，下一步该落到哪」：
 *   - nextMode()            模式轮换（顺序 → 列表循环 → 单曲循环 → 随机）
 *   - pickNavIndex()        上一首/下一首目标下标（含随机重抽与边界回绕）
 *   - resolveNextOnSame()   目标下标恰等于锚点时的分支判定（队尾走空 / 留原地 /
 *                           重播当前 / 停止），把原本散在 next() 里的三重 if 变成表格
 *   - removeIndexTransition() 删除队列项后 queueIdx 的迁移（含删掉当前曲的落点）
 *   - shiftQueueIndex()     拖拽换序时的下标迁移（队列索引与在飞冷切索引共用）
 *
 * 副作用（停声、起播、提示、续播）仍留在 player.ts；这里只做可单测的判定。
 */

import type { PlayMode } from '../stores/types';

export const PLAY_MODES: readonly PlayMode[] = Object.freeze([
  'order', 'list-loop', 'single', 'shuffle',
]);

/** 模式轮换；未知模式视作回到首个（与 indexOf 找不到时 i+1=0 的旧行为一致）。 */
export function nextMode(current: string): PlayMode {
  const i = PLAY_MODES.indexOf(current as PlayMode);
  return PLAY_MODES[(i + 1) % PLAY_MODES.length];
}

export interface PickNavIndexInput {
  length: number;
  anchor: number;
  mode: string;
  /** +1 下一首 / -1 上一首 */
  dir: number;
  /** 随机源（单测注入；默认 Math.random） */
  random?: () => number;
}

/**
 * 计算导航目标下标：
 *   - 空队列 → -1
 *   - 随机：在 [0, length) 里抽一个 != anchor 的（长度 1 恒为 0）
 *   - 单曲循环：永远锚点自己（用于手动上一首/下一首同样留在当前曲）
 *   - 列表循环：越界回绕；顺序模式：越界夹到端点（队尾停下 / 队首不动）
 */
export function pickNavIndex({ length, anchor, mode, dir, random = Math.random }: PickNavIndexInput): number {
  const n = length;
  if (!n || n <= 0) return -1;
  if (mode === 'shuffle') {
    if (n === 1) return 0;
    let i = anchor;
    // 有界兜底：random 被注入成恒定值（生产 Math.random 不会）时避免死循环
    let guard = 0;
    while (i === anchor && guard < 1000) {
      i = Math.floor(random() * n);
      guard += 1;
    }
    return i === anchor ? (anchor + 1) % n : i;
  }
  if (mode === 'single') return anchor;
  const nextIdx = anchor + dir;
  if (nextIdx < 0) return mode === 'list-loop' ? n - 1 : 0;
  if (nextIdx >= n) return mode === 'list-loop' ? 0 : n - 1;
  return nextIdx;
}

/** next() 在「目标下标 === 锚点」且非单曲循环时的分支 */
export type NextOnSameAction = 'continue-end' | 'stay' | 'restart' | 'stop';

/**
 * 目标下标恰等于锚点时的动作判定（单曲循环在调用方先行处理）：
 *   - 顺序模式停在队尾：自动播完（auto=true）→ 走队列结束续播；手动按 → 留原地不打断
 *   - 列表循环 / 随机只剩这一首：重播当前曲（不停止）
 *   - 其余：停止
 */
export function resolveNextOnSame(opts: {
  mode: string;
  auto: boolean;
  anchor: number;
  length: number;
}): NextOnSameAction {
  const { mode, auto, anchor, length } = opts;
  if (mode === 'order' && anchor === length - 1) {
    return auto ? 'continue-end' : 'stay';
  }
  if (mode === 'list-loop' || mode === 'shuffle') return 'restart';
  return 'stop';
}

export interface RemoveIndexTransition {
  /** 删除后的 queueIdx（队列删空为 -1） */
  queueIdx: number;
  /** 被删的正是当前播放项 */
  removedCurrent: boolean;
}

/**
 * 删除队列中第 index 项（调用前队列长度为 length）后指针的迁移：
 *   - 删空 → -1
 *   - 删在当前之前 → 指针前移一位
 *   - 删掉当前 → 落回原位置（队尾则前一首）
 *   - 删在当前之后 → 指针不动
 */
export function removeIndexTransition(opts: {
  index: number;
  queueIdx: number;
  length: number;
}): RemoveIndexTransition {
  const { index, queueIdx, length } = opts;
  const removedCurrent = index === queueIdx;
  if (length <= 1) return { queueIdx: -1, removedCurrent };
  if (index < queueIdx) return { queueIdx: queueIdx - 1, removedCurrent: false };
  if (removedCurrent) return { queueIdx: Math.min(index, length - 2), removedCurrent: true };
  return { queueIdx, removedCurrent: false };
}

/** 拖拽换序：把 from 项移到 to 后，既有的 idx 应该挪到哪（<0 保持 -1）。 */
export function shiftQueueIndex(idx: number, from: number, to: number): number {
  if (idx < 0) return idx;
  if (idx === from) return to;
  if (from < idx && to >= idx) return idx - 1;
  if (from > idx && to <= idx) return idx + 1;
  return idx;
}
