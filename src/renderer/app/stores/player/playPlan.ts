/**
 * 起播 / 换源的纯决策：把 playSong 与 switchPlaySource 里的分支条件收成
 * 可直接单测的真值表，副作用仍留在 player.ts。
 */
import { playingSourceId, switchSourceOptions } from '../../core/playerSourceBadge';
import { songKey } from '../../core/song';
import type { Song } from '../../core/song';

export interface PlayRequest {
  index?: number;
  forceHard?: boolean;
  avoidSource?: string;
  queueOnSuccess?: Song[] | null;
}

export type ColdSwitchMode = 'hold-target' | 'hold' | 'seal-switch' | 'reset';

export interface PlaySongPlanInput {
  request: PlayRequest;
  song: Song;
  current: Song | null;
  queue: Song[];
  queueIdx: number;
  /** 当前元素还可以继续出声（有 src、没出错、没播完）。 */
  activeHasAudio: boolean;
  /** 当前元素有 src（换源等待期间要封住它的 ended）。 */
  activeHasSrc: boolean;
  /** 目标歌曲已在备用元素上预热好。 */
  targetBuffered: boolean;
}

export interface PlaySongPlan {
  switching: boolean;
  sameSong: boolean;
  index: number;
  queued: boolean;
  holdCurrent: boolean;
  targetInQueue: boolean;
  coldMode: ColdSwitchMode;
  shouldTryCrossfade: boolean;
  applyImmediately: boolean;
  seedQueueImmediately: boolean;
  seedProgressImmediately: boolean;
  loadLyricsImmediately: boolean;
  armNeighborsEarly: boolean;
}

export function planPlaySong(input: PlaySongPlanInput): PlaySongPlan {
  const { request, song, current, queue, queueIdx, activeHasAudio, activeHasSrc, targetBuffered } = input;
  const switching = typeof request.avoidSource === 'string' && request.avoidSource.length > 0;
  const sameSong = !!(current && songKey(current) === songKey(song));
  const index = Number.isInteger(request.index) ? Number(request.index) : queueIdx;
  const queued = Array.isArray(request.queueOnSuccess);
  const holdCurrent = !switching && activeHasAudio && !targetBuffered;
  const row = index >= 0 && index < queue.length ? queue[index] : null;
  const targetInQueue = !!(row && songKey(row) === songKey(song));
  const coldMode: ColdSwitchMode = holdCurrent
    ? (targetInQueue ? 'hold-target' : 'hold')
    : switching && activeHasSrc
      ? 'seal-switch'
      : 'reset';
  return {
    switching,
    sameSong,
    index,
    queued,
    holdCurrent,
    targetInQueue,
    coldMode,
    shouldTryCrossfade: !switching && !request.forceHard,
    applyImmediately: !holdCurrent,
    seedQueueImmediately: !holdCurrent && queued,
    seedProgressImmediately: !holdCurrent && !switching,
    loadLyricsImmediately: !holdCurrent && !(switching && sameSong),
    armNeighborsEarly: !switching && !holdCurrent,
  };
}

export interface PlayedSuccessInput {
  holdCurrent: boolean;
  queued: boolean;
  targetInQueue: boolean;
}

export type PlayedSuccessMode = 'none' | 'hold-queue' | 'hold-outside';

export function planPlayedSuccess(input: PlayedSuccessInput): PlayedSuccessMode {
  if (!input.holdCurrent) return 'none';
  return (input.queued || input.targetInQueue) ? 'hold-queue' : 'hold-outside';
}

export interface PlayMissInput {
  switching: boolean;
  holdCurrent: boolean;
  hasActiveSrc: boolean;
  coldEnded: boolean;
  /** 没有元素时按「已暂停」处理，对应 `!!(activeEl && !activeEl.paused)`。 */
  activePaused: boolean;
}

export interface PlayMissPlan {
  markStopped: boolean;
  playing: boolean | null;
  pauseActive: boolean;
  resetProgress: boolean;
}

/** playPreparedOrCold 返回 false 时的收口：换源保原声、冷切保当前、否则停住回落。 */
export function planPlayMiss(input: PlayMissInput): PlayMissPlan {
  if (input.switching && input.hasActiveSrc) {
    if (input.coldEnded) return { markStopped: true, playing: null, pauseActive: false, resetProgress: false };
    return { markStopped: false, playing: !input.activePaused, pauseActive: false, resetProgress: false };
  }
  if (input.holdCurrent) {
    return { markStopped: false, playing: !input.activePaused, pauseActive: false, resetProgress: false };
  }
  return { markStopped: false, playing: false, pauseActive: true, resetProgress: true };
}

/** 取流 / 播放抛异常时的播放态收口：换源且原声还在时不动播放态。 */
export function planPlayThrow(input: {
  switching: boolean;
  holdCurrent: boolean;
  hasActiveSrc: boolean;
  activePaused: boolean;
}): { playing: boolean | null } {
  if (input.holdCurrent) return { playing: !input.activePaused };
  if (!(input.switching && input.hasActiveSrc)) return { playing: false };
  return { playing: null };
}

export function locateSongInQueue(queue: Song[], song: Song, hint: number): number {
  if (
    hint >= 0
    && hint < queue.length
    && songKey(queue[hint]) === songKey(song)
  ) return hint;
  return queue.findIndex((row) => songKey(row) === songKey(song));
}

export interface SourceSwitchPlan {
  song: Song;
  index: number;
  avoidSource: string;
}

/** 播放条一键换源的可用性判定：没歌 / 电台不确定曲 / 加载中 / 没合法源名都拒绝。 */
export function planSourceSwitch(input: {
  current: Song | null;
  loading: boolean;
  playSource: string;
  queueIdx: number;
}): SourceSwitchPlan | null {
  const song = input.current;
  if (!song || song.source === 'drop' || input.loading) return null;
  const avoid = input.playSource || playingSourceId(song, song.filePath ? { fileUrl: 'file:' } : null);
  const opts = switchSourceOptions(avoid);
  if (!opts) return null;
  return { song, index: input.queueIdx, avoidSource: opts.avoidSource };
}
