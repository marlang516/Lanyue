/**
 * 系统媒体控制（Windows SMTC / 音量 OSD / 锁屏媒体卡）的纯判据。
 *
 * outputSync 只负责把结果写进 navigator.mediaSession；「什么时候值得推
 * 进度」「按了 play 但已经在播时该不该切换」这类边界都收在这里，可单测。
 */

export const SEEK_STEP_SECONDS = 10;

/** 无封面时的系统媒体卡占位图（128×128 音符，内联 SVG，不依赖网络与打包路径）。 */
export const PLACEHOLDER_ARTWORK = `data:image/svg+xml,${encodeURIComponent(
  '<svg xmlns="http://www.w3.org/2000/svg" width="128" height="128">'
  + '<rect width="128" height="128" rx="24" fill="#1f2430"/>'
  + '<path d="M84 34 54 42v38a11 11 0 1 0 7 10V55l17-4.5v24a11 11 0 1 0 6 9.5z" fill="#e8ecf5"/>'
  + '</svg>',
)}`;

/** 系统媒体卡封面：有封面用封面，无封面回落到占位图。 */
export function artworkFor(cover?: string | null): string {
  const src = typeof cover === 'string' ? cover.trim() : '';
  return src || PLACEHOLDER_ARTWORK;
}

export interface PositionState {
  duration: number;
  position: number;
  playbackRate: number;
}

export interface PositionSnapshot extends PositionState {
  at: number;
}

/**
 * MediaPositionState 的三条硬约束：duration 必须有限且 > 0、position 落在
 * [0, duration]、playbackRate 必须有限且 > 0。任一不满足 Chromium 会抛
 * TypeError 并拒收整份状态，系统卡片就不再显示进度。
 */
export function buildPositionState(input: {
  duration: number;
  position: number;
  rate?: number;
}): PositionState | null {
  const duration = Number(input.duration);
  if (!Number.isFinite(duration) || duration <= 0) return null;
  const rawPos = Number(input.position);
  const position = Number.isFinite(rawPos) ? Math.min(duration, Math.max(0, rawPos)) : 0;
  const rawRate = Number(input.rate);
  const playbackRate = Number.isFinite(rawRate) && rawRate > 0 ? rawRate : 1;
  return { duration, position, playbackRate };
}

/**
 * 系统动作 → 实际动作。
 * 播放/暂停是幂等意图：正在播时收到 play 不能反向切换成暂停（反之亦然）。
 * stop 只在播放中才需要动作（pause），暂停时已是静止态。
 */
export function resolveMediaAction(
  action: string,
  playing: boolean,
): 'toggle' | 'none' {
  if (action === 'play') return playing ? 'none' : 'toggle';
  if (action === 'pause' || action === 'stop') return playing ? 'toggle' : 'none';
  return 'none';
}

/** 把 seek 目标夹在曲目范围内；时长未知（直播/未加载）时原样返回。 */
export function clampSeekTarget(target: number, duration: number): number {
  const t = Number.isFinite(target) ? target : 0;
  const d = Number(duration);
  if (!Number.isFinite(d) || d <= 0) return Math.max(0, t);
  return Math.min(d, Math.max(0, t));
}

/**
 * 是否需要再次 setPositionState：
 * - 首次 / 换曲（时长变了）/ 倍速变了 → 推；
 * - 进度与系统按 playbackRate 外推的位置差超过 1.5s（seek、拖动、卡顿）→ 推；
 * - 距离上次推送已过 10s → 推一次纠偏；
 * 否则 300ms 一次的同步节流里每帧都调它既浪费又会让系统卡片抖动。
 */
export function shouldPushPosition(
  prev: PositionSnapshot | null,
  next: PositionState,
  nowMs: number,
): boolean {
  if (!prev) return true;
  if (Math.abs(prev.duration - next.duration) > 0.5) return true;
  if (Math.abs(prev.playbackRate - next.playbackRate) > 0.001) return true;
  const elapsed = Math.max(0, nowMs - prev.at) / 1000;
  const expected = prev.position + elapsed * prev.playbackRate;
  if (Math.abs(expected - next.position) > 1.5) return true;
  return elapsed >= 10;
}
