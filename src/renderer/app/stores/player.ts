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
import { reactive, computed } from 'vue';
import type { ComputedRef } from 'vue';
import { createSkipPrep, neighborIndex, prepKey } from '../core/skipPrep';
import {
  CROSSFADE_PREF_KEY,
  HANDOFF_PREF_KEY,
  decideCrossfade,
  decideTrackTransition,
  normalizeCrossfadeMs,
} from '../core/crossfade';
import { createElementPool } from './player/elements';
import { createOutputSync } from './player/output';
import { createCrossfadeRuntime } from './player/fade';
import { createPlaybackResolver } from './player/resolve';
import {
  awaitWithin,
  playingSourceId,
  SWITCH_TIMEOUT_ERROR,
  switchSourceDeadlineMs,
  switchSourceOptions,
} from '../core/playerSourceBadge';
import { call, callSafe } from '../core/bridge';
import { getPref, getPrefBool, setPref } from '../core/prefs';
import { normalizeSong, songKey } from '../core/song';
import type { Song } from '../core/song';
import { addRecent } from '../core/recent';
import { t } from '../core/translate';
import { lyrics as lyricsState, loadFor as loadLyricsFor } from './lyrics';
import { createPlayerQueue } from './player/queue';
import { COVER_PARTICLES_PREF_KEY } from '../core/coverParticles.js';
import { SPECTRUM_ATMOSPHERE_PREF_KEY } from '../core/spectrumAtmosphere.js';
import type {
  PlayMode,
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
  // 播放器扩展面板（不进入导航）
  fullscreen: boolean;
  queueOpen: boolean;
  /** 播放舞台投到桌面歌词那一扇窗上。主窗口此时改走便宜档。 */
  desktopStage: boolean;
  /** 封面微尘。默认关，打开后叠在现有封面上，不另做一层窗。 */
  coverParticles: boolean;
  /** 舞台频谱氛围。默认关，只在正在出声时叠一层很淡的频谱。 */
  spectrumAtmosphere: boolean;
  /** 这次音频实际来自的平台。换源成功后可能和 current.source 不同。 */
  playSource: string;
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
  // 播放器扩展面板（不进入导航）
  fullscreen: false,
  queueOpen: false,
  desktopStage: false,
  coverParticles: false,
  spectrumAtmosphere: false,
  playSource: '',
});

export async function restorePlaybackPrefs(): Promise<void> {
  const [quality, volume, rate, crossfade, handoff, coverParticles, spectrumAtmosphere] = await Promise.all([
    getPref('quality', 'standard'),
    getPref('playerVolume', 0.8),
    getPref('playbackRate', 1),
    getPref(CROSSFADE_PREF_KEY, 0),
    getPrefBool(HANDOFF_PREF_KEY, false),
    getPrefBool(COVER_PARTICLES_PREF_KEY, false),
    getPrefBool(SPECTRUM_ATMOSPHERE_PREF_KEY, false),
  ]);
  setQuality(String(quality || 'standard'), false);
  setVolume(Number(volume), false);
  setRate(Number(rate), false);
  setCrossfadeMs(Number(crossfade), false);
  setSingleSourceHandoff(handoff, false);
  setCoverParticles(coverParticles, false);
  setSpectrumAtmosphere(spectrumAtmosphere, false);
}

export const hasCurrent: ComputedRef<boolean> = computed(() => !!player.current);
export const currentKey: ComputedRef<string> = computed(() => (player.current ? songKey(player.current) : ''));

/** 正在出声的元素。备用元素只负责把下一首/上一首的字节提前拉进来。 */
let activeEl: HTMLAudioElement | null = null;
let _reqSeq = 0;
/** 同时只保留「正在听 + 下一首 + 上一首」，多出来的元素回收再复用。 */

/** 每个元素的交叉增益。实际音量 = 用户音量 × 增益，只在 applyAudibleVolume 落地。 */

interface CrossfadeSession {
  fromEl: HTMLAudioElement;
  toEl: HTMLAudioElement;
  toSong: Song;
  toIndex: number;
  fromSong: Song | null;
  fromIndex: number;
  metaSwapped: boolean;
}

let xfade: CrossfadeSession | null = null;
/** 交接进行中：这段时间元素的 pause/play 不是用户操作。 */
let handoffSeal = false;
/**
 * 冷切歌：新流还在备用元素上取流 / play。
 * 这段时间当前元素继续出声；它若 ended 不能再 next，否则会连跳。
 */
let coldSeal = false;
/** 即将成为唯一出声源的元素。预热的 pause 不能落在它身上。 */
let openingEl: HTMLAudioElement | null = null;

function elementId(el: HTMLAudioElement): string {
  return pool.elementId(el);
}

function gainOf(el: HTMLAudioElement): number {
  return pool.gainOf(el);
}
function applyAudibleVolume(el: HTMLAudioElement | null): void {
  pool.applyAudibleVolume(el);
}

const pool = createElementPool({
  volume: () => player.volume,
  rate: () => player.rate,
  isActive: (el) => el === activeEl,
  isOpening: (el) => el === openingEl,
  isFading: (el) => !!(xfade && (el === xfade.fromEl || el === xfade.toEl)),
  isIncoming: (el) => !!(xfade && el === xfade.toEl),
  bind: (el) => bindAudio(el),
});


const {
  resolvePlayable,
  notePlaySource,
  publishNotedSource,
} = createPlaybackResolver({
  invoke: (method, ...args) => (call as (m: string, ...a: unknown[]) => Promise<unknown>)(method, ...args),
  quality: () => player.quality,
  setPlaySource: (id) => { player.playSource = id; },
});

function parkElement(el: HTMLAudioElement | null): void {
  pool.park(el);
}

function remainingMsOf(el: HTMLAudioElement): number | null {
  const dur = el.duration;
  const cur = el.currentTime;
  if (!Number.isFinite(dur) || dur <= 0 || !Number.isFinite(cur)) return null;
  return Math.max(0, (dur - cur) * 1000);
}

function indexOfElement(el: HTMLAudioElement): number {
  const key = pool.ownerKey(el);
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
  outputSync.forgetSong();
  syncOutputs(true);
  // 按住即将成为当前的这首，避免预取表把它当成「不再是邻居」拆掉。
  armNeighbors(song);
}

function handoffPrimary(id: string): void {
  if (!xfade) return;
  const el = pool.byId(id) || xfade.toEl;
  activeEl = el;
  el.muted = false;
  pool.setGain(el, 1);
  applyAudibleVolume(el);
  el.playbackRate = player.rate;
  if (!xfade.metaSwapped) {
    xfade.metaSwapped = true;
    commitCrossfadeSong(xfade.toSong, xfade.toIndex, el);
  }
  player.playing = !el.paused;
  player.progress = el.currentTime || 0;
  if (Number.isFinite(el.duration) && el.duration > 0) player.duration = el.duration;
}

function releaseFaded(id: string): void {
  const session = xfade;
  const el = pool.byId(id);
  xfade = null;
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
  const session = xfade;
  if (!session) return;
  xfade = null;
  fade.abort('collapse');
  const keepEl = keep === 'to' ? session.toEl : keep === 'from' ? session.fromEl : null;
  for (const el of [session.fromEl, session.toEl]) {
    if (el && el !== keepEl) parkElement(el);
  }
  if (!keepEl) {
    player.playing = false;
    return;
  }
  keepEl.muted = false;
  pool.setGain(keepEl, 1);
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
      outputSync.forgetSong();
      syncOutputs(true);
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

const fade = createCrossfadeRuntime({
  setGain: (id, gain) => {
    const el = pool.byId(id);
    if (!el) return;
    pool.setGain(el, gain);
    applyAudibleVolume(el);
  },
  onMetadataSwap: () => {
    if (!xfade || xfade.metaSwapped) return;
    xfade.metaSwapped = true;
    commitCrossfadeSong(xfade.toSong, xfade.toIndex, xfade.toEl);
  },
  onPrimaryChange: (id) => { handoffPrimary(id); },
  onRelease: (id) => { releaseFaded(id); },
});

export function pumpCrossfade(nowMs?: number): void {
  fade.step(nowMs);
}

function bindAudio(a: HTMLAudioElement): void {
  // 备用元素也会 play/pause（用来逼 Chromium 真的去缓冲）。
  // 不是当前元素的事件一律丢掉，否则预热会把界面打成「已暂停」。
  a.addEventListener('timeupdate', () => {
    if (handoffSeal) return;
    // 中点之后进度跟进来的那首，哪怕主元素还没交过去。
    if (xfade && xfade.metaSwapped && a === xfade.toEl) {
      player.progress = a.currentTime || 0;
      if (Number.isFinite(a.duration) && a.duration > 0) player.duration = a.duration;
      syncOutputs();
      return;
    }
    if (a !== activeEl) return;
    // 切歌失败时 current 已换成新歌，元素仍是上一首。进度不能再跟那首走。
    const owned = pool.ownerKey(a) ?? null;
    const curKey = player.current ? prepKey(player.current, player.quality) : null;
    if (owned !== curKey) return;
    player.progress = a.currentTime || 0;
    if (Number.isFinite(a.duration) && a.duration > 0) player.duration = a.duration;
    syncOutputs();
    maybeAutoCrossfade(a);
  });
  a.addEventListener('play', () => {
    if (handoffSeal) return;
    if (xfade && a === xfade.fromEl) return;
    if (a !== activeEl) return;
    player.playing = true;
    syncOutputs(true);
  });
  a.addEventListener('pause', () => {
    if (handoffSeal) return;
    // 出去的歌播到结尾会先 pause 再 ended。交叉还没完时这不是用户暂停。
    if (xfade && (a === xfade.fromEl || a === xfade.toEl)) return;
    if (a !== activeEl) return;
    player.playing = false;
    syncOutputs(true);
  });
  a.addEventListener('ended', () => {
    if (handoffSeal) return;
    // 冷切歌还在等备用元素出声：当前曲播完也不往前跳，等新流接上或失败收口。
    if (coldSeal && a === activeEl) return;
    if (xfade && (a === xfade.fromEl || a === xfade.toEl)) return;
    if (a !== activeEl) return;
    next(true);
  });
  a.addEventListener('error', () => {
    if (handoffSeal) return;
    if (xfade && a === xfade.toEl) {
      const song = xfade.toSong;
      const index = xfade.toIndex;
      collapseCrossfade('from');
      void playSong(song, { index, forceHard: true });
      return;
    }
    // 冷切歌挂在备用元素上的失败由 playPreparedOrCold 收口，不把正在听的那首打成失败。
    if (coldSeal && a !== activeEl) return;
    if (a !== activeEl) return;
    player.error = t('toast.playFailed', { msg: t('player.sourceUnreachable') });
    player.playing = false;
  });
  bindMediaHandlers();
}

function createBoundAudio(): HTMLAudioElement {
  return pool.createBare();
}

function ensureActive(): HTMLAudioElement {
  if (!activeEl) activeEl = createBoundAudio();
  return activeEl;
}


function releaseElement(key: string): void {
  pool.release(key);
}

function elementFor(key: string): HTMLAudioElement {
  return pool.elementFor(key);
}

/**
 * Chromium 把 preload=auto 当提示，经常要点了 play 才真正拉字节。
 * 备用元素静音 play 再立刻 pause：缓冲留下来，当前这首不会被盖掉。
 */

function attachUrl(el: HTMLAudioElement, key: string | null, fileUrl: string, primeIt: boolean): void {
  pool.attachUrl(el, key, fileUrl, primeIt);
}

function bufferedElement(song: Song, quality: string): HTMLAudioElement | null {
  return pool.buffered(song, quality);
}

async function activate(el: HTMLAudioElement, restart: boolean): Promise<void> {
  if (xfade) collapseCrossfade('none');
  const prev = activeEl;
  activeEl = el;
  if (prev && prev !== el) parkElement(prev);
  if (restart) {
    try {
      if (el.currentTime !== 0) el.currentTime = 0;
    } catch { /* 还没有 metadata，play() 会从头开始 */ }
  }
  el.muted = false;
  pool.setGain(el, 1);
  applyAudibleVolume(el);
  el.playbackRate = player.rate;
  if (Number.isFinite(el.duration) && el.duration > 0) player.duration = el.duration;
  player.playing = true;
  await el.play();
}

function beginHandoff(
  fromEl: HTMLAudioElement,
  toEl: HTMLAudioElement,
  song: Song,
  index: number,
): boolean {
  openingEl = toEl;
  handoffSeal = true;
  try {
    const result = pool.handoff(elementId(fromEl), elementId(toEl), {
      prepare: (el) => {
        el.playbackRate = player.rate;
        try {
          if (el.currentTime !== 0) el.currentTime = 0;
        } catch { /* 还没有 metadata，play() 会从头开始 */ }
      },
    });
    if (!result.ok) return false;
    _reqSeq += 1;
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
    openingEl = null;
    handoffSeal = false;
  }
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
    attachUrl(elementFor(key), key, fileUrl, true);
  },
  onDrop: (key) => releaseElement(key),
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
}

const outputSync = createOutputSync(player, {
  togglePlay: () => togglePlay(),
  next: () => next(),
  prev: () => prev(),
  seekTo: (seconds) => seekTo(seconds),
  spectrum: {
    elements: () => [activeEl, xfade ? xfade.fromEl : null, xfade ? xfade.toEl : null],
    gainOf: (el) => gainOf(el),
    elementId: (el) => elementId(el),
    copyFrequency: (id, bins) => pool.copyFrequency(id, bins),
  },
});

function syncOutputs(force = false): void {
  outputSync.syncOutputs(force);
}

export function forceSyncOutputs(): void {
  outputSync.forceSyncOutputs();
}

export function setDesktopStage(on: boolean): void {
  outputSync.setDesktopStage(on);
}

export function openDesktopLyricWindow(): void {
  outputSync.openDesktopLyricWindow();
}

export function initOutputSync(): void {
  outputSync.initOutputSync();
}

function bindMediaHandlers(): void {
  outputSync.bindMediaHandlers();
}

/**
 * 播放列表中的某一首。list 省略时用当前队列。
 */
export async function playFromList(list: unknown, index = 0): Promise<void> {
  if (Array.isArray(list)) setQueue(list, index);
  const song = player.queue[player.queueIdx];
  if (!song) return;
  await playSong(song);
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
  _reqSeq += 1;
  const fromId = elementId(fromEl);
  const toId = elementId(toEl);
  xfade = {
    fromEl,
    toEl,
    toSong: song,
    toIndex: index,
    fromSong: player.current,
    fromIndex: indexOfElement(fromEl),
    metaSwapped: false,
  };
  toEl.muted = false;
  toEl.playbackRate = player.rate;
  try {
    if (toEl.currentTime !== 0) toEl.currentTime = 0;
  } catch { /* 还没有 metadata，play() 会从头开始 */ }
  pool.setGain(toEl, 0);
  applyAudibleVolume(toEl);
  const pending = toEl.play();
  if (pending && typeof pending.then === 'function') {
    pending.catch((e) => {
      if (!xfade || xfade.toEl !== toEl) return;
      if (isBenignPlayError(e)) return;
      collapseCrossfade('from');
      void playSong(song, { index, forceHard: true });
    });
  }
  fade.start({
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
  if (!fade.usesFade()) return false;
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
  if (handoffSeal || xfade || el !== activeEl || el.paused) return;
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
  if (!fade.usesFade()) return;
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
  const avoid = typeof request.avoidSource === 'string' ? request.avoidSource : '';
  const switching = avoid.length > 0;
  const sameSong = !!(player.current && songKey(player.current) === songKey(s));
  if (xfade) collapseCrossfade('none');
  const index = Number.isInteger(request.index) ? Number(request.index) : player.queueIdx;
  if (!switching && !request.forceHard && tryBeginCrossfade(s, index)) return;

  // 邻居已经在备用元素上：硬切是瞬时的，标题立刻换（和关交叉时的旧行为一致）。
  // 只有还要冷取流时，才把标题 / 进度留在当前这首，等备用元素 play() 成功再换。
  const holdCurrent =
    !switching
    && shouldHoldCurrentAudio()
    && !bufferedElement(s, player.quality);
  const reqId = ++_reqSeq;
  player.error = '';
  player.loading = true;

  if (!holdCurrent) {
    player.queueIdx = index;
    player.current = s;
    if (!switching) {
      player.progress = 0;
      player.duration = (Number(s.duration) || 0) / 1000;
      publishNotedSource(s);
    }
    // 歌词异步加载：不阻塞出声。同一首只换源时不重载歌词，免得打断演出。
    if (!(switching && sameSong)) void loadLyricsFor(s);
  }

  if (holdCurrent) coldSeal = true;
  try {
    // hold 住即将播放的这首，避免「索引已经挪过去」把正在飞的预取拆掉。
    // 冷切歌占着当前这首时先不动邻居表，成功后再按新索引预热。
    if (!switching && !holdCurrent) armNeighbors(s);
    const played = await playPreparedOrCold(s, reqId, avoid, { holdCurrent });
    if (reqId !== _reqSeq) return;
    if (played) {
      if (holdCurrent) {
        player.queueIdx = index;
        player.current = s;
        player.progress = activeEl ? (activeEl.currentTime || 0) : 0;
        if (activeEl && Number.isFinite(activeEl.duration) && activeEl.duration > 0) {
          player.duration = activeEl.duration;
        } else {
          player.duration = (Number(s.duration) || 0) / 1000;
        }
        publishNotedSource(s);
        void loadLyricsFor(s);
      }
      addRecent(s);
      if (switching) prep.invalidate();
      armNeighbors(null);
    } else if (switching && activeEl && activeEl.src) {
      // 换源失败：原来的那路还在，停掉它用户会以为整首歌没了。
      player.playing = !activeEl.paused;
    } else if (holdCurrent) {
      // 取流 / 备用元素 play 失败：标题、进度、声音都留在当前这首。
      player.playing = !!(activeEl && !activeEl.paused);
    } else {
      if (activeEl) activeEl.pause();
      player.playing = false;
      player.progress = 0;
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
    if (reqId === _reqSeq) coldSeal = false;
    if (reqId === _reqSeq) player.loading = false;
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
): Promise<boolean> {
  openingEl = el;
  try {
    if (pool.url(el) !== fileUrl || !el.src) attachUrl(el, key, fileUrl, false);
    // play() 挂起期间备用元素保持静音：新旧两路不会同时出声，
    // 被后来请求顶掉的这一路也不会在释放前漏出声音。
    el.muted = true;
    pool.setGain(el, 0);
    applyAudibleVolume(el);
    el.playbackRate = player.rate;
    try {
      if (el.currentTime !== 0) el.currentTime = 0;
    } catch { /* 还没有 metadata，play() 会从头开始 */ }
    await el.play();
    if (reqId !== _reqSeq) {
      const spareKey = pool.ownerKey(el);
      if (spareKey) releaseElement(spareKey);
      return false;
    }
    const prev = activeEl;
    activeEl = el;
    if (prev && prev !== el) parkElement(prev);
    el.muted = false;
    pool.setGain(el, 1);
    applyAudibleVolume(el);
    if (Number.isFinite(el.duration) && el.duration > 0) player.duration = el.duration;
    player.playing = true;
    return true;
  } catch (e) {
    const spareKey = pool.ownerKey(el);
    if (spareKey) releaseElement(spareKey);
    if (!isBenignPlayError(e)) throw e;
    return false;
  } finally {
    if (openingEl === el) openingEl = null;
  }
}

async function playPreparedOrCold(
  s: Song,
  reqId: number,
  avoidSource = '',
  opts: { holdCurrent?: boolean } = {},
): Promise<boolean> {
  const switching = avoidSource.length > 0;
  const holdCurrent = opts.holdCurrent === true;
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
        return activateOnSpare(elementFor(key), hit.fileUrl, key, reqId);
      }
      el = ensureActive();
      attachUrl(el, key, hit.fileUrl, false);
    }
  }

  if (el) publishNotedSource(s);

  if (!el) {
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
    const resolved = switching
      ? await awaitWithin(pending, switchSourceDeadlineMs(), { error: SWITCH_TIMEOUT_ERROR })
      : await pending;
    if (reqId !== _reqSeq) return false;
    if (!('fileUrl' in resolved) || !resolved.fileUrl) {
      player.error = 'error' in resolved && resolved.error ? resolved.error : t('player.errorNoSource');
      return false;
    }
    notePlaySource(s, resolved, !holdCurrent);
    const freshKey = prepKey(s, quality);
    if (holdCurrent) {
      const spare = freshKey ? elementFor(freshKey) : createBoundAudio();
      return activateOnSpare(spare, resolved.fileUrl, freshKey, reqId);
    }
    el = (freshKey && bufferedElement(s, quality)) || ensureActive();
    if (pool.url(el) !== resolved.fileUrl || !el.src) attachUrl(el, freshKey, resolved.fileUrl, false);
  }

  if (reqId !== _reqSeq) return false;
  // 已经预热好的元素：立刻硬切。holdCurrent 时也走这里——src 已在备用元素上，activate 只换主元素。
  await activate(el, true);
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
  if (xfade) {
    const keep = xfade.metaSwapped ? 'to' : 'from';
    collapseCrossfade(keep, { pause: true });
    return;
  }
  const a = ensureActive();
  if (!a.src) {
    if (player.current) void playSong(player.current);
    return;
  }
  if (a.paused) a.play().catch((e) => { if (!isBenignPlayError(e)) player.error = t('player.errorResumeFailed'); });
  else a.pause();
}

export function seekTo(seconds: number): void {
  if (xfade) {
    const keep = xfade.metaSwapped ? 'to' : 'from';
    collapseCrossfade(keep);
  }
  const a = activeEl;
  const s = Math.max(0, Number(seconds) || 0);
  if (a && a.src) a.currentTime = s;
  player.progress = s;
}

export function setVolume(v: number, persist = true): void {
  const n = Math.min(1, Math.max(0, Number(v) || 0));
  player.volume = n;
  // 交叉途中两路都按各自增益立刻跟着滑条走，不能只改正在听的那一个。
  if (activeEl) applyAudibleVolume(activeEl);
  if (xfade) {
    applyAudibleVolume(xfade.fromEl);
    applyAudibleVolume(xfade.toEl);
  }
  if (persist) void setPref('playerVolume', n);
}

export function setCrossfadeMs(ms: number, persist = true): number {
  const n = normalizeCrossfadeMs(ms);
  player.crossfadeMs = n;
  if (persist) void setPref(CROSSFADE_PREF_KEY, n);
  if (n <= 0 && xfade) {
    const keep = xfade.metaSwapped ? 'to' : 'from';
    collapseCrossfade(keep);
  }
  return n;
}

export function copySoundingFrequency(): Uint8Array | null {
  return outputSync.copySoundingFrequency();
}

export function setCoverParticles(on: boolean, persist = true): boolean {
  const next = on === true;
  player.coverParticles = next;
  if (persist) void setPref(COVER_PARTICLES_PREF_KEY, next);
  return next;
}

/** 舞台频谱。默认关。不改交叉档位，也不重做歌词轨。 */
export function setSpectrumAtmosphere(on: boolean, persist = true): boolean {
  const next = on === true;
  player.spectrumAtmosphere = next;
  if (persist) void setPref(SPECTRUM_ATMOSPHERE_PREF_KEY, next);
  return next;
}

/** 单源交接。不改 crossfadeMs，关掉之后重叠交叉照原档位回来。 */
export function setSingleSourceHandoff(on: boolean, persist = true): boolean {
  const next = on === true;
  player.singleSourceHandoff = next;
  if (persist) void setPref(HANDOFF_PREF_KEY, next);
  if (next && xfade) {
    const keep = xfade.metaSwapped ? 'to' : 'from';
    collapseCrossfade(keep);
  }
  return next;
}

export function setRate(r: number | string, persist = true): number {
  const n = Math.min(2, Math.max(0.5, Number(r) || 1));
  player.rate = n;
  if (activeEl) activeEl.playbackRate = n;
  if (xfade) {
    xfade.fromEl.playbackRate = n;
    xfade.toEl.playbackRate = n;
  }
  if (persist) void setPref('playbackRate', n);
  return n;
}

export function setQuality(q: string | null | undefined, persist = true): void {
  const nextQ = q || 'standard';
  if (nextQ === player.quality) return;
  if (xfade) {
    const keep = xfade.metaSwapped ? 'to' : 'from';
    collapseCrossfade(keep);
  }
  player.quality = nextQ;
  if (persist) void setPref('quality', nextQ);
  // 旧音质的缓冲不能拿来播。正在听的这首不打断，邻居按新音质重取。
  prep.invalidate();
  if (activeEl && activeEl.src) armNeighbors(player.queue[player.queueIdx] || null);
}

const queueApi = createPlayerQueue(player, {
  activeElement: () => activeEl,
  armNeighbors: (song) => armNeighbors(song),
  invalidatePrep: () => prep.invalidate(),
  settleCrossfade: () => {
    if (xfade) collapseCrossfade(xfade.metaSwapped ? 'to' : 'from');
  },
  abortCrossfade: () => {
    if (xfade) collapseCrossfade('none');
  },
  manualSkipCrossfade: () => {
    if (!xfade) return null;
    const stand = xfade.toIndex;
    collapseCrossfade('none');
    return stand;
  },
  autoAdvanceBlocked: () => !!xfade,
  replayActive: () => {
    if (!(player.mode === 'single' && activeEl && activeEl.src && !activeEl.error)) return false;
    player.progress = 0;
    try { activeEl.currentTime = 0; } catch { /* metadata 未到时从头 play 即可 */ }
    pool.setGain(activeEl, 1);
    activeEl.muted = false;
    applyAudibleVolume(activeEl);
    activeEl.play().catch((e) => {
      if (!isBenignPlayError(e)) player.error = t('player.errorPlayFailed');
    });
    return true;
  },
  playAt: (index) => {
    const song = player.queue[index];
    if (!song) return;
    void playSong(song, { index });
  },
  noteRestored: (song) => {
    publishNotedSource(song);
    void loadLyricsFor(song);
  },
});

export function setQueue(list: unknown, index = 0): void {
  queueApi.setQueue(list, index);
}

export function cycleMode(): PlayMode {
  return queueApi.cycleMode();
}

export function refillPlayQueue(): Promise<number> {
  return queueApi.refillPlayQueue();
}

export function _resetHeartbeatState(): void {
  queueApi.resetHeartbeatState();
}

export function next(auto = false): void {
  queueApi.next(auto);
}

export function prev(): void {
  queueApi.prev();
}

export function removeFromQueue(index: number): void {
  queueApi.removeFromQueue(index);
}

export function clearQueue(): void {
  queueApi.clearQueue();
}

export function appendToQueue(songs: unknown): number {
  return queueApi.appendToQueue(songs);
}

export function persistQueue(): Promise<void> {
  return queueApi.persistQueue();
}

export function restoreQueue(): Promise<void> {
  return queueApi.restoreQueue();
}

