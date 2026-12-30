/**
 * core/sleepTimer.ts —— 睡眠定时的纯状态机
 *
 * 三种形态：
 *   · counting：按分钟倒计时，到点进入 fading；
 *   · fading：在 SLEEP_FADE_MS 内把输出增益从 1 线性压到 0，归零后回调 onStop
 *     （音量不是音量滑杆，而是单独的增益层 —— 不碰用户音量，也不落盘）；
 *   · ending：「播完当前曲」，等当前曲 ended 时才停，期间不自动切下一首。
 *
 * 本模块不碰 DOM、不读时钟：时间源与副作用全部注入，测试可精确推进每一帧。
 */

/** 预设分钟档位（与 QQ / 网易云等桌面端一致） */
export const SLEEP_PRESET_MINUTES: readonly number[] = [15, 30, 60, 90, 120];
/** 自定义分钟上限（12 小时） */
export const SLEEP_MAX_MINUTES = 720;
/** 到点后的淡出时长（毫秒） */
export const SLEEP_FADE_MS = 2000;
/** 渲染层推进倒计时 / 淡出的节拍 */
export const SLEEP_TICK_MS = 250;
/** 偏好的字面量：0 = 关，-1 = 播完当前曲，正整数 = 分钟 */
export const SLEEP_OFF = 0;
export const SLEEP_END = -1;
export const SLEEP_TIMER_PREF_KEY = 'sleepTimerMinutes';

export type SleepPhase = 'off' | 'counting' | 'fading' | 'ending';

/** 把偏好 / 表单里的原始值规整成合法档位：0 关、-1 播完当前曲、1..720 分钟。 */
export function normalizeSleepPrefValue(value: unknown): number {
  const n = Math.trunc(Number(value));
  if (!Number.isFinite(n)) return SLEEP_OFF;
  if (n === SLEEP_END) return SLEEP_END;
  if (n < 1) return SLEEP_OFF;
  return Math.min(SLEEP_MAX_MINUTES, n);
}

/** 淡出增益：elapsed 0 → 1，elapsed ≥ fadeMs → 0，中间线性。 */
export function sleepFadeGain(elapsedMs: number, fadeMs = SLEEP_FADE_MS): number {
  const f = Number.isFinite(fadeMs) && fadeMs > 0 ? fadeMs : SLEEP_FADE_MS;
  if (!Number.isFinite(elapsedMs) || elapsedMs <= 0) return 1;
  if (elapsedMs >= f) return 0;
  return 1 - elapsedMs / f;
}

/** 剩余时间文案：m:ss，满一小时用 h:mm:ss。 */
export function formatSleepRemaining(ms: number): string {
  const total = Math.max(0, Math.ceil((Number(ms) || 0) / 1000));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  const ss = String(s).padStart(2, '0');
  if (h > 0) return `${h}:${String(m).padStart(2, '0')}:${ss}`;
  return `${m}:${ss}`;
}

export interface SleepTimerDeps {
  now?: () => number;
  /** 当前是否真的在出声。倒计时到点时已经停了（用户暂停）就安静收尾，不淡出也不回调。 */
  isPlaying: () => boolean;
  /** 写淡出增益（0..1），由调用方乘到输出音量上。 */
  setFade: (gain: number) => void;
  /** 定时真正把播放停下来的那一刻回调一次（淡出归零 / 播完当前曲）。 */
  onStop: () => void;
}

export interface SleepTimerController {
  armMinutes(minutes: number): number;
  armEnd(): void;
  cancel(): void;
  tick(nowMs?: number): void;
  /** 当前曲 ended：处于 ending 时消费掉定时并返回 true（调用方不得再切下一首）。 */
  onTrackEnded(): boolean;
  phase(): SleepPhase;
  remainingMs(): number;
  gain(): number;
}

export function createSleepTimer({
  now = () => Date.now(),
  isPlaying,
  setFade,
  onStop,
}: SleepTimerDeps): SleepTimerController {
  let phase: SleepPhase = 'off';
  let endsAt = 0;
  let fadeStart = 0;
  let gain = 1;

  function writeGain(g: number): void {
    const n = Math.min(1, Math.max(0, g));
    if (n === gain) return;
    gain = n;
    setFade(n);
  }

  function reset(): void {
    phase = 'off';
    endsAt = 0;
    fadeStart = 0;
    writeGain(1);
  }

  function armMinutes(minutes: number): number {
    const m = normalizeSleepPrefValue(minutes);
    if (m < 1) {
      reset();
      return 0;
    }
    phase = 'counting';
    endsAt = now() + m * 60_000;
    fadeStart = 0;
    writeGain(1);
    return m;
  }

  function armEnd(): void {
    phase = 'ending';
    endsAt = 0;
    fadeStart = 0;
    writeGain(1);
  }

  function cancel(): void {
    reset();
  }

  function tick(nowMs?: number): void {
    if (phase !== 'counting' && phase !== 'fading') return;
    const t = Number.isFinite(nowMs) ? (nowMs as number) : now();
    // 到点时或淡出途中用户已经手动暂停：定时安静收尾，不弹「已停止播放」。
    // 倒计时中途暂停不算：定时继续走，恢复播放后仍按原定时刻停。
    if (!isPlaying() && (phase === 'fading' || t >= endsAt)) {
      reset();
      return;
    }
    if (phase === 'counting') {
      if (t < endsAt) return;
      phase = 'fading';
      // 从应到点那一刻开始算淡出：tick 晚到几拍不会把淡出拖长。
      fadeStart = endsAt;
    }
    const g = sleepFadeGain(t - fadeStart);
    writeGain(g);
    if (g <= 0) {
      reset();
      onStop();
    }
  }

  function onTrackEnded(): boolean {
    // ending = 播完当前曲；fading = 淡出途中就播到了曲末，同样不能放下一首先响起来。
    if (phase !== 'ending' && phase !== 'fading') return false;
    reset();
    onStop();
    return true;
  }

  function remainingMs(): number {
    if (phase !== 'counting') return 0;
    return Math.max(0, endsAt - now());
  }

  return {
    armMinutes,
    armEnd,
    cancel,
    tick,
    onTrackEnded,
    phase: () => phase,
    remainingMs,
    gain: () => gain,
  };
}
