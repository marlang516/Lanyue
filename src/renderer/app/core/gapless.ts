/**
 * core/gapless.ts —— 无缝播放（gapless）的判定与时间规划（零 DOM 依赖）
 *
 * 生产播放器（stores/player.ts）在列表内自动连播时，把下一首预先静音预热在
 * 备用元素上；临近曲末提前一小段把下一首也跑起来（增益为 0），到交界点只做
 * 一次增益交换：旧曲归零并暂停、新曲升到用户音量。这样交界处不经过
 * 「ended → 再取流 → play()」的应用侧空窗，听感上没有静音缝。
 *
 * 本模块只回答两个问题（都可在 node:test 里直接跑）：
 *   1. 这次自动连播能不能走无缝（canGaplessAdvance）
 *   2. 还剩多久时该做预热 / 交换（planGaplessLead）
 */

/** prefs 键。渲染层读写、主进程白名单都用这一份字面量。 */
export const GAPLESS_PREF_KEY = 'gaplessEnabled';

/** 交界前提前多久把下一首静音跑起来（ms）。 */
export const GAPLESS_PRE_MS = 80;

/**
 * 进入尾部规划窗口的提前量（ms）。要明显大于 timeupdate 的约 250ms 节拍，
 * 否则自动连播会稳定错过规划时机、退回 ended 硬切。
 */
export const GAPLESS_ARM_WINDOW_MS = 1500;

/**
 * 交换定时器到点时的容差（ms）。媒体时间还剩更多，说明中途缓冲卡住了，
 * 不能把尾音截掉——按实时余量重排；在此范围内才视为已到交界点。
 */
export const GAPLESS_SWAP_TOLERANCE_MS = 120;

/** 只在这些播放模式下预测下一首（随机/单曲循环不预判）。 */
export const GAPLESS_MODES: readonly string[] = Object.freeze(['order', 'list-loop']);

export interface GaplessEligibility {
  /** 无缝播放开关（false 或 undefined 都不走）。 */
  enabled?: boolean;
  /** 单源交接已接管这次切歌。 */
  handoff?: boolean;
  /** 交叉会话进行中或测试注入的交叉档位生效中。 */
  crossfade?: boolean;
  /** 冷切 / 换源正在等新流。 */
  coldSwitch?: boolean;
  /** 播放模式。 */
  mode?: string;
  /** 睡眠定时阶段（ending/fading 时不抢跑）。 */
  sleepPhase?: string;
  /** 预测的下一首下标（没有则 null）。 */
  nextIndex?: number | null;
  /** 当前下标。 */
  currentIndex?: number;
  /** 下一首已经在备用元素上缓冲好。 */
  hasBuffer?: boolean;
}

/** 这次自动连播能不能走无缝。 */
export function canGaplessAdvance(opts: GaplessEligibility = {}): boolean {
  if (opts.enabled !== true) return false;
  if (opts.handoff || opts.crossfade || opts.coldSwitch) return false;
  if (!GAPLESS_MODES.includes(String(opts.mode || ''))) return false;
  const phase = String(opts.sleepPhase || 'off');
  if (phase === 'ending' || phase === 'fading') return false;
  if (opts.hasBuffer !== true) return false;
  const next = opts.nextIndex;
  if (next == null || !Number.isFinite(Number(next)) || Number(next) < 0) return false;
  if (Number(next) === Number(opts.currentIndex)) return false;
  return true;
}

/** 元素上还剩多少「真实时间」毫秒（按 playbackRate 折算）；未知返回 null。 */
export function gaplessRemainingMs(
  duration: number,
  currentTime: number,
  rate = 1,
): number | null {
  const dur = Number(duration);
  const cur = Number(currentTime);
  if (!Number.isFinite(dur) || dur <= 0 || !Number.isFinite(cur)) return null;
  const left = Math.max(0, dur - cur) * 1000;
  const r = Number(rate);
  const speed = Number.isFinite(r) && r > 0 ? r : 1;
  return left / speed;
}

export interface GaplessLeadPlan {
  /** 距现在多久把下一首静音跑起来（ms，>= 0）。 */
  prestartInMs: number;
  /** 距现在多久交换出声（ms）。 */
  swapInMs: number;
}

/**
 * 曲末规划：还剩多少真实毫秒时给出两个定时点。
 * 不在尾部窗口内（太远 / 已结束 / 未知）返回 null。
 */
export function planGaplessLead(remainingMs: number | null | undefined): GaplessLeadPlan | null {
  if (remainingMs == null) return null;
  const ms = Number(remainingMs);
  if (!Number.isFinite(ms) || ms <= 0) return null;
  if (ms > GAPLESS_ARM_WINDOW_MS) return null;
  return {
    prestartInMs: Math.max(0, ms - GAPLESS_PRE_MS),
    swapInMs: ms,
  };
}
