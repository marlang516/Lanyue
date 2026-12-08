/**
 * 托盘、迷你播放器、桌面歌词、系统媒体键的输出同步。
 * 不拥有 audio 元素，也不 import 播放 store，避免和 player.ts 循环依赖。
 */
import { watch } from 'vue';
import { callSafe, on } from './bridge';
import { songKey } from './song';
import type { Song } from './song';
import { t } from './translate';
import { lyrics as lyricsState, forDesktop, activeLineIndex } from '../stores/lyrics';
import {
  lyricDisplaySeconds,
  shouldAttachDesktopLyrics,
  stepLyricPerformance,
} from './lyricMotion.js';
import type { DesktopLyricLine } from '../stores/types';

export interface OutputPlayer {
  current: Song | null;
  playing: boolean;
  progress: number;
  duration: number;
  quality: string;
  desktopStage: boolean;
  coverParticles: boolean;
  spectrumAtmosphere: boolean;
  rate: number;
}

export interface OutputSyncDeps {
  next: (auto?: boolean) => void;
  prev: () => void;
  togglePlay: () => void;
  seekTo: (seconds: number) => void;
  syncSpectrumFeed: () => void;
}

interface MiniPlayerPayload {
  playing: boolean;
  progress: number;
  lyric: string;
  time: string;
  title?: string;
  artist?: string;
  cover?: string;
  quality?: string;
}

interface DesktopLyricPayload {
  currentTime: number;
  lyrics?: DesktopLyricLine[];
  title?: string;
  artist?: string;
  cover?: string;
  stage?: boolean;
  playing?: boolean;
  rate?: number;
  coverParticles?: boolean;
  spectrumAtmosphere?: boolean;
}

function fmtClock(s: number): string {
  const v = Math.max(0, Math.floor(Number(s) || 0));
  return `${Math.floor(v / 60)}:${String(v % 60).padStart(2, '0')}`;
}

/**
 * 与任何 songKey 都不同（无歌时的键是空串）。
 * 窗口刚打开时用它清游标，下一次同步一定会带上标题、封面和整份歌词。
 */
const OUTPUT_UNSYNCED = '\u0000';

export function createOutputSync(player: OutputPlayer, deps: OutputSyncDeps) {
  let _lastSyncAt = 0;
  let _lastSyncedKey = '';
  let _mediaHandlersBound = false;
  let lyricPerfLoop = false;
  let _outputSyncReady = false;
  let watchesInstalled = false;

  function currentLineText(): string {
    const idx = activeLineIndex(
      lyricsState.items,
      lyricDisplaySeconds(player.progress, lyricsState.offsetMs),
    );
    return idx >= 0 ? (lyricsState.items[idx]?.text || '') : '';
  }

  function updateMediaSession(song: Song | null, changed: boolean): void {
    if (!('mediaSession' in navigator)) return;
    if (changed) {
      try {
        navigator.mediaSession.metadata = song
          ? new MediaMetadata({
            title: song.title || t('player.playing'),
            artist: song.artist || '',
            album: song.album || '',
            artwork: song.cover ? [{ src: song.cover }] : [],
          })
          : null;
      } catch (_e) { /* 部分环境不支持 artwork */ }
    }
    try {
      navigator.mediaSession.playbackState = player.playing ? 'playing' : (song ? 'paused' : 'none');
    } catch (_e) { /* 部分环境不允许写 playbackState */ }
  }

  function bindMediaHandlers(): void {
    if (_mediaHandlersBound || !('mediaSession' in navigator)) return;
    _mediaHandlersBound = true;
    const set = (action: MediaSessionAction, fn: MediaSessionActionHandler): void => {
      try { navigator.mediaSession.setActionHandler(action, fn); } catch (_e) { /* 动作不支持 */ }
    };
    set('play', () => deps.togglePlay());
    set('pause', () => deps.togglePlay());
    set('nexttrack', () => deps.next());
    set('previoustrack', () => deps.prev());
    set('seekto', (d) => {
      if (d && d.seekTime != null && Number.isFinite(d.seekTime)) deps.seekTo(d.seekTime);
    });
  }

  function stepLyricTrackNow(nowMs?: number): void {
    const now = Number.isFinite(nowMs)
      ? Number(nowMs)
      : (typeof performance !== 'undefined' ? performance.now() : Date.now());
    const items = lyricsState.items;
    stepLyricPerformance({
      sourceKey: lyricsState.loadedKey,
      playing: player.playing,
      items,
      duration: player.duration > 0 ? player.duration : undefined,
      nowMs: now,
      focusIndex: activeLineIndex(items, lyricDisplaySeconds(player.progress, lyricsState.offsetMs)),
      reason: player.playing ? 'show' : 'pause',
    });
  }

  function ensureLyricPerformanceLoop(): void {
    const raf = globalThis.requestAnimationFrame;
    if (lyricPerfLoop || typeof raf !== 'function') return;
    lyricPerfLoop = true;
    const tick = (now: number): void => {
      if (!lyricPerfLoop) return;
      stepLyricTrackNow(now);
      raf(tick);
    };
    raf(tick);
  }

  function syncOutputs(force = false): void {
    stepLyricTrackNow();
    const now = Date.now();
    if (!force && now - _lastSyncAt < 300) return;
    _lastSyncAt = now;

    const song = player.current;
    const key = song ? songKey(song) : '';
    const changed = key !== _lastSyncedKey;

    void callSafe('trayUpdatePlayState', [{
      isPlaying: player.playing,
      title: song?.title || '',
      artist: song?.artist || '',
    }], null);

    const payload: MiniPlayerPayload = {
      playing: player.playing,
      progress: player.duration ? (player.progress / player.duration) * 100 : 0,
      lyric: currentLineText(),
      time: `${fmtClock(player.progress)} / ${fmtClock(player.duration)}`,
    };
    if (changed) {
      payload.title = song ? song.title : '';
      payload.artist = song ? (song.artist || t('pl.row.unknownArtist')) : '';
      payload.cover = song?.cover || '';
      payload.quality = song ? player.quality : '';
    }
    void callSafe('syncMiniPlayer', [payload], null);

    const dl: DesktopLyricPayload = {
      currentTime: lyricDisplaySeconds(player.progress, lyricsState.offsetMs),
      stage: player.desktopStage,
      coverParticles: player.coverParticles,
      spectrumAtmosphere: player.spectrumAtmosphere,
    };
    if (player.desktopStage) {
      dl.cover = song?.cover || '';
      dl.artist = song?.artist || '';
      dl.title = song?.title || '';
      dl.playing = player.playing;
      dl.rate = Number(player.rate) || 1;
    }
    if (shouldAttachDesktopLyrics(changed, player.playing)) {
      dl.lyrics = song ? forDesktop() : [];
      dl.title = song?.title || '';
      if (!song) {
        dl.artist = '';
        dl.cover = '';
      }
    }
    void callSafe('syncDesktopLyric', [dl], null);

    if (changed) _lastSyncedKey = key;
    updateMediaSession(song, changed);
  }

  function forceSyncOutputs(): void {
    _lastSyncedKey = OUTPUT_UNSYNCED;
    syncOutputs(true);
  }

  function markOutputDirty(): void {
    // 空曲的 songKey 也是 ''。写成空串的话，紧接着的同步会以为「没变」，
    // 迷你窗、桌面歌词和媒体键就还留着上一首的标题封面。
    _lastSyncedKey = OUTPUT_UNSYNCED;
  }

  function setDesktopStage(on: boolean): void {
    const next = !!on;
    player.desktopStage = next;
    deps.syncSpectrumFeed();
    if (next) {
      void callSafe('openDesktopLyric', ['stage'], null).then(() => forceSyncOutputs());
      return;
    }
    void callSafe('openDesktopLyric', ['off'], null);
  }

  function openDesktopLyricWindow(): void {
    player.desktopStage = false;
    deps.syncSpectrumFeed();
    void callSafe('openDesktopLyric', ['lyric'], null).then(() => forceSyncOutputs());
  }

  function initOutputSync(): void {
    if (_outputSyncReady) return;
    _outputSyncReady = true;
    ensureLyricPerformanceLoop();
    on('onSyncDesktopLyric', (data?: { closed?: boolean }) => {
      if (data && data.closed) {
        player.desktopStage = false;
        deps.syncSpectrumFeed();
        return;
      }
      forceSyncOutputs();
    });
    on('onSyncMiniPlayer', () => forceSyncOutputs());
    on('onMiniNext', () => deps.next());
    on('onMiniPrev', () => deps.prev());
    on('onMiniTogglePlay', () => deps.togglePlay());
  }

  function installWatches(extra: {
    onPlaying: () => void;
    onCoverParticles: () => void;
    onSpectrum: () => void;
  }): void {
    if (watchesInstalled) return;
    watchesInstalled = true;
    watch(() => lyricsState.items, () => {
      _lastSyncedKey = '';
      syncOutputs(true);
    });
    watch(() => player.playing, () => {
      syncOutputs(true);
      extra.onPlaying();
    });
    watch(() => player.coverParticles, () => {
      if (_outputSyncReady) syncOutputs(true);
    });
    watch(() => player.spectrumAtmosphere, () => {
      if (_outputSyncReady) syncOutputs(true);
      extra.onSpectrum();
    });
  }

  return {
    bindMediaHandlers,
    syncOutputs,
    forceSyncOutputs,
    markOutputDirty,
    setDesktopStage,
    openDesktopLyricWindow,
    initOutputSync,
    installWatches,
    get outputSyncReady() { return _outputSyncReady; },
  };
}
