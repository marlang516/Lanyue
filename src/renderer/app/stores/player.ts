/**
 * stores/player.ts —— 播放状态与取流链路（P1 基础闭环，P4 增强）
 *
 * 取流与静音预热经 playback/wire.js：本地文件直接成 file URL，在线歌
 * 先取直链再登记代理，备用元素由 audioPool 隐藏预热。
 *
 * 切歌延迟：若等用户点了下一首才串行做上面两步，出声前会空一段。
 * 可预测的邻居在当前这首一开始就解析，并静音预热到备用元素上；
 * 点击时直接播那个元素，不再等新的取流。随机模式猜不到下一首，仍走冷路径。
 *
 * 生产切歌始终硬切。交叉编排仍保留在 playback/crossfade.js，只有测试显式
 * 注入 allowFade 时才会运行；本模块仍是唯一的 audio 所有者和音量写手。
 * 单源交接打开时走 audioPool 的交接：预热保持不可闻，交接只留一路出声。
 * 旧引擎的 crossfadeTo 继续是占位 —— 生产路径不迁回去。
 *
 * 竞态：切歌后旧请求的结果必须丢弃（_reqSeq），否则慢源会盖掉快源。
 * 唯一 audio 所有者：本模块，视图只读 state。
 */
import { reactive, computed, watch } from 'vue';
import type { ComputedRef } from 'vue';
import { createSkipPrep, neighborIndex, prepKey } from '../core/skipPrep';
import { createCoverWarmer, upcomingIndexes } from '../core/upcomingWarm';
import { prefetchLyrics } from './lyrics';
import {
  CROSSFADE_PREF_KEY,
  HANDOFF_PREF_KEY,
  audibleVolume,
  createCrossfadeController,
  decideCrossfade,
  decideTrackTransition,
  normalizeCrossfadeMs,
} from '../core/crossfade';
import { createAudibleSlots, createPlayableResolver } from '../core/wire';
import { platformPlayReferer } from '../core/format';
import { createElementOwnership } from '../core/elementOwnership';
import { createColdSwitch } from '../core/coldSwitch';
import { createCrossfadeHold } from '../core/crossfadeHold';
import { createHandoffSeal } from '../core/handoffSeal';
import { createOpeningSlot } from '../core/openingSlot';
import {
  GAPLESS_PREF_KEY,
  GAPLESS_SWAP_TOLERANCE_MS,
  canGaplessAdvance,
  gaplessRemainingMs,
  planGaplessLead,
} from '../core/gapless';
import {
  nextMode,
  pickNavIndex,
  removeIndexTransition,
  resolveNextOnSame,
  shiftQueueIndex,
} from '../core/queueNav';
import {
  awaitWithin,
  firstPlayDeadlineMs,
  humanPlayFailure,
  playingSourceId,
  SWITCH_TIMEOUT_ERROR,
  switchSourceDeadlineMs,
  switchSourceOptions,
} from '../core/playerSourceBadge';
import { call, callSafe } from '../core/bridge';
import { getPref, getPrefBool, getPrefNumber, getPrefString, setPref } from '../core/prefs';
import { EQ_BANDS } from '../core/eqBands';
import {
  EQ_PRESETS,
  EQ_PRESET_NAMES,
  clampEqGain,
  eqPresetNameOf,
  eqProfileActive,
  resolveStoredEq,
} from '../core/eq';
import {
  REPLAY_GAIN_PREF_KEY,
  effectiveReplayGainDb,
  normalizeReplayGainMode,
  replayGainActiveFor,
  replayGainLinear,
} from '../core/replayGain';
import type { ReplayGainMode } from '../core/replayGain';
import { normalizeSong, songKey } from '../core/song';
import { applyAltSourceToQueue } from '../../../shared/altSource.mjs';
import type { Song } from '../core/song';
import { addRecent } from '../core/recent';
import { pickHeartbeatSongs, slimHeartbeatSong, queueEndAction } from '../core/heartbeatPick';
import { clampProgressSec, createResumePoint } from '../core/resumePoint';
import type { HeartbeatSongLike, HeartbeatSongSlim } from '../core/heartbeatPick';
import { toast } from '../core/toast';
import { t } from '../core/translate';
import { radioOwnsQueue, refillRadio } from './radio';
import { loadFor as loadLyricsFor } from './lyrics';
import { createOutputSync } from '../core/outputSync';
import type { OutputSyncDeps } from '../core/outputSync';
import { createScrobbleTracker } from '../core/scrobble';
import type { ScrobbleTrack } from '../core/scrobble';
import {
  SLEEP_END,
  SLEEP_TICK_MS,
  SLEEP_TIMER_PREF_KEY,
  createSleepTimer,
  formatSleepRemaining,
  normalizeSleepPrefValue,
} from '../core/sleepTimer';
import type { SleepPhase } from '../core/sleepTimer';
import { COVER_PARTICLES_PREF_KEY } from '../core/coverParticles.js';
import {
  DESKTOP_SPECTRUM_SAMPLE_MS,
  SPECTRUM_ATMOSPHERE_PREF_KEY,
  mixFrequencyChunks,
  shapeBands,
} from '../core/spectrumAtmosphere.js';
import type {
  PlayMode,
  PlayQueueSnapshot,
} from './types';

/** 播放器状态 */
interface PlayerState {
  current: Song | null;
  queue: Song[];
  queueIdx: number;
  playing: boolean;
  loading: boolean;
  progress: number;
  duration: number;
  volume: number;
  rate: number;
  /** order | list-loop | single | shuffle */
  mode: PlayMode;
  error: string | number;
  quality: string;
  /** 无缝交叉时长（ms）。0 关，其余只取 FADE_STEPS 那几档。 */
  crossfadeMs: number;
  /** 单源交接。打开后不再重叠，预热保持不可闻，交接只留一路出声。 */
  singleSourceHandoff: boolean;
  /** 无缝播放。列表内自动连播时，下一首在曲末交界点无静音缝接上。 */
  gaplessEnabled: boolean;
  // 播放器扩展面板（不进入导航）
  fullscreen: boolean;
  queueOpen: boolean;
  /** 播放舞台投到桌面歌词那一扇窗上。主窗口此时改走便宜档。 */
  desktopStage: boolean;
  /** 封面微尘。默认关，打开后叠在现有封面上，不另做一层窗。 */
  coverParticles: boolean;
  /** 舞台频谱氛围。默认关，只在正在出声时叠一层很淡的频谱。 */
  spectrumAtmosphere: boolean;
  /** 顺序播放走到队尾且心动模式关着时，给一次手动续播。 */
  queueContinueOffer: boolean;
  /** 这次音频实际来自的平台。换源成功后可能和 current.source 不同。 */
  playSource: string;
  /** EQ 五段增益（dB，-12..12）。未旁路且非全 0 时才算真正在改声音。 */
  eqGains: number[];
  /** EQ 旁路：曲线保留，滤波器透明。 */
  eqBypass: boolean;
  /** ReplayGain 响度均衡模式：off / track / album / smart */
  replayGainMode: ReplayGainMode;
  /** 睡眠定时阶段：off 关 / counting 倒计时 / fading 淡出中 / ending 等当前曲播完 */
  sleepPhase: SleepPhase;
  /** 倒计时剩余毫秒（界面倒计时文案用） */
  sleepRemainingMs: number;
  /** 正在计时的分钟数，仅 counting 有意义 */
  sleepMinutes: number;
  /** 上次选的档位：0 关 / -1 播完当前曲 / 分钟数。只记选择，不恢复定时（重启不残留）。 */
  sleepLast: number;
}

export const player = reactive<PlayerState>({
  current: null,
  queue: [],
  queueIdx: -1,
  playing: false,
  loading: false,
  progress: 0,
  duration: 0,
  volume: 0.8,
  rate: 1,
  mode: 'order',     // order | list-loop | single | shuffle
  error: '',
  quality: 'standard',
  crossfadeMs: 0,
  singleSourceHandoff: false,
  gaplessEnabled: true,
  // 播放器扩展面板（不进入导航）
  fullscreen: false,
  queueOpen: false,
  desktopStage: false,
  coverParticles: false,
  spectrumAtmosphere: false,
  queueContinueOffer: false,
  playSource: '',
  eqGains: EQ_BANDS.map(() => 0),
  eqBypass: false,
  replayGainMode: 'off',
  sleepPhase: 'off',
  sleepRemainingMs: 0,
  sleepMinutes: 0,
  sleepLast: 0,
});

const resumePoint = createResumePoint();

export async function restorePlaybackPrefs(): Promise<void> {
  const [quality, volume, rate, crossfade, handoff, gapless, coverParticles, spectrumAtmosphere, rawEqGains, rawEqPreset, rawEqBypass, sleepLast, rawReplayGain] = await Promise.all([
    getPrefString('quality', 'standard'),
    getPrefNumber('playerVolume', 0.8),
    getPrefNumber('playbackRate', 1),
    getPrefNumber(CROSSFADE_PREF_KEY, 0),
    getPrefBool(HANDOFF_PREF_KEY, false),
    getPrefBool(GAPLESS_PREF_KEY, true),
    getPrefBool(COVER_PARTICLES_PREF_KEY, false),
    getPrefBool(SPECTRUM_ATMOSPHERE_PREF_KEY, false),
    getPref('eqGains'),
    getPref('eqPreset'),
    getPref('eqBypass'),
    getPrefNumber(SLEEP_TIMER_PREF_KEY, 0),
    getPrefString(REPLAY_GAIN_PREF_KEY, 'off'),
  ]);
  setQuality(String(quality || 'standard'), false);
  setVolume(Number(volume), false);
  setRate(Number(rate), false);
  setCrossfadeMs(Number(crossfade), false);
  setSingleSourceHandoff(handoff, false);
  setGaplessEnabled(gapless === true, false);
  setCoverParticles(coverParticles, false);
  setSpectrumAtmosphere(spectrumAtmosphere, false);
  const eq = resolveStoredEq(rawEqGains, rawEqPreset, rawEqBypass);
  player.eqGains = eq.gains;
  player.eqBypass = eq.bypass;
  audibleSlots.applyEq(player.eqGains, player.eqBypass);
  // 只恢复「上次选的档位」给菜单预填，定时本身不跨重启续跑。
  player.sleepLast = normalizeSleepPrefValue(sleepLast);
  player.replayGainMode = normalizeReplayGainMode(rawReplayGain);
}

export const hasCurrent: ComputedRef<boolean> = computed(() => !!player.current);
export const currentKey: ComputedRef<string> = computed(() => (player.current ? songKey(player.current) : ''));

/** 正在出声的元素。备用元素只负责把下一首/上一首的字节提前拉进来。 */
let activeEl: HTMLAudioElement | null = null;
let _reqSeq = 0;
/** 元素归属与回收；池大小 = 正在听 + 下一首 + 上一首，多出来的回收再复用。 */
const elements = createElementOwnership({
  createElement: createBoundAudio,
  isPinned: (el) => isPinned(el),
  park: (el) => parkElement(el),
  poolSize: 3,
});

/** 每个元素的交叉增益。实际音量 = 用户音量 × 增益，只在 applyAudibleVolume 落地。 */
const gains = new WeakMap<HTMLAudioElement, number>();
const elByGainId = new Map<string, HTMLAudioElement>();
const idOfEl = new WeakMap<HTMLAudioElement, string>();
let gainSeq = 0;

/** 正在进行的交叉。只保管这一次会话，淡入淡出时钟仍在 xfCtrl。 */
const xfade = createCrossfadeHold<HTMLAudioElement, Song>();
/** 交接进行中：这段时间元素的 pause/play 不是用户操作。 */
const handoffSeal = createHandoffSeal();
/** 冷切 / 换源期间的封印状态（字段语义见 core/coldSwitch 头注）。 */
const coldSwitch = createColdSwitch<HTMLAudioElement>();
/** 即将成为唯一出声源的元素。预热的 pause 不能落在它身上。 */
const opening = createOpeningSlot<HTMLAudioElement>();

interface CrossfadeClock {
  now: number;
  manual?: boolean;
  /** 仅测试注入交叉路径；生产页面不设置。 */
  allowFade?: boolean;
}

function readCrossfadeClock(): CrossfadeClock | null {
  const clock = (globalThis as { __LY_CROSSFADE_CLOCK__?: CrossfadeClock }).__LY_CROSSFADE_CLOCK__;
  if (!clock || typeof clock !== 'object') return null;
  return clock;
}

function playbackUsesCrossfade(): boolean {
  const clock = readCrossfadeClock();
  return !!(clock && clock.allowFade);
}

function elementId(el: HTMLAudioElement): string {
  let id = idOfEl.get(el);
  if (!id) {
    gainSeq += 1;
    id = 'a' + gainSeq;
    idOfEl.set(el, id);
  }
  elByGainId.set(id, el);
  return id;
}

function gainOf(el: HTMLAudioElement): number {
  const g = gains.get(el);
  if (g === undefined) return el === activeEl ? 1 : 0;
  return g;
}

/** 睡眠定时淡出的增益层（1 = 正常，0 = 静音）。不碰用户音量滑杆，也不落盘。 */
let sleepFade = 1;

/** 全文件唯一的 audio.volume 写点。交叉层和交接层只改增益。 */
function applyAudibleVolume(el: HTMLAudioElement | null): void {
  if (!el) return;
  el.volume = audibleVolume(player.volume, gainOf(el)) * sleepFade;
}

/** 隐藏预热与单源交接走 audioPool，经 wire 接进来。 */
const audibleSlots = createAudibleSlots({
  applyOutput: (el, gain) => {
    gains.set(el, gain);
    applyAudibleVolume(el);
  },
});

interface PlayableHit {
  fileUrl?: string;
  error?: string;
  source?: string;
  matchedSong?: { source?: string; id?: string } | null;
  degradedLocal?: boolean;
  fromAltMemory?: boolean;
}

const resolvePlayable = createPlayableResolver({
  invoke: (method, ...args) => (call as (m: string, ...a: unknown[]) => Promise<unknown>)(method, ...args),
  playReferer: platformPlayReferer,
}) as (song: Song, quality: string, options?: { allowToggleSource?: boolean; avoidSource?: string } | null) => Promise<PlayableHit>;

function parkElement(el: HTMLAudioElement | null): void {
  if (!el) return;
  try { el.pause(); } catch { /* 已经停了 */ }
  el.muted = true;
  gains.set(el, 0);
  applyAudibleVolume(el);
}

function remainingMsOf(el: HTMLAudioElement): number | null {
  const dur = el.duration;
  const cur = el.currentTime;
  if (!Number.isFinite(dur) || dur <= 0 || !Number.isFinite(cur)) return null;
  return Math.max(0, (dur - cur) * 1000);
}

interface GaplessSession {
  fromEl: HTMLAudioElement;
  toEl: HTMLAudioElement;
  song: Song;
  index: number;
  swapTimer: ReturnType<typeof setTimeout> | null;
}

/** 正在进行的无缝交接：下一首已在备用元素上静音跑着，等交界点交换出声。 */
let gapless: GaplessSession | null = null;
let gaplessArmTimer: ReturnType<typeof setTimeout> | null = null;

function clearGaplessArm(): void {
  if (gaplessArmTimer) {
    clearTimeout(gaplessArmTimer);
    gaplessArmTimer = null;
  }
}

/** 取消还没落地的无缝交接：定时器清掉，静音跑着的下一首停回原位。 */
function cancelGapless(): void {
  clearGaplessArm();
  const session = gapless;
  if (!session) return;
  gapless = null;
  if (session.swapTimer) clearTimeout(session.swapTimer);
  if (session.toEl !== activeEl) parkElement(session.toEl);
}

function commitGaplessSong(song: Song, index: number, el: HTMLAudioElement): void {
  const row = index >= 0 && index < player.queue.length ? player.queue[index] : null;
  if (row && songKey(row) === songKey(song)) {
    player.queueIdx = index;
    player.current = row;
  } else {
    player.current = song;
  }
  const current = player.current as Song;
  player.progress = el.currentTime || 0;
  if (Number.isFinite(el.duration) && el.duration > 0) player.duration = el.duration;
  else player.duration = (Number(current.duration) || 0) / 1000;
  player.playing = true;
  player.error = '';
  publishNotedSource(current);
  void loadLyricsFor(current);
  addRecent(current);
  output.markOutputDirty();
  output.syncOutputs(true);
}

/** 交界点交换：旧曲归零停住，下一首升到用户音量并成为当前曲。 */
function settleGapless(): void {
  const session = gapless;
  if (!session) return;
  gapless = null;
  clearGaplessArm();
  if (session.swapTimer) {
    clearTimeout(session.swapTimer);
    session.swapTimer = null;
  }
  const { fromEl, toEl, song, index } = session;
  const row = index >= 0 && index < player.queue.length ? player.queue[index] : null;
  if (activeEl !== fromEl || !row || songKey(row) !== songKey(song)) {
    // 队列在交界前改了（例如撤销了「下一首播放」插进来的歌）：不激活已移除的目标。
    if (toEl !== activeEl) parkElement(toEl);
    return;
  }
  parkElement(fromEl);
  activeEl = toEl;
  toEl.muted = false;
  gains.set(toEl, 1);
  applyAudibleVolume(toEl);
  toEl.playbackRate = player.rate;
  ensureEqFor(toEl);
  // 静音预跑期间走掉的开头不能丢：出声前回到起点。
  try {
    if (toEl.currentTime > 0) toEl.currentTime = 0;
  } catch { /* 还没有 metadata，本身就在起点 */ }
  if (toEl.paused) {
    const pending = toEl.play();
    if (pending && typeof pending.catch === 'function') {
      pending.catch((e) => { if (!isBenignPlayError(e)) player.error = t('player.errorResumeFailed'); });
    }
  }
  if (playNextKey && songKey(row) === playNextKey) playNextKey = '';
  player.playing = true;
  commitGaplessSong(song, index, toEl);
  armNeighbors(player.current);
}

interface GaplessTarget {
  song: Song;
  index: number;
  incoming: HTMLAudioElement;
}

/** 现在是否具备无缝自动接下一首的条件；具备则给出目标。 */
function gaplessTarget(el: HTMLAudioElement): GaplessTarget | null {
  if (el !== activeEl || el.paused || el.error) return null;
  const idx = neighborIndex(player.queue.length, player.queueIdx, player.mode, 1);
  const song = idx == null ? null : player.queue[idx];
  const incoming = song ? bufferedElement(song, player.quality) : null;
  const ok = canGaplessAdvance({
    enabled: player.gaplessEnabled,
    handoff: player.singleSourceHandoff || handoffSeal.active,
    crossfade: xfade.active || (player.crossfadeMs > 0 && playbackUsesCrossfade()),
    coldSwitch: coldSwitch.active,
    mode: player.mode,
    sleepPhase: sleepCtl.phase(),
    nextIndex: idx,
    currentIndex: player.queueIdx,
    hasBuffer: !!incoming && incoming !== el && !incoming.error,
  });
  if (!ok || idx == null || !song || !incoming) return null;
  return { song, index: idx, incoming };
}

/** 曲末窗口内提前把下一首静音跑起来，并排在交界点交换出声。 */
function prestartGapless(fromEl: HTMLAudioElement, target: GaplessTarget): void {
  if (gapless) return;
  const { song, index, incoming } = target;
  try {
    if (incoming.currentTime !== 0) incoming.currentTime = 0;
  } catch { /* 还没有 metadata，play() 会从头开始 */ }
  incoming.muted = false;
  gains.set(incoming, 0);
  applyAudibleVolume(incoming);
  incoming.playbackRate = player.rate;
  ensureEqFor(incoming);
  let pending: Promise<void> | null = null;
  try {
    pending = incoming.play();
  } catch {
    parkElement(incoming);
    return;
  }
  const session: GaplessSession = {
    fromEl,
    toEl: incoming,
    song,
    index,
    swapTimer: null,
  };
  gapless = session;
  if (pending && typeof pending.then === 'function') {
    pending.catch(() => {
      if (gapless === session) cancelGapless();
    });
  }
  scheduleGaplessSwap(session);
}

/** 交界交换定时。缓冲卡住导致媒体时间没走到头时按实时余量重排，不截尾音。 */
function scheduleGaplessSwap(session: GaplessSession): void {
  const { fromEl } = session;
  const live = gaplessRemainingMs(fromEl.duration, fromEl.currentTime, player.rate);
  const wait = live == null ? 0 : Math.max(0, live);
  session.swapTimer = setTimeout(() => {
    if (gapless !== session) return;
    session.swapTimer = null;
    if (activeEl !== fromEl || fromEl.ended) {
      settleGapless();
      return;
    }
    const left = gaplessRemainingMs(fromEl.duration, fromEl.currentTime, player.rate);
    if (left != null && left > GAPLESS_SWAP_TOLERANCE_MS) {
      scheduleGaplessSwap(session);
      return;
    }
    settleGapless();
  }, wait);
}

/** 每次 timeupdate 在曲末窗口里规划一次无缝交接（在飞/已排期时不重复）。 */
function maybeArmGapless(el: HTMLAudioElement): void {
  if (gapless || gaplessArmTimer) return;
  const target = gaplessTarget(el);
  if (!target) return;
  const remaining = gaplessRemainingMs(el.duration, el.currentTime, player.rate);
  const plan = planGaplessLead(remaining);
  if (!plan) return;
  if (plan.prestartInMs <= 0) {
    prestartGapless(el, target);
    return;
  }
  gaplessArmTimer = setTimeout(() => {
    gaplessArmTimer = null;
    if (el !== activeEl || el.paused || el.error) return;
    const liveTarget = gaplessTarget(el);
    if (!liveTarget || liveTarget.index !== target.index || liveTarget.incoming !== target.incoming) return;
    const live = gaplessRemainingMs(el.duration, el.currentTime, player.rate);
    if (live == null || live <= 0) return;
    prestartGapless(el, liveTarget);
  }, plan.prestartInMs);
}

function indexOfElement(el: HTMLAudioElement): number {
  const key = elements.keyOf(el);
  if (!key) return -1;
  return player.queue.findIndex((s) => prepKey(s, player.quality) === key);
}

/**
 * 中点才换「正在听的那首」。此前系统媒体键和界面标题都还是出去的歌。
 */
function commitCrossfadeSong(song: Song, index: number, el: HTMLAudioElement | null): void {
  if (index >= 0 && index < player.queue.length) player.queueIdx = index;
  player.current = song;
  player.progress = el ? (el.currentTime || 0) : 0;
  if (el && Number.isFinite(el.duration) && el.duration > 0) player.duration = el.duration;
  else player.duration = (Number(song.duration) || 0) / 1000;
  player.playing = true;
  player.error = '';
  publishNotedSource(song);
  void loadLyricsFor(song);
  addRecent(song);
  output.markOutputDirty();
  output.syncOutputs(true);
  // 按住即将成为当前的这首，避免预取表把它当成「不再是邻居」拆掉。
  armNeighbors(song);
}

function handoffPrimary(id: string): void {
  const session = xfade.current;
  if (!session) return;
  const el = elByGainId.get(id) || session.toEl;
  activeEl = el;
  el.muted = false;
  gains.set(el, 1);
  applyAudibleVolume(el);
  el.playbackRate = player.rate;
  if (xfade.markMetaSwapped()) {
    commitCrossfadeSong(session.toSong, session.toIndex, el);
  }
  player.playing = !el.paused;
  player.progress = el.currentTime || 0;
  if (Number.isFinite(el.duration) && el.duration > 0) player.duration = el.duration;
}

function releaseFaded(id: string): void {
  const session = xfade.take();
  const el = elByGainId.get(id);
  if (el && el !== activeEl) parkElement(el);
  armNeighbors(null);
  // 进来的歌比交叉更短，淡完时已经 ended，不会再发一次。
  if (session && session.toEl.ended) next(true);
}

/**
 * 立刻收掉重叠。keep 是还要继续出声的那一路；none 是两路都停。
 * 中点之前留下出去的歌，中点之后留下已经报给系统的那首。
 */
function collapseCrossfade(keep: 'from' | 'to' | 'none', opts: { pause?: boolean } = {}): void {
  const session = xfade.take();
  if (!session) return;
  try { xfCtrl.abort('collapse'); } catch { /* 编排器不在交叉中 */ }
  const keepEl = keep === 'to' ? session.toEl : keep === 'from' ? session.fromEl : null;
  for (const el of [session.fromEl, session.toEl]) {
    if (el && el !== keepEl) parkElement(el);
  }
  if (!keepEl) {
    player.playing = false;
    return;
  }
  keepEl.muted = false;
  gains.set(keepEl, 1);
  applyAudibleVolume(keepEl);
  keepEl.playbackRate = player.rate;
  activeEl = keepEl;
  if (keep === 'to' && !session.metaSwapped) {
    commitCrossfadeSong(session.toSong, session.toIndex, keepEl);
  } else if (keep === 'from') {
    const idx = session.fromIndex >= 0 ? session.fromIndex : indexOfElement(session.fromEl);
    if (session.metaSwapped && session.fromSong) {
      player.current = session.fromSong;
      if (idx >= 0) player.queueIdx = idx;
      player.progress = keepEl.currentTime || 0;
      output.markOutputDirty();
      output.syncOutputs(true);
    } else if (idx >= 0) {
      player.queueIdx = idx;
    }
  }
  if (opts.pause) {
    try { keepEl.pause(); } catch { /* 已经停了 */ }
    player.playing = false;
    return;
  }
  if (keepEl.paused) {
    const pending = keepEl.play();
    if (pending && typeof pending.catch === 'function') {
      pending.catch((e) => { if (!isBenignPlayError(e)) player.error = t('player.errorResumeFailed'); });
    }
  }
  player.playing = true;
}

const xfCtrl = createCrossfadeController({
  now: () => {
    const clock = readCrossfadeClock();
    if (clock && Number.isFinite(clock.now)) return clock.now;
    return typeof performance !== 'undefined' ? performance.now() : Date.now();
  },
  setGain: (id: string, g: number) => {
    const el = elByGainId.get(id);
    if (!el) return;
    gains.set(el, g);
    applyAudibleVolume(el);
  },
  onMetadataSwap: () => {
    const session = xfade.current;
    if (!session || !xfade.markMetaSwapped()) return;
    commitCrossfadeSong(session.toSong, session.toIndex, session.toEl);
  },
  onPrimaryChange: (id: string) => { handoffPrimary(id); },
  onRelease: (id: string) => { releaseFaded(id); },
});

function installCrossfadeClock(): void {
  const clock = readCrossfadeClock();
  if (clock && clock.manual) {
    xfCtrl.setTick(() => 0);
    return;
  }
  const raf = globalThis.requestAnimationFrame;
  const caf = globalThis.cancelAnimationFrame;
  if (typeof raf === 'function' && typeof caf === 'function') {
    xfCtrl.setTick((step: () => void) => {
      const handle = raf(() => { step(); });
      return { cancel: () => caf(handle) };
    });
  }
}
installCrossfadeClock();

/** 测试用手动时钟推进一帧。生产走 requestAnimationFrame，不会来调它。 */
export function pumpCrossfade(nowMs?: number): void {
  const clock = readCrossfadeClock();
  if (clock && Number.isFinite(nowMs)) clock.now = Number(nowMs);
  xfCtrl.step(Number.isFinite(nowMs) ? Number(nowMs) : undefined);
}

interface SleepClock {
  now?: number;
}

function readSleepClock(): SleepClock | null {
  const clock = (globalThis as { __LY_SLEEP_CLOCK__?: SleepClock }).__LY_SLEEP_CLOCK__;
  if (!clock || typeof clock !== 'object') return null;
  return clock;
}

function sleepNow(): number {
  const clock = readSleepClock();
  if (clock && Number.isFinite(clock.now)) return clock.now as number;
  return Date.now();
}

/** 定时到点：把正在出声的那一路停下（交叉途中收掉另一路），界面同步回暂停态。 */
function stopForSleep(): void {
  // 切歌 / 换源还在取流时到点：作废这次请求，免得它晚到后把刚停掉的播放又拉起来。
  cancelPendingPlay();
  const fading = xfade.keepSide();
  if (fading) {
    collapseCrossfade(fading, { pause: true });
  } else if (activeEl && !activeEl.paused) {
    try { activeEl.pause(); } catch { /* 已经停了 */ }
  }
  player.playing = false;
  output.syncOutputs(true);
  toast.info(t('player.sleepStopped'));
}

const sleepCtl = createSleepTimer({
  now: sleepNow,
  isPlaying: () => player.playing,
  setFade: (gain) => {
    sleepFade = gain;
    if (activeEl) applyAudibleVolume(activeEl);
    if (xfade.current) {
      applyAudibleVolume(xfade.current.fromEl);
      applyAudibleVolume(xfade.current.toEl);
    }
  },
  onStop: () => { stopForSleep(); },
});

let sleepTicker: ReturnType<typeof setInterval> | null = null;

function syncSleepState(): void {
  const phase = sleepCtl.phase();
  player.sleepPhase = phase;
  player.sleepRemainingMs = sleepCtl.remainingMs();
  const ticking = phase === 'counting' || phase === 'fading';
  if (ticking && sleepTicker === null) {
    sleepTicker = setInterval(sleepTick, SLEEP_TICK_MS);
  } else if (!ticking && sleepTicker !== null) {
    clearInterval(sleepTicker);
    sleepTicker = null;
  }
}

function sleepTick(): void {
  sleepCtl.tick();
  syncSleepState();
}

/** 测试用：把时钟拨到 nowMs 并推进一拍。生产走 setInterval，不会来调它。 */
export function pumpSleepTimer(nowMs?: number): void {
  const clock = readSleepClock();
  if (clock && Number.isFinite(nowMs)) clock.now = Number(nowMs);
  sleepTick();
}

/** 设定分钟倒计时（1..720）。传 0 等于取消。 */
export function armSleepTimer(minutes: number): number {
  cancelGapless();
  const m = sleepCtl.armMinutes(minutes);
  if (m > 0) {
    player.sleepMinutes = m;
    player.sleepLast = m;
    void setPref(SLEEP_TIMER_PREF_KEY, m);
    toast.info(t('player.sleepArmed', { time: formatSleepRemaining(m * 60_000) }));
  } else {
    toast.info(t('player.sleepCancelled'));
  }
  syncSleepState();
  return m;
}

/** 「播完当前曲」：等当前曲 ended 时停下，期间不自动切下一首。 */
export function armSleepEndOfTrack(): void {
  cancelGapless();
  sleepCtl.armEnd();
  player.sleepLast = SLEEP_END;
  void setPref(SLEEP_TIMER_PREF_KEY, SLEEP_END);
  toast.info(t('player.sleepArmedEnd'));
  syncSleepState();
}

export function cancelSleepTimer(silent = false): void {
  const wasActive = sleepCtl.phase() !== 'off';
  sleepCtl.cancel();
  syncSleepState();
  if (wasActive && !silent) toast.info(t('player.sleepCancelled'));
}

function createBoundAudio(): HTMLAudioElement {
  const a = new Audio();
  audibleSlots.attach(elementId(a), a);
  a.preload = 'auto';
  a.muted = true;
  gains.set(a, 0);
  applyAudibleVolume(a);
  a.playbackRate = player.rate;
  // 备用元素也会 play/pause（用来逼 Chromium 真的去缓冲）。
  // 不是当前元素的事件一律丢掉，否则预热会把界面打成「已暂停」。
  a.addEventListener('timeupdate', () => {
    if (handoffSeal.active) return;
    // 中点之后进度跟进来的那首，哪怕主元素还没交过去。
    if (xfade.current && xfade.current.metaSwapped && a === xfade.current.toEl) {
      player.progress = a.currentTime || 0;
      if (Number.isFinite(a.duration) && a.duration > 0) player.duration = a.duration;
      output.syncOutputs();
      return;
    }
    if (a !== activeEl) return;
    // 切歌失败时 current 已换成新歌，元素仍是上一首。进度不能再跟那首走。
    const owned = elements.keyOf(a);
    const curKey = player.current ? prepKey(player.current, player.quality) : null;
    if (owned !== curKey) return;
    player.progress = a.currentTime || 0;
    if (Number.isFinite(a.duration) && a.duration > 0) player.duration = a.duration;
    output.syncOutputs();
    maybeAutoCrossfade(a);
    maybeArmGapless(a);
  });
  a.addEventListener('play', () => {
    if (handoffSeal.active) return;
    if (xfade.current && a === xfade.current.fromEl) return;
    if (a !== activeEl) return;
    player.playing = true;
    output.syncOutputs(true);
  });
  a.addEventListener('pause', () => {
    if (handoffSeal.active) return;
    // 出去的歌播到结尾会先 pause 再 ended。交叉还没完时这不是用户暂停。
    if (xfade.current && (a === xfade.current.fromEl || a === xfade.current.toEl)) return;
    if (a !== activeEl) return;
    // 用户暂停 / 元素被按停：还没到交界点的无缝交接作废。
    // 自然播完时 Chromium 会先发 pause 再发 ended——那一次要留给 ended 交换。
    if (gapless && gapless.fromEl === a) {
      const naturalEnd = a.ended
        || (Number.isFinite(a.duration) && a.duration > 0 && a.currentTime >= a.duration - 0.02);
      if (naturalEnd) return;
      cancelGapless();
    }
    player.playing = false;
    output.syncOutputs(true);
  });
  a.addEventListener('ended', () => {
    if (handoffSeal.active) return;
    // 无缝交接已经在曲末静音跑起下一首：直接在交界点交换，不再走冷切/硬切。
    if (gapless && a === gapless.fromEl) {
      settleGapless();
      return;
    }
    // 冷切 / 换源还在等新流：当前曲播完也不往前跳，等这次请求收口。
    if (coldSwitch.active && a === activeEl) {
      coldSwitch.noteActiveEnded();
      return;
    }
    if (xfade.current && (a === xfade.current.fromEl || a === xfade.current.toEl)) return;
    if (a !== activeEl) return;
    // 播完当前曲定时：停在曲末，不再自动续下一首。
    if (sleepCtl.onTrackEnded()) {
      syncSleepState();
      return;
    }
    next(true);
  });
  a.addEventListener('error', () => {
    if (handoffSeal.active) return;
    if (gapless && a === gapless.toEl) {
      // 下一首静音预热时失败：取消这次无缝，到曲末照常走硬切兜底。
      cancelGapless();
      return;
    }
    if (gapless && a === gapless.fromEl) cancelGapless();
    if (xfade.current && a === xfade.current.toEl) {
      const song = xfade.current.toSong;
      const index = xfade.current.toIndex;
      collapseCrossfade('from');
      void playSong(song, { index, forceHard: true });
      return;
    }
    // 冷切歌挂在备用元素上的失败由 playPreparedOrCold 收口，不把正在听的那首打成失败。
    if (coldSwitch.active && a !== activeEl) return;
    if (a !== activeEl) return;
    // 删掉当前曲后摘了地址的元素，不算播放失败。
    if (!a.src) return;
    player.error = t('toast.playFailed', { msg: t('player.sourceUnreachable') });
    player.playing = false;
  });
  a.addEventListener('seeked', () => {
    if (a !== activeEl) return;
    // 手动拖动进度后按新位置重新规划，旧的预排时间点作废。
    cancelGapless();
  });
  output.bindMediaHandlers();
  return a;
}

function ensureActive(): HTMLAudioElement {
  if (!activeEl) activeEl = createBoundAudio();
  return activeEl;
}



/**
 * 不能被预取表回收的元素：正在听的、正在打开的、交叉的两路。
 * 打开中的元素被拿去预热别的歌，挂起的 play() 会被打断，这次点击就白点了。
 */
function isPinned(el: HTMLAudioElement): boolean {
  if (el === activeEl || opening.isOpening(el)) return true;
  if (gapless && (el === gapless.fromEl || el === gapless.toEl)) return true;
  const session = xfade.current;
  return !!(session && (el === session.fromEl || el === session.toEl));
}


/**
 * Chromium 把 preload=auto 当提示，经常要点了 play 才真正拉字节。
 * 备用元素静音 play 再立刻 pause：缓冲留下来，当前这首不会被盖掉。
 */
function prime(el: HTMLAudioElement): void {
  if (el === activeEl) return;
  audibleSlots.hiddenWarmup(elementId(el), undefined, {
    stayHidden: () => el !== activeEl && !opening.isOpening(el)
      && !(xfade.current && el === xfade.current.toEl)
      && !(gapless && el === gapless.toEl),
  });
}

function attachUrl(el: HTMLAudioElement, key: string | null, fileUrl: string, primeIt: boolean): void {
  if (key) elements.bindOwner(el, key);
  else elements.unbindOwner(el);
  if (elements.urlOf(el) === fileUrl && el.src) return;
  elements.setUrl(el, fileUrl);
  const warming = primeIt && el !== activeEl;
  if (warming) {
    el.muted = true;
    gains.set(el, 0);
    applyAudibleVolume(el);
  } else if (el === activeEl) {
    el.muted = false;
    if (gains.get(el) === undefined) gains.set(el, 1);
    applyAudibleVolume(el);
  }
  el.preload = 'auto';
  // EQ 走 Web Audio：跨源的流代理必须带 CORS 加载，否则 MediaElementSource 输出静音。
  // 本地 file:// 不设 crossOrigin（Chromium 会把带 CORS 的 file:// 请求直接拦掉）。
  if (/^lanyue-stream:/i.test(fileUrl)) el.crossOrigin = 'anonymous';
  else if (el.getAttribute && el.getAttribute('crossorigin') !== null) el.removeAttribute('crossorigin');
  el.src = fileUrl;
  try { el.load(); } catch { /* 个别环境对尚未就绪的元素 load 会抛 */ }
  if (warming) prime(el);
}

function bufferedElement(song: Song, quality: string): HTMLAudioElement | null {
  const key = prepKey(song, quality);
  if (!key) return null;
  const el = elements.ownerOf(key);
  if (!el || !el.src || el.error) return null;
  if (!elements.urlOf(el)) return null;
  return el;
}

async function activate(el: HTMLAudioElement, restart: boolean, song: Song | null = player.current): Promise<void> {
  if (xfade.active) collapseCrossfade('none');
  const prev = activeEl;
  activeEl = el;
  if (prev && prev !== el) parkElement(prev);
  if (restart) {
    try {
      if (el.currentTime !== 0) el.currentTime = 0;
    } catch { /* 还没有 metadata，play() 会从头开始 */ }
  }
  el.muted = false;
  gains.set(el, 1);
  applyAudibleVolume(el);
  el.playbackRate = player.rate;
  ensureEqFor(el);
  applyReplayGainFor(el, song);
  if (Number.isFinite(el.duration) && el.duration > 0) player.duration = el.duration;
  player.playing = true;
  await el.play();
  applyReplayGainFor(el, gainSongOf(el, song));
}

/**
 * 作废还在飞的取流 / 冷切。封印和加载态在这里一起解开：
 * 过期请求的 finally 看到序号不符不会再清它们，留给它们就会一直卡着。
 */
function cancelPendingPlay(): void {
  _reqSeq += 1;
  coldSwitch.clear();
  cancelGapless();
  player.loading = false;
}

/** 界面打成「没在播」时，正在出声的元素也要停下，不能只改标志。 */
function markStopped(): void {
  cancelGapless();
  const el = activeEl;
  if (el && !el.paused) {
    try { el.pause(); } catch { /* 已经停了 */ }
  }
  player.playing = false;
}

/** 冷切已经把备用元素换成主元素，但目标歌不在队列里了：丢掉这一路，回到原来那首。 */
function restoreHeldAudio(): void {
  const spare = activeEl;
  const prev = coldSwitch.takeHeldElement();
  if (spare && prev && spare !== prev) {
    activeEl = prev;
    elements.recycleElement(spare);
  }
  if (!prev || !prev.src || prev.error || prev.ended) {
    markStopped();
    return;
  }
  prev.muted = false;
  gains.set(prev, 1);
  applyAudibleVolume(prev);
  if (prev.paused) {
    const pending = prev.play();
    if (pending && typeof pending.catch === 'function') {
      pending.catch((e) => { if (!isBenignPlayError(e)) player.error = t('player.errorResumeFailed'); });
    }
  }
  player.playing = true;
  player.progress = prev.currentTime || 0;
  if (Number.isFinite(prev.duration) && prev.duration > 0) player.duration = prev.duration;
}

/** 出声元素的键跟当前音质对齐，进度时钟才认得出正在听的这首。 */
function adoptCurrentQuality(el: HTMLAudioElement, song: Song): void {
  const want = prepKey(song, player.quality);
  if (!want) return;
  const owned = elements.keyOf(el);
  if (owned === want) return;
  const noted = owned ? sourceByKey.get(owned) : undefined;
  elements.bindOwner(el, want);
  if (noted && !sourceByKey.get(want)) sourceByKey.set(want, noted);
}

function locateSong(song: Song, hint: number): number {
  if (
    hint >= 0
    && hint < player.queue.length
    && songKey(player.queue[hint]) === songKey(song)
  ) return hint;
  return player.queue.findIndex((row) => songKey(row) === songKey(song));
}

function beginHandoff(
  fromEl: HTMLAudioElement,
  toEl: HTMLAudioElement,
  song: Song,
  index: number,
): boolean {
  opening.begin(toEl);
  handoffSeal.begin();
  try {
    ensureEqFor(toEl);
    applyReplayGainFor(toEl, song);
    const result = audibleSlots.handoff(elementId(fromEl), elementId(toEl), {
      prepare: (el) => {
        el.playbackRate = player.rate;
        try {
          if (el.currentTime !== 0) el.currentTime = 0;
        } catch { /* 还没有 metadata，play() 会从头开始 */ }
      },
    });
    if (!result.ok) return false;
    cancelPendingPlay();
    activeEl = toEl;
    commitCrossfadeSong(song, index, toEl);
    const pending = result.play;
    if (pending && typeof pending.then === 'function') {
      pending.catch((e: unknown) => {
        if (activeEl !== toEl) return;
        if (isBenignPlayError(e)) return;
        void playSong(song, { index, forceHard: true });
      });
    }
    return true;
  } finally {
    opening.settle(toEl);
    handoffSeal.end();
  }
}

/** 预取键 → 这次解析实际出声的平台。预取时只记账，成为当前曲才写上播放条。 */
const sourceByKey = new Map<string, string>();

function rememberMatched(song: Song, matched: { source?: unknown; id?: unknown } | null | undefined): void {
  if (!matched || matched.source == null || matched.id == null) return;
  if (String(matched.source).trim() === '' || String(matched.id).trim() === '') return;
  const alt = { source: String(matched.source), id: String(matched.id) };
  // song 往往是 normalizeSong 出来的副本：队列里那一份也要写上，并立刻落盘，
  // 否则下一首 / 重启后仍先打已经失败的源。记忆没变时不重复落盘。
  const key = songKey(song);
  const held = player.queue.find((row) => songKey(row) === key);
  const prev = held ? (held._altSource as { source?: unknown; id?: unknown } | undefined) : undefined;
  const same = !!(prev && String(prev.source) === alt.source && String(prev.id) === alt.id);
  if (applyAltSourceToQueue(player.queue, song, alt) && !same) void persistQueue();
}

function notePlaySource(
  song: Song,
  resolved: { source?: string; fileUrl?: string; degradedLocal?: boolean; error?: string; matchedSong?: { source?: unknown; id?: unknown } | null } | null,
  publish: boolean,
): void {
  const id = playingSourceId(song, resolved);
  const key = prepKey(song, player.quality);
  if (key && id) sourceByKey.set(key, id);
  if (resolved) rememberMatched(song, resolved.matchedSong);
  if (publish && id) player.playSource = id;
}

function publishNotedSource(song: Song): void {
  const key = prepKey(song, player.quality);
  const noted = key ? sourceByKey.get(key) : '';
  player.playSource = noted || playingSourceId(song, song.filePath ? { fileUrl: 'file:' } : null);
}

const prep = createSkipPrep({
  resolve: async (song, quality) => {
    const resolved = await resolvePlayable(song as Song, quality);
    if ('fileUrl' in resolved && resolved.fileUrl) {
      notePlaySource(song as Song, resolved, false);
      return { fileUrl: resolved.fileUrl };
    }
    return null;
  },
  onReady: ({ key, fileUrl }) => {
    attachUrl(elements.elementFor(key), key, fileUrl, true);
  },
  onDrop: (key) => elements.releaseElement(key),
});

function armNeighbors(hold: Song | null): void {
  prep.arm({
    queue: player.queue,
    index: player.queueIdx,
    mode: player.mode,
    quality: player.quality,
    holdKey: hold ? prepKey(hold, player.quality) : null,
    skipResolve: (song, quality) => !!bufferedElement(song as Song, quality),
  });
  warmUpcomingMedia();
}

const heldCovers: { src: string }[] = [];
const coverWarmer = createCoverWarmer((url) => {
  const Img = (globalThis as { Image?: new () => { src: string } }).Image;
  if (typeof Img !== 'function') return;
  const img = new Img();
  img.src = url;
  heldCovers.push(img);
  if (heldCovers.length > 12) heldCovers.shift();
});

function warmUpcomingMedia(): void {
  const indexes = upcomingIndexes(player.queue.length, player.queueIdx, player.mode, 3);
  const songs = indexes.map((i) => player.queue[i]).filter((s): s is Song => !!s);
  coverWarmer.warm(songs.map((s) => String(s.cover || '')));
  for (const song of songs) void prefetchLyrics(song);
}

const outputLate: OutputSyncDeps = {
  next: (auto) => next(auto),
  prev: () => prev(),
  togglePlay: () => togglePlay(),
  seekTo: (seconds) => seekTo(seconds),
  syncSpectrumFeed: () => syncSpectrumFeed(),
};

const output = createOutputSync(player, outputLate);

export function forceSyncOutputs(): void {
  output.forceSyncOutputs();
}

export function setDesktopStage(on: boolean): void {
  output.setDesktopStage(on);
}

export function openDesktopLyricWindow(): void {
  output.openDesktopLyricWindow();
}

export function initOutputSync(): void {
  output.initOutputSync();
}

const scrobbleTracker = createScrobbleTracker();

function scrobbleTrackOf(): ScrobbleTrack | null {
  const cur = player.current;
  if (!cur) return null;
  const durationSec = player.duration > 0 ? player.duration : (Number(cur.duration) || 0) / 1000;
  return {
    key: songKey(cur),
    title: cur.title || '',
    artist: cur.artist || '',
    album: cur.album || '',
    durationSec,
  };
}

// 听歌记录：只把当前曲目 / 播放态 / 进度喂给纯判据，动作交给主进程出网。
watch(
  () => [
    player.current ? songKey(player.current) : '',
    player.playing ? 1 : 0,
    Math.floor(Number(player.progress) || 0),
  ],
  () => {
    const actions = scrobbleTracker.observe({
      track: scrobbleTrackOf(),
      playing: player.playing,
      progress: player.progress,
      nowMs: Date.now(),
    });
    for (const action of actions) void callSafe('scrobbleTrack', [action], null);
  },
);

output.installWatches({
  onPlaying: () => {
    syncSpectrumFeed();
    if (player.playing && player.spectrumAtmosphere) primeSoundingAnalyser();
  },
  onCoverParticles: () => {},
  onSpectrum: () => syncSpectrumFeed(),
});

/** 设置队列与当前项，不开始播放。已经在播时顺手预取新的邻居。 */
export function setQueue(list: unknown, index = 0): void {
  playNextKey = '';
  cancelGapless();
  player.queue = (Array.isArray(list) ? list : []).map(normalizeSong).filter((s): s is Song => s !== null);
  player.queueIdx = Math.max(0, Math.min(index, player.queue.length - 1));
  if (activeEl && activeEl.src) armNeighbors(player.queue[player.queueIdx] || null);
}

/**
 * 播放列表中的某一首。list 省略时用当前队列。
 */
export async function playFromList(list: unknown, index = 0): Promise<void> {
  if (!Array.isArray(list)) {
    const song = player.queue[player.queueIdx];
    if (!song) return;
    await playSong(song, { index: player.queueIdx });
    return;
  }
  const nextQueue = list.map(normalizeSong).filter((s): s is Song => s !== null);
  if (!nextQueue.length) {
    setQueue(nextQueue, 0);
    return;
  }
  const idx = Math.max(0, Math.min(index, nextQueue.length - 1));
  const song = nextQueue[idx];
  // 正在听的还占着元素：等冷切成功再换整列。失败就恢复原来的队列和下标。
  if (shouldHoldCurrentAudio() && !bufferedElement(song, player.quality)) {
    await playSong(song, { index: idx, queueOnSuccess: nextQueue });
    return;
  }
  setQueue(nextQueue, idx);
  await playSong(song, { index: idx });
}

function beginCrossfade(
  fromEl: HTMLAudioElement,
  toEl: HTMLAudioElement,
  song: Song,
  index: number,
  fadeOutMs: number,
  fadeInMs: number,
): void {
  // 丢掉还在飞的冷取流，免得它在交叉中途把主元素换掉。
  cancelPendingPlay();
  const fromId = elementId(fromEl);
  const toId = elementId(toEl);
  xfade.start({
    fromEl,
    toEl,
    toSong: song,
    toIndex: index,
    fromSong: player.current,
    fromIndex: indexOfElement(fromEl),
  });
  toEl.muted = false;
  toEl.playbackRate = player.rate;
  try {
    if (toEl.currentTime !== 0) toEl.currentTime = 0;
  } catch { /* 还没有 metadata，play() 会从头开始 */ }
  gains.set(toEl, 0);
  applyAudibleVolume(toEl);
  ensureEqFor(toEl);
  applyReplayGainFor(toEl, song);
  const pending = toEl.play();
  if (pending && typeof pending.then === 'function') {
    pending.catch((e) => {
      if (!xfade.current || xfade.current.toEl !== toEl) return;
      if (isBenignPlayError(e)) return;
      collapseCrossfade('from');
      void playSong(song, { index, forceHard: true });
    });
  }
  xfCtrl.start({
    fromId,
    toId,
    fadeOutMs,
    fadeInMs,
    preloadOk: true,
  });
}

/** 手动切歌：备用元素已经热好才考虑无缝。交接优先于重叠；否则硬切。 */
function tryBeginCrossfade(song: Song, index: number): boolean {
  const fromEl = activeEl;
  if (!fromEl || !fromEl.src || fromEl.error || fromEl.paused) return false;
  const incoming = bufferedElement(song, player.quality);
  if (!incoming || incoming === fromEl || incoming.error) return false;
  const remainingMs = remainingMsOf(fromEl);
  if (player.singleSourceHandoff) {
    const decision = decideTrackTransition({
      handoff: true,
      fadeMs: player.crossfadeMs,
      preloadOk: true,
      remainingMs,
      sameStream: false,
      predictable: player.mode !== 'shuffle',
      trigger: 'manual',
    });
    if (decision.mode !== 'handoff') return false;
    return beginHandoff(fromEl, incoming, song, index);
  }
  if (!playbackUsesCrossfade()) return false;
  const decision = decideCrossfade({
    fadeMs: player.crossfadeMs,
    enabled: player.crossfadeMs > 0,
    preloadOk: true,
    remainingMs,
    sameStream: false,
    predictable: player.mode !== 'shuffle',
    trigger: 'manual',
  });
  if (decision.mode !== 'none') return false;
  beginCrossfade(fromEl, incoming, song, index, decision.fadeOutMs, decision.fadeInMs);
  return true;
}

/**
 * 自动连播只在测试显式注入 allowFade 时提前交叉。生产等 ended 硬切；
 * 单源交接仍由独立偏好控制。
 */
function maybeAutoCrossfade(el: HTMLAudioElement): void {
  // 冷切 / 换源还在等新流：当前曲临近结尾也不自动交给下一首，否则用户点的那首会被作废。
  if (coldSwitch.active) return;
  // 「播完当前曲」定时：不让自动交接抢在 ended 之前把下一首接上，得让当前曲走到 ended 才停。
  if (sleepCtl.phase() === 'ending') return;
  if (handoffSeal.active || xfade.active || el !== activeEl || el.paused) return;
  if (player.mode === 'shuffle' || player.mode === 'single') return;
  if (!player.singleSourceHandoff && !(player.crossfadeMs > 0)) return;
  const idx = neighborIndex(player.queue.length, player.queueIdx, player.mode, 1);
  if (idx == null) return;
  const song = player.queue[idx];
  if (!song) return;
  const incoming = bufferedElement(song, player.quality);
  if (!incoming || incoming === el || incoming.error) return;
  const remainingMs = remainingMsOf(el);
  if (player.singleSourceHandoff) {
    const decision = decideTrackTransition({
      handoff: true,
      fadeMs: player.crossfadeMs,
      preloadOk: true,
      remainingMs,
      sameStream: false,
      predictable: true,
      trigger: 'auto',
    });
    if (decision.mode !== 'handoff') return;
    beginHandoff(el, incoming, song, idx);
    return;
  }
  if (!playbackUsesCrossfade()) return;
  const decision = decideCrossfade({
    fadeMs: player.crossfadeMs,
    enabled: true,
    preloadOk: true,
    remainingMs,
    sameStream: false,
    predictable: true,
    trigger: 'auto',
  });
  if (decision.mode !== 'none') return;
  beginCrossfade(el, incoming, song, idx, decision.fadeOutMs, decision.fadeInMs);
}

interface PlaySongRequest {
  index?: number;
  forceHard?: boolean;
  /** 播放条一键换源：正在听的平台 id，交给现有智能取流跳过它。 */
  avoidSource?: string;
  /** 冷切成功后才换成这份队列。失败则队列和高亮都留在原来那首。 */
  queueOnSuccess?: Song[] | null;
}

/**
 * 当前这首还在出声（或暂停但 src 仍在），冷切歌时标题 / 进度先不动。
 * 已经 ended 的元素可以复用，不算「占着」。
 */
function shouldHoldCurrentAudio(): boolean {
  return !!(activeEl && activeEl.src && !activeEl.error && !activeEl.ended);
}

/**
 * 播放单曲（不改变队列；调用方通常先 setQueue）。
 * 邻居已在备用元素上时走交叉，当前曲和媒体键标题留到交叉中点再换。
 * 邻居还没预热好时：新流挂到备用元素，play() 成功后再换标题；失败则声音与标题都留在当前这首。
 */
export async function playSong(song: unknown, request: PlaySongRequest = {}): Promise<void> {
  const s = normalizeSong(song);
  if (!s) return;
  cancelGapless();
  // 任何一次新的起播（手动点队列、上一首、点播）都会让旧的「下一首播放」指定失效；
  // next() 消费 override 时已提前清空，换源（switching）不算新起播。
  const switchingSource = typeof request.avoidSource === 'string' && request.avoidSource.length > 0;
  if (!switchingSource) playNextKey = '';
  player.queueContinueOffer = false;
  const avoid = typeof request.avoidSource === 'string' ? request.avoidSource : '';
  const switching = avoid.length > 0;
  const sameSong = !!(player.current && songKey(player.current) === songKey(s));
  if (xfade.active) collapseCrossfade('none');
  const index = Number.isInteger(request.index) ? Number(request.index) : player.queueIdx;
  if (!switching && !request.forceHard && tryBeginCrossfade(s, index)) return;

  // 邻居已经在备用元素上：硬切是瞬时的，标题立刻换（和关交叉时的旧行为一致）。
  // 只有还要冷取流时，才把标题 / 进度留在当前这首，等备用元素 play() 成功再换。
  const holdCurrent =
    !switching
    && shouldHoldCurrentAudio()
    && !bufferedElement(s, player.quality);
  const queued = Array.isArray(request.queueOnSuccess) ? request.queueOnSuccess : null;
  const reqId = ++_reqSeq;
  player.error = '';
  player.loading = true;

  if (!holdCurrent) {
    if (queued) player.queue = queued;
    player.queueIdx = index;
    player.current = s;
    if (!switching) {
      // 重启后续播的那首：出声前进度先停在记住的那一秒，失败或中途退出时落盘的也是它。
      player.progress = resumePoint.peek(songKey(s));
      player.duration = (Number(s.duration) || 0) / 1000;
      publishNotedSource(s);
    }
    // 歌词异步加载：不阻塞出声。同一首只换源时不重载歌词，免得打断演出。
    if (!(switching && sameSong)) void loadLyricsFor(s);
  }

  // 起播时目标确实在队列里，途中被删 / 拖走才需要退回原曲；队列外直接点播的歌没有这层约束。
  let targetInQueue = false;
  if (holdCurrent) {
    const row = index >= 0 && index < player.queue.length ? player.queue[index] : null;
    if (row && songKey(row) === songKey(s)) {
      targetInQueue = true;
      coldSwitch.begin({ heldEl: activeEl, pendingIndex: index, pendingKey: songKey(s) });
    } else {
      coldSwitch.begin({ heldEl: activeEl });
    }
  } else {
    coldSwitch.resetPending();
    // 换源等待期间也封住当前元素的 ended，免得播完自动下一首把这次换源作废。
    if (switching && activeEl && activeEl.src) {
      coldSwitch.begin({ sawEnded: !!activeEl.ended });
    }
  }
  try {
    // hold 住即将播放的这首，避免「索引已经挪过去」把正在飞的预取拆掉。
    // 冷切歌占着当前这首时先不动邻居表，成功后再按新索引预热。
    if (!switching && !holdCurrent) armNeighbors(s);
    const played = await playPreparedOrCold(s, reqId, avoid, { holdCurrent });
    if (reqId !== _reqSeq) return;
    if (played) {
      const prevQueue = player.queue;
      const prevIdx = player.queueIdx;
      const prevCurrent = player.current;
      if (queued && holdCurrent) player.queue = queued;
      if (holdCurrent) {
        if (queued || targetInQueue) {
          const found = locateSong(s, index);
          if (found < 0) {
            player.queue = prevQueue;
            player.queueIdx = prevIdx;
            player.current = prevCurrent;
            restoreHeldAudio();
            return;
          }
          player.queueIdx = found;
          player.current = player.queue[found];
        } else {
          // 队列外的歌（搜索页直接点播等）：与旧行为一致，直接切过去。
          player.queueIdx = index;
          player.current = s;
        }
        player.progress = activeEl ? (activeEl.currentTime || 0) : 0;
        if (activeEl && Number.isFinite(activeEl.duration) && activeEl.duration > 0) {
          player.duration = activeEl.duration;
        } else {
          player.duration = (Number(s.duration) || 0) / 1000;
        }
        publishNotedSource(s);
        void loadLyricsFor(s);
      }
      if (activeEl) adoptCurrentQuality(activeEl, s);
      const jumped = resumePoint.take(songKey(s));
      if (jumped > 0 && activeEl) {
        try { activeEl.currentTime = jumped; } catch { /* metadata 未到时，进度数字先停在这一秒 */ }
        player.progress = jumped;
      }
      addRecent(s);
      if (switching) prep.invalidate();
      armNeighbors(null);
    } else if (switching && activeEl && activeEl.src) {
      // 换源失败：原来的那路还在。等待期间已经 ended 就停在当前曲，不再往前跳。
      if (coldSwitch.sawEnded || activeEl.ended) markStopped();
      else player.playing = !activeEl.paused;
    } else if (holdCurrent) {
      // 取流 / 备用元素 play 失败：标题、进度、声音都留在当前这首。
      player.playing = !!(activeEl && !activeEl.paused);
    } else {
      if (activeEl) activeEl.pause();
      player.playing = false;
      player.progress = resumePoint.peek(songKey(s));
    }
  } catch (e) {
    if (reqId === _reqSeq && !isBenignPlayError(e)) {
      if (holdCurrent) {
        player.playing = !!(activeEl && !activeEl.paused);
      } else if (!(switching && activeEl && activeEl.src)) {
        player.playing = false;
      }
      player.error = errorMessage(e) || (s.filePath ? t('player.errorLocalFile') : t('player.errorUnexpected'));
    }
  } finally {
    if (reqId === _reqSeq) {
      coldSwitch.clear();
      player.loading = false;
    }
  }
}

/** 播放条一键换到其他可用源。走现有智能取流，只声明不要再试正在听的这个。 */
export async function switchPlaySource(): Promise<void> {
  const song = player.current;
  if (!song || song.source === 'drop' || player.loading) return;
  const avoid = player.playSource || playingSourceId(song, song.filePath ? { fileUrl: 'file:' } : null);
  const opts = switchSourceOptions(avoid);
  if (!opts) return;
  await playSong(song, {
    index: player.queueIdx,
    forceHard: true,
    avoidSource: opts.avoidSource,
  });
}

/**
 * 冷切歌：新地址挂到池里的另一个元素，play() 成功后再成为 active。
 * 失败时收回备用元素，正在听的那首原样留下。
 */
async function activateOnSpare(
  el: HTMLAudioElement,
  fileUrl: string,
  key: string | null,
  reqId: number,
  song: Song | null,
): Promise<boolean> {
  opening.begin(el, reqId);
  try {
    if (elements.urlOf(el) !== fileUrl || !el.src) attachUrl(el, key, fileUrl, false);
    // play() 挂起期间备用元素保持静音：新旧两路不会同时出声，
    // 被后来请求顶掉的这一路也不会在释放前漏出声音。
    el.muted = true;
    gains.set(el, 0);
    applyAudibleVolume(el);
    el.playbackRate = player.rate;
    ensureEqFor(el);
    applyReplayGainFor(el, song);
    try {
      if (el.currentTime !== 0) el.currentTime = 0;
    } catch { /* 还没有 metadata，play() 会从头开始 */ }
    await el.play();
    if (reqId !== _reqSeq) {
      dropOpening(el, reqId);
      return false;
    }
    const prev = activeEl;
    activeEl = el;
    // 退下来的旧主元素必须归还元素池（park + 清 src + 回备用池），
    // 否则它脱离 elementOwnership 的跟踪却仍被 audioPool / elByGainId 强引用，
    // 每次切歌都会永久泄漏一只 <audio>。
    if (prev && prev !== el) {
      if (isPinned(prev)) parkElement(prev);
      else elements.recycleElement(prev);
    }
    // 缓冲期间用户可能改过模式：出声前按最新模式再镜像一次
    applyReplayGainFor(el, gainSongOf(el, song));
    el.muted = false;
    gains.set(el, 1);
    applyAudibleVolume(el);
    if (Number.isFinite(el.duration) && el.duration > 0) player.duration = el.duration;
    player.playing = true;
    return true;
  } catch (err) {
    let e: unknown = err;
    // 窗口在后台时 Chromium 会暂停静音的媒体元素（"background media was paused to save power"）。
    // 这不是用户打断：改成直接出声再起一次。此时旧歌通常已播完；新歌出声后才停掉旧的那一路。
    if (reqId === _reqSeq && isPowerSavePause(e)) {
      try {
        el.muted = false;
        gains.set(el, 1);
        applyAudibleVolume(el);
        await el.play();
        if (reqId === _reqSeq) {
          const prev = activeEl;
          activeEl = el;
          if (prev && prev !== el) {
            if (isPinned(prev)) parkElement(prev);
            else elements.recycleElement(prev);
          }
          applyReplayGainFor(el, gainSongOf(el, song));
          if (Number.isFinite(el.duration) && el.duration > 0) player.duration = el.duration;
          player.playing = true;
          return true;
        }
      } catch (e2) {
        e = e2;
      }
    }
    dropOpening(el, reqId);
    if (!isBenignPlayError(e)) throw e;
    return false;
  } finally {
    opening.release(el, reqId);
  }
}

/** 过期或失败的打开：只有发起它的那次请求能收回元素，后来的同曲请求可能正在用它。 */
function dropOpening(el: HTMLAudioElement, reqId: number): void {
  if (!opening.release(el, reqId)) return;
  if (isPinned(el)) return;
  elements.recycleElement(el);
}

async function playPreparedOrCold(
  s: Song,
  reqId: number,
  avoidSource = '',
  opts: { holdCurrent?: boolean } = {},
): Promise<boolean> {
  const switching = avoidSource.length > 0;
  const holdCurrent = opts.holdCurrent === true;
  // 换源拿到的是另一个在线母带：原曲的本地 ReplayGain 标签不适用于它，按无标签（unity）处理
  const gainSong: Song | null = switching ? null : s;
  const qualityAtStart = player.quality;
  const key = prepKey(s, qualityAtStart);
  let el: HTMLAudioElement | null = (!switching && key) ? bufferedElement(s, qualityAtStart) : null;

  if (!switching && !el && key && (prep.peek(s, qualityAtStart) || prep.isInflight(s, qualityAtStart))) {
    const hit = await prep.join(s, qualityAtStart);
    if (reqId !== _reqSeq) return false;
    el = bufferedElement(s, player.quality);
    if (!el && hit && hit.fileUrl && player.quality === qualityAtStart) {
      if (holdCurrent) {
        // 徽章等成功切过去再写，免得旧歌标题下闪一下新源。
        notePlaySource(s, hit, false);
        return activateOnSpare(elements.elementFor(key), hit.fileUrl, key, reqId, gainSong);
      }
      el = ensureActive();
      attachUrl(el, key, hit.fileUrl, false);
    }
  }

  if (el) publishNotedSource(s);

  if (!el) {
    let resolved: PlayableHit | { error?: string } | null = null;
    for (let hop = 0; hop < 3; hop++) {
      const quality = player.quality;
      const options = switching ? switchSourceOptions(avoidSource) : null;
      if (switching && !options) {
        player.error = t('player.errorNoOtherSource');
        return false;
      }
      const pending = options
        ? resolvePlayable(s, quality, options)
        : resolvePlayable(s, quality);
      // 换源时取流可能停在候选 DNS / getUrl 上，IPC 永远不回来。
      // 到期就当这次没换上，原来的元素还没被换掉，接着听。
      // 首播同样要截止：裸 await 会让 loading 永真，暂停与换源都被守卫挡住。
      // 两者共用同一条超时文案（humanPlayFailure 会反查回 toast.noSource）。
      // 取流期间音质变了就作废这一轮，按新音质重取，免得元素键还挂在旧音质上。
      resolved = switching
        ? await awaitWithin(pending, switchSourceDeadlineMs(), { error: SWITCH_TIMEOUT_ERROR })
        : await awaitWithin(pending, firstPlayDeadlineMs(), { error: SWITCH_TIMEOUT_ERROR });
      if (reqId !== _reqSeq) return false;
      if (player.quality === quality) break;
    }
    const rawErr = resolved && 'error' in resolved && resolved.error ? String(resolved.error) : '';
    if (!resolved || !('fileUrl' in resolved) || !resolved.fileUrl) {
      player.error = rawErr === SWITCH_TIMEOUT_ERROR
        ? humanPlayFailure({ error: rawErr })
        : (rawErr || t('player.errorNoSource'));
      return false;
    }
    const freshKey = prepKey(s, player.quality);
    // 换源：新地址挂到另一个元素，play() 成功后才停掉原来那路、写徽章。
    // 新源起不来时原来那路一直在响，徽章也不变。
    if (switching && activeEl && activeEl.src && !activeEl.error) {
      const prevEl = activeEl;
      const spare = elements.takeSpare();
      const ok = await activateOnSpare(spare, resolved.fileUrl, null, reqId, gainSong);
      if (!ok) return false;
      if (freshKey) elements.bindOwner(spare, freshKey);
      if (prevEl !== spare && !isPinned(prevEl)) elements.recycleElement(prevEl);
      notePlaySource(s, resolved, true);
      return true;
    }
    notePlaySource(s, resolved, !holdCurrent);
    if (holdCurrent) {
      const spare = freshKey ? elements.elementFor(freshKey) : elements.takeSpare();
      return activateOnSpare(spare, resolved.fileUrl, freshKey, reqId, gainSong);
    }
    el = (freshKey && bufferedElement(s, player.quality)) || ensureActive();
    if (elements.urlOf(el) !== resolved.fileUrl || !el.src) attachUrl(el, freshKey, resolved.fileUrl, false);
  }

  if (reqId !== _reqSeq) return false;
  // 已经预热好的元素：立刻硬切。holdCurrent 时也走这里——src 已在备用元素上，activate 只换主元素。
  await activate(el, true, gainSong);
  return reqId === _reqSeq;
}

/** 从 unknown 异常里取可读文案（等价于 `(e && e.message) || 兜底`） */
function errorMessage(e: unknown): string {
  if (e && typeof e === 'object' && 'message' in e) {
    const m = (e as { message?: unknown }).message;
    if (typeof m === 'string') return m;
  }
  return '';
}

/** Chromium 在后台为省电暂停静音媒体时抛的 AbortError。 */
function isPowerSavePause(e: unknown): boolean {
  return /paused to save power/i.test(errorMessage(e));
}

/**
 * play() 被 pause()/换源打断时 Chromium 抛 AbortError，message 形如
 * "The play() request was interrupted by a call to pause()"。这是取流/缓冲
 * 期间的正常竞态（如加载时按暂停、快速切歌），不是真正的播放失败，
 * 不应写进 player.error 显示给用户。
 */
function isBenignPlayError(e: unknown): boolean {
  if (e instanceof DOMException && e.name === 'AbortError') return true;
  const msg = errorMessage(e);
  return !!msg && /play\(\) request was interrupted|interrupted by a call to pause|AbortError/i.test(msg);
}

export function togglePlay(): void {
  cancelGapless();
  const fading = xfade.keepSide();
  if (fading) {
    collapseCrossfade(fading, { pause: true });
    return;
  }
  // 队尾停下、正给出「按红心再续一批」：按播放就是接受续播，不把最后一首从头重放。
  if (player.queueContinueOffer && !player.playing && !player.loading) {
    void acceptQueueContinue();
    return;
  }
  // 切歌 / 换源还在取流时按暂停：作废这次请求，停在正在听的这首，新歌晚到也不出声。
  if (player.loading && player.playing) {
    cancelPendingPlay();
    if (activeEl && !activeEl.paused) activeEl.pause();
    player.playing = false;
    return;
  }
  const a = ensureActive();
  // 元素上挂的不是当前这首（当前曲被删、取流被作废）：按当前这首重新起播，不能接着放旧歌。
  const owned = elements.keyOf(a);
  const curKey = player.current ? prepKey(player.current, player.quality) : null;
  if (!a.src || (player.current && owned !== curKey)) {
    // 这首已经在取流（暂停态下点了切歌）：等它接上，不重复起一次请求。
    if (player.loading) return;
    if (player.current) void playSong(player.current);
    return;
  }
  if (a.paused) {
    a.play().then(
      () => { if (activeEl === a) player.error = ''; },
      (e) => { if (!isBenignPlayError(e)) player.error = t('player.errorResumeFailed'); },
    );
  } else a.pause();
}

export function seekTo(seconds: number): void {
  cancelGapless();
  const fading = xfade.keepSide();
  if (fading) collapseCrossfade(fading);
  const a = activeEl;
  const s = Math.max(0, Number(seconds) || 0);
  if (a && a.src) a.currentTime = s;
  player.progress = s;
  // 暂停态连续 seek 会被 300ms 节流吞掉 timeupdate：主动同步，让系统媒体卡进度立即跟上
  output.forceSyncOutputs();
}

export function setVolume(v: number, persist = true): void {
  const n = Math.min(1, Math.max(0, Number(v) || 0));
  player.volume = n;
  // 交叉途中两路都按各自增益立刻跟着滑条走，不能只改正在听的那一个。
  if (activeEl) applyAudibleVolume(activeEl);
  if (xfade.current) {
    applyAudibleVolume(xfade.current.fromEl);
    applyAudibleVolume(xfade.current.toEl);
  }
  if (persist) void setPref('playerVolume', n);
}

export function setCrossfadeMs(ms: number, persist = true): number {
  const n = normalizeCrossfadeMs(ms);
  cancelGapless();
  player.crossfadeMs = n;
  if (persist) void setPref(CROSSFADE_PREF_KEY, n);
  const fading = xfade.keepSide();
  if (n <= 0 && fading) collapseCrossfade(fading);
  return n;
}

/** 正在出声的槽上抄一帧频域。只读 audioPool 里那只 analyser。交叉时按增益混合。 */
const spectrumBins = new Uint8Array(128);

export function copySoundingFrequency(): Uint8Array | null {
  if (!player.playing) return null;
  const parts: { id: string; weight: number }[] = [];
  const consider = (el: HTMLAudioElement | null): void => {
    if (!el || el.paused || !el.src || el.muted) return;
    const weight = gainOf(el);
    if (!(weight > 0)) return;
    const id = elementId(el);
    if (parts.some((part) => part.id === id)) return;
    parts.push({ id, weight });
  };
  consider(activeEl);
  if (xfade.current) {
    consider(xfade.current.fromEl);
    consider(xfade.current.toEl);
  }
  if (!parts.length) return null;
  if (parts.length === 1) {
    spectrumBins.fill(0);
    return audibleSlots.copyFrequency(parts[0].id, spectrumBins) ? spectrumBins : null;
  }
  const chunks: { bytes: Uint8Array; weight: number }[] = [];
  const tmp = new Uint8Array(spectrumBins.length);
  for (let i = 0; i < parts.length; i++) {
    tmp.fill(0);
    if (!audibleSlots.copyFrequency(parts[i].id, tmp)) continue;
    chunks.push({ bytes: tmp.slice(), weight: parts[i].weight });
  }
  if (!mixFrequencyChunks(chunks, spectrumBins)) return null;
  return spectrumBins;
}

let spectrumTimer: ReturnType<typeof setInterval> | null = null;

function stopSpectrumFeed(): void {
  if (spectrumTimer != null) {
    clearInterval(spectrumTimer);
    spectrumTimer = null;
  }
}

/** 舞台投到桌面时，把正在出声的频谱柱抽样送过去。只带柱，不带歌词。 */
function syncSpectrumFeed(): void {
  const live = player.spectrumAtmosphere && player.playing && player.desktopStage;
  if (!live) {
    stopSpectrumFeed();
    return;
  }
  if (spectrumTimer != null) return;
  const tick = (): void => {
    if (!player.spectrumAtmosphere || !player.playing || !player.desktopStage) {
      stopSpectrumFeed();
      return;
    }
    const raw = copySoundingFrequency();
    const spectrum = raw ? shapeBands(raw, 16) : [];
    void callSafe('syncDesktopLyric', [{ spectrum }], null);
  };
  if (typeof setInterval !== 'function') return;
  tick();
  spectrumTimer = setInterval(tick, DESKTOP_SPECTRUM_SAMPLE_MS);
}

/** 封面微尘。默认关。不改交叉档位，也不重做歌词轨。 */
export function setCoverParticles(on: boolean, persist = true): boolean {
  const next = on === true;
  player.coverParticles = next;
  if (persist) void setPref(COVER_PARTICLES_PREF_KEY, next);
  return next;
}

/**
 * 打开频谱时在这次点击里叫醒已经接好的播放图。
 * 图仍是 source → preamp → filters → analyser → destination。
 * 拖到动画帧里才建的话，AudioContext 不在用户手势上，频域会一直是 0。
 */
function primeSoundingAnalyser(): void {
  try {
    copySoundingFrequency();
  } catch {
    /* 图建不起来就保持元素自己的输出，不另做捕获 */
  }
}

/** 舞台频谱。默认关。不改交叉档位，也不重做歌词轨。 */
export function setSpectrumAtmosphere(on: boolean, persist = true): boolean {
  const next = on === true;
  player.spectrumAtmosphere = next;
  if (persist) void setPref(SPECTRUM_ATMOSPHERE_PREF_KEY, next);
  if (next) primeSoundingAnalyser();
  return next;
}

/** 单源交接。不改 crossfadeMs，关掉之后重叠交叉照原档位回来。 */
export function setSingleSourceHandoff(on: boolean, persist = true): boolean {
  const next = on === true;
  cancelGapless();
  player.singleSourceHandoff = next;
  if (persist) void setPref(HANDOFF_PREF_KEY, next);
  const fading = xfade.keepSide();
  if (next && fading) collapseCrossfade(fading);
  return next;
}

/** 无缝播放开关（默认开）。关掉后曲末仍按 ended 立刻切，只是不提前预热下一首。 */
export function setGaplessEnabled(on: boolean, persist = true): boolean {
  const next = on === true;
  cancelGapless();
  player.gaplessEnabled = next;
  if (persist) void setPref(GAPLESS_PREF_KEY, next);
  return next;
}

/* ── EQ 均衡器 ─────────────────────────────────────────── */

/** 当前曲线对应的预设名：匹配不到内置预设为 custom（高亮与持久化都由它现推） */
export const eqPresetName: ComputedRef<string> = computed(() => eqPresetNameOf(player.eqGains));

/** 是否真的在改声音：未旁路且至少一段非 0 */
export const eqActive: ComputedRef<boolean> = computed(() => eqProfileActive(player.eqGains, player.eqBypass));

function persistEq(): void {
  void Promise.all([
    setPref('eqGains', player.eqGains.slice()),
    setPref('eqPreset', eqPresetNameOf(player.eqGains)),
    setPref('eqBypass', player.eqBypass),
  ]);
}

/** 元素准备出声前补建音频图（曲线有效时），保证 EQ 对第一首也生效 */
function ensureEqFor(el: HTMLAudioElement | null): void {
  if (el) audibleSlots.ensureEq(elementId(el));
}

/* ── ReplayGain 响度均衡 ──────────────────────────────── */

/** 当前曲是否真的拿到了增益（播放条徽标用） */
export const replayGainActive: ComputedRef<boolean> = computed(() => (
  replayGainActiveFor(player.replayGainMode, player.current)
));

/** 当前曲按当前模式选中的增益（dB）；没标签 / 关闭时为 null */
export const replayGainDb: ComputedRef<number | null> = computed(() => (
  effectiveReplayGainDb(player.replayGainMode, player.current)
));

/** 每个元素当前真正在播的媒体的标签来源。null = 在线替换流等无标签媒体（恒 unity）。 */
const replayGainSong = new WeakMap<HTMLAudioElement, Song | null>();

/**
 * 把这首歌在当前模式下的 ReplayGain 写到该元素自己的增益节点上。
 * 与用户音量（el.volume）、睡眠淡出（sleepFade）、EQ 链串联叠加，互不覆盖。
 */
function applyReplayGainFor(el: HTMLAudioElement | null, song: Song | null, ensure = true): void {
  if (!el) return;
  replayGainSong.set(el, song);
  const linear = replayGainLinear(player.replayGainMode, song);
  audibleSlots.applyReplayGain(elementId(el), linear, { ensure });
}

/** 该元素实际媒体对应的标签来源；没有记录时退回 fallback。 */
function gainSongOf(el: HTMLAudioElement | null, fallback: Song | null = player.current): Song | null {
  if (!el) return fallback;
  return replayGainSong.has(el) ? (replayGainSong.get(el) ?? null) : fallback;
}

/**
 * 模式切换 / 恢复时，把新增益立刻镜像到正在出声的元素上。
 * 用元素自己的标签来源，不拿当前曲的标签盖掉换源得来的无标签在线流。
 */
function refreshReplayGain(): void {
  applyReplayGainFor(activeEl, gainSongOf(activeEl));
  const session = xfade.current;
  if (session) {
    applyReplayGainFor(session.fromEl, gainSongOf(session.fromEl, session.fromSong ?? player.current));
    applyReplayGainFor(session.toEl, gainSongOf(session.toEl, session.toSong));
  }
}

/** 写入响度均衡模式并即时生效；持久化到 prefs.replayGainMode。 */
export function setReplayGainMode(raw: unknown, persist = true): ReplayGainMode {
  const next = normalizeReplayGainMode(raw);
  player.replayGainMode = next;
  if (persist) void setPref(REPLAY_GAIN_PREF_KEY, next);
  refreshReplayGain();
  return next;
}

/** 应用预设：选预设隐含 EQ 开启（cancel bypass） */
export function applyEqPreset(name: string, persist = true): boolean {
  const gains = EQ_PRESET_NAMES.includes(name) ? EQ_PRESETS[name] : null;
  if (!gains) return false;
  player.eqGains = gains.map(clampEqGain);
  player.eqBypass = false;
  audibleSlots.applyEq(player.eqGains, player.eqBypass, { ensure: true });
  if (persist) persistEq();
  return true;
}

/** 手调单段增益：匹配不到任何预设时 eqPreset 落为 custom */
export function setEqBand(index: number, gain: number, persist = true): void {
  if (!(index >= 0 && index < EQ_BANDS.length)) return;
  const next = player.eqGains.slice();
  next[index] = clampEqGain(gain);
  player.eqGains = next;
  audibleSlots.applyEq(player.eqGains, player.eqBypass, { ensure: true });
  if (persist) persistEq();
}

/** 旁路开关：曲线保留；关掉后恢复原声 */
export function setEqBypass(bypass: boolean, persist = true): boolean {
  const next = bypass === true;
  if (player.eqBypass === next) return next;
  player.eqBypass = next;
  audibleSlots.applyEq(player.eqGains, player.eqBypass, { ensure: !next });
  if (persist) persistEq();
  return next;
}

export function resetEq(persist = true): void {
  applyEqPreset('flat', persist);
}

export function setRate(r: number | string, persist = true): number {
  const n = Math.min(2, Math.max(0.5, Number(r) || 1));
  cancelGapless();
  player.rate = n;
  if (activeEl) activeEl.playbackRate = n;
  if (xfade.current) {
    xfade.current.fromEl.playbackRate = n;
    xfade.current.toEl.playbackRate = n;
  }
  if (persist) void setPref('playbackRate', n);
  return n;
}

export function setQuality(q: string | null | undefined, persist = true): void {
  const nextQ = q || 'standard';
  if (nextQ === player.quality) return;
  cancelGapless();
  const fading = xfade.keepSide();
  if (fading) collapseCrossfade(fading);
  const prevQ = player.quality;
  player.quality = nextQ;
  if (persist) void setPref('quality', nextQ);
  // 旧音质的缓冲不能拿来播。正在听的这首不打断，邻居按新音质重取。
  prep.invalidate();
  // 正在听的这首仍用旧音质的流，但键要跟着换：进度和输出同步按「当前曲 + 当前音质」认元素。
  if (activeEl && player.current) {
    const oldKey = prepKey(player.current, prevQ);
    const newKey = prepKey(player.current, nextQ);
    if (oldKey && newKey && elements.keyOf(activeEl) === oldKey) {
      elements.bindOwner(activeEl, newKey);
      const noted = sourceByKey.get(oldKey);
      if (noted) sourceByKey.set(newKey, noted);
    }
  }
  if (activeEl && activeEl.src) armNeighbors(player.queue[player.queueIdx] || null);
}

export function cycleMode(): PlayMode {
  cancelGapless();
  const fading = xfade.keepSide();
  if (fading) collapseCrossfade(fading);
  player.mode = nextMode(player.mode);
  if (activeEl && activeEl.src) armNeighbors(player.queue[player.queueIdx] || null);
  return player.mode;
}

/** 队列导航目标下标（判定见 core/queueNav.ts 的 pickNavIndex）。 */
function pickIndex(dir: number): number {
  return pickNavIndex({
    length: player.queue.length,
    anchor: anchorIndex(),
    mode: player.mode,
    dir,
  });
}

/** 有在飞冷切时，连点下一首 / 上一首按即将落地的那首接着算。 */
function anchorIndex(): number {
  const pending = coldSwitch.pendingIndex;
  return pending >= 0 ? pending : player.queueIdx;
}

/**
 * 心动模式（队列播完后的续播）
 *
 * 口径与旧层一致：
 *  - 只追加、不替换；开关默认关（设置 → 播放 → 心动模式）
 *  - 生成失败 / 没开关 / 没有新歌 → 返回 0，调用方维持「播完即停」
 *  - 追加前按 source:id 去重，避免同一首在队列里出现两次
 *  - 60s 冷却：手动连续触发（例如切歌到底）不会反复打网关
 *
 * 「哪些歌能进队列」的判据在 core/heartbeatPick.ts（纯函数，单测直接跑）；
 * 本段只做「读开关 → 调 IPC → 追加 → 提示」这条副作用链。
 */

/** 心动模式偏好键。默认关，主进程不读它，只有渲染层读 */
const HEARTBEAT_PREF_KEY = 'heartbeatEnabled';
/** 一次续播最多追加多少首。契约里 limit 的合法区间是 30~60 */
const HEARTBEAT_LIMIT = 30;
/** 冷却窗口：手动连着触发不再反复打网关 */
const HEARTBEAT_COOLDOWN_MS = 60_000;

/** 续播进行中，避免并发同时打网关 */
let heartbeatBusy = false;
/** 上次真正打网关的时刻 */
let heartbeatLastAt = 0;

/** 主进程 generate-heartbeat 的回包：{ ok, songs } */
interface HeartbeatReply {
  ok?: unknown;
  songs?: unknown;
}

/**
 * 队列自然播完时调用：满足条件就追加一批歌并返回实际追加数量。
 * @returns 实际追加的数量（0 = 没追加，调用方照常停止）
 */
export async function refillPlayQueue(opts?: { ignorePref?: boolean }): Promise<number> {
  if (heartbeatBusy) return 0;
  if (Date.now() - heartbeatLastAt < HEARTBEAT_COOLDOWN_MS) return 0;

  heartbeatBusy = true;
  try {
    if (!opts?.ignorePref) {
      const enabled = await getPrefBool(HEARTBEAT_PREF_KEY, false);
      if (!enabled) return 0;
    }

    const current = player.current || player.queue[player.queueIdx] || null;
    const exclude = player.queue
      .slice(-500)
      .map((s) => slimHeartbeatSong(s))
      .filter((s): s is HeartbeatSongSlim => s !== null);

    const reply = await callSafe<HeartbeatReply | null, null>('generateHeartbeat', [{
      // 契约里 currentSong 是嵌套 shape，null 会被判成类型不符 —— 缺就整个不带
      currentSong: slimHeartbeatSong(current) ?? undefined,
      exclude,
      limit: HEARTBEAT_LIMIT,
    }], null);

    if (!reply || reply.ok !== true || !Array.isArray(reply.songs) || !reply.songs.length) {
      heartbeatLastAt = Date.now();
      return 0;
    }

    const fresh = pickHeartbeatSongs(player.queue, reply.songs as HeartbeatSongLike[], HEARTBEAT_LIMIT);
    if (!fresh.length) {
      heartbeatLastAt = Date.now();
      return 0;
    }

    // 只追加：队列结构变化由 watch 落盘，界面与徽标跟着 reactive 走
    const added = appendToQueue(fresh);
    heartbeatLastAt = Date.now();
    if (added > 0) void showHeartbeatToast(added);
    return added;
  } catch (e) {
    // 生成失败不是致命错误：维持「播完即停」，不打断播放
    console.warn('[heartbeat] 追加失败:', e);
    heartbeatLastAt = Date.now();
    return 0;
  } finally {
    heartbeatBusy = false;
  }
}

/**
 * 追加成功的提示。
 *
 * 取词模块带着语言包 JSON，node 的 ESM 加载器不收没有 import attribute 的
 * JSON import —— 静态引入会把语言包拖进本 store 的模块图，让它在 node 里
 * 没法被测。这里按需取词：生产（Vite）走动态分包；node 侧取不到词就跳过
 * 提示，不影响续播本身。
 */
async function showHeartbeatToast(n: number): Promise<void> {
  try {
    const { t } = await import('../core/i18n');
    toast.info(t('heartbeat.added', { n }), 3000);
  } catch {
    // 取词失败不打断续播
  }
}

/**
 * 队列真的走空之后的收口。
 *
 * 心动模式续到了歌就把播放指针移到新增的第一首并接着播；
 * 没有新歌（或开关没开）就照旧停下 —— 播完即停。
 */
async function continueAfterQueueEnd(): Promise<void> {
  // 场景电台：当前队列仍是这个电台的歌 → 从接下来的关键词/页续一批再接着播
  if (radioOwnsQueue(player.queue)) {
    const before = player.queue.length;
    const fresh = await refillRadio();
    const added = fresh.length ? appendToQueue(fresh) : 0;
    if (added <= 0 || player.queue.length <= before) {
      markStopped();
      return;
    }
    player.queueIdx = before;
    void playSong(player.queue[before], { index: before });
    return;
  }
  const enabled = await getPrefBool(HEARTBEAT_PREF_KEY, false);
  if (queueEndAction(enabled) === 'offer') {
    markStopped();
    player.queueContinueOffer = true;
    return;
  }
  const before = player.queue.length;
  const added = await refillPlayQueue();
  if (added <= 0) {
    markStopped();
    return;
  }
  const first = before;
  if (first < 0 || first >= player.queue.length) {
    markStopped();
    return;
  }
  player.queueIdx = first;
  void playSong(player.queue[first], { index: first });
}

/** 队尾那一次手动续播。不打开心动模式开关。 */
export async function acceptQueueContinue(): Promise<void> {
  const before = player.queue.length;
  const added = await refillPlayQueue({ ignorePref: true });
  if (added <= 0) {
    toast.info(t('player.continueNone'));
    return;
  }
  player.queueContinueOffer = false;
  const first = before;
  if (first < 0 || first >= player.queue.length) return;
  player.queueIdx = first;
  await playSong(player.queue[first], { index: first });
}

export function dismissQueueContinue(): void {
  player.queueContinueOffer = false;
}

/** 测试用：清掉续播的冷却与并发标记（切冷却窗口用） */
export function _resetHeartbeatState(): void {
  heartbeatBusy = false;
  heartbeatLastAt = 0;
}

/**
 * 正在听的这首回到开头再放，不再取一次 URL。
 * 元素上挂的不是当前这首、或已经出错时返回 false，交给调用方重新取流。
 */
function restartActive(): boolean {
  const el = activeEl;
  if (!el || !el.src || el.error) return false;
  const curKey = player.current ? prepKey(player.current, player.quality) : null;
  if (elements.keyOf(el) !== curKey) return false;
  player.progress = 0;
  try { el.currentTime = 0; } catch { /* metadata 未到时从头 play 即可 */ }
  gains.set(el, 1);
  el.muted = false;
  applyAudibleVolume(el);
  applyReplayGainFor(el, gainSongOf(el));
  el.play().then(
    () => { if (activeEl === el) player.error = ''; },
    (e) => { if (!isBenignPlayError(e)) player.error = t('player.errorPlayFailed'); },
  );
  return true;
}

/** @param auto true=播完自动推进（single 模式重播本曲） */
export function next(auto = false): void {
  // 交叉期间出走元素的 ended 会再进这里。那一次必须吞掉，否则会连跳两首。
  if (xfade.active && auto) return;
  cancelGapless();
  if (xfade.active && !auto) {
    const stand = xfade.current ? xfade.current.toIndex : -1;
    collapseCrossfade('none');
    player.queueIdx = stand;
  }
  // 显式「下一首播放」优先于播放模式：随机/单曲循环也不能绕过刚插队的歌。
  if (playNextKey) {
    const key = playNextKey;
    playNextKey = '';
    const at = player.queue.findIndex((s) => songKey(s) === key);
    if (at >= 0) { void playSong(player.queue[at], { index: at }); return; }
  }
  // 单曲循环播完：同一条已经打开的流回到开头，不再取一次 URL。
  if (player.mode === 'single' && auto && restartActive()) return;
  const idx = pickIndex(1);
  const anchor = anchorIndex();
  if (idx < 0 || !player.queue[idx]) { markStopped(); return; }
  if (idx === anchor && player.mode !== 'single') {
    // 分支判定收敛到 core/queueNav.ts（纯函数），这里只做副作用：
    //   continue-end 顺序模式播到队尾（自动）→ 续播；stay 手动按 → 留在原地不打断；
    //   restart 列表循环/随机只剩这一首 → 重播当前；stop → 停止
    const action = resolveNextOnSame({
      mode: player.mode,
      auto,
      anchor,
      length: player.queue.length,
    });
    if (action === 'continue-end') { void continueAfterQueueEnd(); return; }
    if (action === 'stay') {
      // 顺序模式手动按下一首正好在队尾：电台仍拥有队列时也续一批，而不是原地不动
      if (radioOwnsQueue(player.queue)) void continueAfterQueueEnd();
      return;
    }
    if (action === 'restart') {
      if (!restartActive()) void playSong(player.queue[idx], { index: idx, forceHard: true });
      return;
    }
    markStopped();
    return;
  }
  void playSong(player.queue[idx], { index: idx });
}

export function prev(): void {
  cancelGapless();
  if (xfade.active) {
    const stand = xfade.current ? xfade.current.toIndex : -1;
    collapseCrossfade('none');
    player.queueIdx = stand;
  }
  const idx = pickIndex(-1);
  if (idx < 0) return;
  void playSong(player.queue[idx], { index: idx });
}

export function removeFromQueue(index: number): void {
  cancelGapless();
  const fading = xfade.keepSide();
  if (fading) collapseCrossfade(fading);
  if (index < 0 || index >= player.queue.length) return;
  const removed = player.queue[index];
  if (removed && playNextKey && songKey(removed) === playNextKey) playNextKey = '';
  if (removed && coldSwitch.pendingKey && songKey(removed) === coldSwitch.pendingKey) cancelPendingPlay();
  else coldSwitch.shiftPending((idx) => (idx > index ? idx - 1 : idx));
  const wasPlaying = player.playing || player.loading;
  // 删除后指针迁移（纯函数，见 core/queueNav.ts）：删当前之前前移、删当前落回原位（队尾前一首）
  const transition = removeIndexTransition({
    index,
    queueIdx: player.queueIdx,
    length: player.queue.length,
  });
  player.queue.splice(index, 1);
  if (!player.queue.length) {
    clearCurrent();
    return;
  }
  if (transition.removedCurrent) {
    // 正在听的那首没了：旧声音停掉，指针落到原位置（队尾则前一首）。在播就接着播它。
    const idx = transition.queueIdx;
    const song = player.queue[idx];
    stopActiveAudio();
    if (wasPlaying) {
      void playSong(song, { index: idx, forceHard: true });
      return;
    }
    player.queueIdx = idx;
    player.current = song;
    player.progress = 0;
    player.duration = (Number(song.duration) || 0) / 1000;
    player.playing = false;
    player.error = '';
    publishNotedSource(song);
    void loadLyricsFor(song);
    output.markOutputDirty();
    output.syncOutputs(true);
    return;
  } else if (transition.queueIdx !== player.queueIdx) {
    player.queueIdx = transition.queueIdx;
  }
  if (activeEl && activeEl.src) armNeighbors(player.queue[player.queueIdx] || null);
}

/** 拖拽换序。正在冷切的那首被挪走时，这次切换作废，正在听的留在原地。 */
export function reorderQueue(from: number, to: number): void {
  if (from < 0 || to < 0 || from >= player.queue.length || to >= player.queue.length || from === to) return;
  cancelGapless();
  const item = player.queue[from];
  const hitsPending = !!(item && coldSwitch.pendingKey && songKey(item) === coldSwitch.pendingKey);
  if (hitsPending) cancelPendingPlay();
  const [moved] = player.queue.splice(from, 1);
  player.queue.splice(to, 0, moved);
  player.queueIdx = shiftQueueIndex(player.queueIdx, from, to);
  if (!hitsPending) coldSwitch.shiftPending((idx) => shiftQueueIndex(idx, from, to));
  if (activeEl && activeEl.src) armNeighbors(player.queue[player.queueIdx] || null);
}

export function clearQueue(): void {
  playNextKey = '';
  cancelGapless();
  if (xfade.active) collapseCrossfade('none');
  player.queue.splice(0);
  clearCurrent();
}

/**
 * 停掉正在出声的那一路并摘掉地址。删掉当前曲 / 清空队列之后不能再响旧歌。
 * 只摘属性、不写空串：空 src 会解析成页面地址，Chromium 会再报一次 error。
 */
function stopActiveAudio(): void {
  cancelPendingPlay();
  const el = activeEl;
  if (!el) return;
  elements.unbindOwner(el);
  elements.setUrl(el, null);
  parkElement(el);
  el.removeAttribute('src');
  try { el.load(); } catch { /* 摘地址失败不影响后续起播 */ }
}

/** 队列空了：声音、标题、进度一起清掉，播放条和附属窗口不再指向旧歌。 */
function clearCurrent(): void {
  stopActiveAudio();
  // 队列真的空了（清空队列 / 删掉最后一首）：睡眠定时一并取消，
  // 否则残留的 ending 会在之后任意一首播完时意外停掉播放。
  if (sleepCtl.phase() !== 'off') {
    sleepCtl.cancel();
    syncSleepState();
  }
  player.queueIdx = -1;
  player.current = null;
  player.playSource = '';
  player.progress = 0;
  player.duration = 0;
  player.playing = false;
  player.error = '';
  prep.invalidate();
  output.markOutputDirty();
  output.syncOutputs(true);
}

/** 把歌曲追加到队列（不打断当前播放） */
export function appendToQueue(songs: unknown): number {
  cancelGapless();
  const list = (Array.isArray(songs) ? songs : [songs])
    .map(normalizeSong)
    .filter((s): s is Song => s !== null);
  if (!list.length) return 0;
  player.queue.push(...list);
  if (player.queueIdx < 0) player.queueIdx = 0;
  if (activeEl && activeEl.src) armNeighbors(player.queue[player.queueIdx] || null);
  return list.length;
}

export interface PlayNextResult {
  count: number;
  /** 撤销这次插队：仅移除仍在原插入位置上、key 匹配的条目；返回是否移除了任何一条 */
  undo: () => boolean;
}

/**
 * 「下一首播放」指定的下一首（songKey）。next() 优先消费它，
 * 否则随机 / 单曲循环模式下会绕过刚插入的条目。
 */
let playNextKey = '';

/**
 * 下一首播放：把歌曲插到当前曲目之后（当前位置不变、不打断播放）。
 * 队列为空或没有当前曲时插到队首；返回可在提示里撤销的句柄。
 */
export function playNext(songs: unknown): PlayNextResult | null {
  cancelGapless();
  const list = (Array.isArray(songs) ? songs : [songs])
    .map(normalizeSong)
    .filter((s): s is Song => s !== null);
  if (!list.length) return null;
  const at = Math.max(0, player.queueIdx + 1);
  player.queue.splice(at, 0, ...list);
  coldSwitch.shiftPending((idx) => (idx >= at ? idx + list.length : idx));
  if (activeEl && activeEl.src) armNeighbors(player.queue[player.queueIdx] || null);
  const wanted = list.map((s) => songKey(s));
  playNextKey = wanted[0] || '';
  return {
    count: list.length,
    undo: () => {
      // 正在播的就是刚插入的那首：撤销会把当前项抽走，直接拒绝。
      if (player.queueIdx === at) return false;
      let removed = 0;
      for (let i = 0; i < wanted.length; i++) {
        const cur = player.queue[at];
        if (!cur || songKey(cur) !== wanted[i]) break;
        player.queue.splice(at, 1);
        // 播放已经推进过插入点：指针和待播下标一起前移，避免指向错误的歌。
        if (at < player.queueIdx) {
          player.queueIdx -= 1;
          coldSwitch.shiftPending((idx) => (idx > at ? idx - 1 : idx));
        }
        removed += 1;
      }
      if (removed > 0 && playNextKey && wanted.includes(playNextKey)) playNextKey = '';
      if (removed > 0) cancelGapless();
      if (removed > 0 && activeEl && activeEl.src) armNeighbors(player.queue[player.queueIdx] || null);
      return removed > 0;
    },
  };
}

/** 队列持久化：主进程 save-play-queue / load-play-queue */
export async function persistQueue(): Promise<void> {
  await callSafe('savePlayQueue', [{
    queue: player.queue.map((s) => {
      const alt = s._altSource;
      const altOk = alt && typeof alt === 'object'
        && (alt as { source?: unknown }).source != null
        && (alt as { id?: unknown }).id != null;
      return {
        id: s.id, source: s.source, title: s.title, artist: s.artist,
        album: s.album, duration: s.duration, cover: s.cover,
        ...(s.filePath ? { filePath: s.filePath } : {}),
        ...(s.replayGainTrackDb != null ? { replayGainTrackDb: s.replayGainTrackDb } : {}),
        ...(s.replayGainAlbumDb != null ? { replayGainAlbumDb: s.replayGainAlbumDb } : {}),
        ...(s.replayGainTrackPeak != null ? { replayGainTrackPeak: s.replayGainTrackPeak } : {}),
        ...(s.replayGainAlbumPeak != null ? { replayGainAlbumPeak: s.replayGainAlbumPeak } : {}),
        ...(altOk ? {
          _altSource: {
            source: String((alt as { source?: unknown }).source),
            id: String((alt as { id?: unknown }).id),
          },
        } : {}),
      };
    }),
    playIdx: player.queueIdx,
    progressSec: clampProgressSec(player.progress),
  }], null);
}

/** 启动恢复播放队列（不自动播放，只还原队列与当前项） */
export async function restoreQueue(): Promise<void> {
  const r = await callSafe<PlayQueueSnapshot | null>('loadPlayQueue', [], null);
  const list: unknown[] = r && Array.isArray(r.queue) ? r.queue : [];
  if (!list.length) return;
  player.queue = list.map(normalizeSong).filter((s): s is Song => s !== null);
  player.queueIdx = Math.min(
    Math.max(0, Number(r && r.playIdx) || 0),
    Math.max(0, player.queue.length - 1),
  );
  const cur = player.queue[player.queueIdx];
  if (cur) {
    player.current = cur;
    publishNotedSource(cur);
    player.duration = (Number(cur.duration) || 0) / 1000;
    const sec = clampProgressSec(r && r.progressSec);
    player.progress = sec;
    resumePoint.arm(songKey(cur), sec);
    void loadLyricsFor(cur);
  }
}

// 队列结构变化时落盘（主进程内部 500ms 防抖）
watch(() => [player.queue.length, player.queueIdx], () => { void persistQueue(); });

let progressPersistTimer: ReturnType<typeof setTimeout> | null = null;
watch(() => player.progress, () => {
  if (!player.current) return;
  if (progressPersistTimer) return;
  progressPersistTimer = setTimeout(() => {
    progressPersistTimer = null;
    void persistQueue();
  }, 5000);
});
watch(() => player.playing, (playing) => {
  if (!playing && player.current) void persistQueue();
});