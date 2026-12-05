import { watch } from 'vue';
import { callSafe, on } from '../../core/bridge';
import { songKey } from '../../core/song';
import type { Song } from '../../core/song';
import { lyrics as lyricsState, forDesktop, activeLineIndex } from '../lyrics';
import { lyricDisplaySeconds, shouldAttachDesktopLyrics, stepLyricPerformance } from '../../core/lyricMotion.js';
import { t } from '../../core/translate';
import { DESKTOP_SPECTRUM_SAMPLE_MS, mixFrequencyChunks, shapeBands } from '../../core/spectrumAtmosphere.js';
import type { DesktopLyricLine } from '../types';

export interface OutputPlayer {
  playing: boolean;
  progress: number;
  duration: number;
  current: Song | null;
  quality: string;
  desktopStage: boolean;
  coverParticles: boolean;
  spectrumAtmosphere: boolean;
  rate: number;
}

export interface OutputHooks {
  togglePlay(): void;
  next(): void;
  prev(): void;
  seekTo(seconds: number): void;
  spectrum: {
    elements(): Array<HTMLAudioElement | null>;
    gainOf(el: HTMLAudioElement): number;
    elementId(el: HTMLAudioElement): string;
    copyFrequency(id: string, bins: Uint8Array): boolean;
  };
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

const OUTPUT_UNSYNCED = '\u0000';

export interface OutputSync {
  syncOutputs(force?: boolean): void;
  copySoundingFrequency(): Uint8Array | null;
  forgetSong(): void;
  forceSyncOutputs(): void;
  setDesktopStage(on: boolean): void;
  openDesktopLyricWindow(): void;
  initOutputSync(): void;
  bindMediaHandlers(): void;
}

export function createOutputSync(player: OutputPlayer, hooks: OutputHooks): OutputSync {
  let lastSyncAt = 0;
  let lastSyncedKey = '';
  let mediaHandlersBound = false;
  let lyricPerfLoop = false;
  let outputSyncReady = false;

  function fmtClock(s: number): string {
    const v = Math.max(0, Math.floor(Number(s) || 0));
    return `${Math.floor(v / 60)}:${String(v % 60).padStart(2, '0')}`;
  }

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
        navigator.mediaSession.metadata = new MediaMetadata({
          title: song?.title || t('player.playing'),
          artist: song?.artist || '',
          album: song?.album || '',
          artwork: song?.cover ? [{ src: song.cover }] : [],
        });
      } catch (_e) { /* 部分环境不支持 artwork */ }
    }
    try {
      navigator.mediaSession.playbackState = player.playing ? 'playing' : (song ? 'paused' : 'none');
    } catch (_e) { /* 部分环境不允许写 playbackState */ }
  }

  function bindMediaHandlers(): void {
    if (mediaHandlersBound || !('mediaSession' in navigator)) return;
    mediaHandlersBound = true;
    const set = (action: MediaSessionAction, fn: MediaSessionActionHandler): void => {
      try { navigator.mediaSession.setActionHandler(action, fn); } catch (_e) { /* 动作不支持 */ }
    };
    set('play', () => hooks.togglePlay());
    set('pause', () => hooks.togglePlay());
    set('nexttrack', () => hooks.next());
    set('previoustrack', () => hooks.prev());
    set('seekto', (d) => {
      if (d && d.seekTime != null && Number.isFinite(d.seekTime)) hooks.seekTo(d.seekTime);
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
    if (!force && now - lastSyncAt < 300) return;
    lastSyncAt = now;
    const song = player.current;
    const key = song ? songKey(song) : '';
    const changed = key !== lastSyncedKey;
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
      payload.title = song ? song.title : t('player.playing');
      payload.artist = song ? (song.artist || t('pl.row.unknownArtist')) : '—';
      payload.cover = song?.cover || '';
      payload.quality = player.quality;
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
      dl.lyrics = forDesktop();
      dl.title = song?.title || '';
    }
    void callSafe('syncDesktopLyric', [dl], null);
    if (changed) lastSyncedKey = key;
    updateMediaSession(song, changed);
  }


  const spectrumBins = new Uint8Array(128);
  let spectrumTimer: ReturnType<typeof setInterval> | null = null;

  function copySoundingFrequency(): Uint8Array | null {
    if (!player.playing) return null;
    const parts: { id: string; weight: number }[] = [];
    const consider = (el: HTMLAudioElement | null): void => {
      if (!el || el.paused || !el.src || el.muted) return;
      const weight = hooks.spectrum.gainOf(el);
      if (!(weight > 0)) return;
      const id = hooks.spectrum.elementId(el);
      if (parts.some((part) => part.id === id)) return;
      parts.push({ id, weight });
    };
    for (const el of hooks.spectrum.elements()) consider(el);
    if (!parts.length) return null;
    if (parts.length === 1) {
      spectrumBins.fill(0);
      return hooks.spectrum.copyFrequency(parts[0].id, spectrumBins) ? spectrumBins : null;
    }
    const chunks: { bytes: Uint8Array; weight: number }[] = [];
    const tmp = new Uint8Array(spectrumBins.length);
    for (let i = 0; i < parts.length; i++) {
      tmp.fill(0);
      if (!hooks.spectrum.copyFrequency(parts[i].id, tmp)) continue;
      chunks.push({ bytes: tmp.slice(), weight: parts[i].weight });
    }
    if (!mixFrequencyChunks(chunks, spectrumBins)) return null;
    return spectrumBins;
  }

  function stopSpectrumFeed(): void {
    if (spectrumTimer != null) {
      clearInterval(spectrumTimer);
      spectrumTimer = null;
    }
  }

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

  function forgetSong(): void {
    lastSyncedKey = '';
  }

  function forceSyncOutputs(): void {
    lastSyncedKey = OUTPUT_UNSYNCED;
    syncOutputs(true);
  }

  function setDesktopStage(on: boolean): void {
    const next = !!on;
    player.desktopStage = next;
    syncSpectrumFeed();
    if (next) {
      void callSafe('openDesktopLyric', ['stage'], null).then(() => forceSyncOutputs());
      return;
    }
    void callSafe('openDesktopLyric', ['off'], null);
  }

  function openDesktopLyricWindow(): void {
    player.desktopStage = false;
    syncSpectrumFeed();
    void callSafe('openDesktopLyric', ['lyric'], null).then(() => forceSyncOutputs());
  }

  function initOutputSync(): void {
    if (outputSyncReady) return;
    outputSyncReady = true;
    ensureLyricPerformanceLoop();
    on('onSyncDesktopLyric', (data?: { closed?: boolean }) => {
      if (data && data.closed) {
        player.desktopStage = false;
        syncSpectrumFeed();
        return;
      }
      forceSyncOutputs();
    });
    on('onSyncMiniPlayer', () => forceSyncOutputs());
    on('onMiniNext', () => hooks.next());
    on('onMiniPrev', () => hooks.prev());
    on('onMiniTogglePlay', () => hooks.togglePlay());
  }

  watch(() => lyricsState.items, () => {
    lastSyncedKey = '';
    syncOutputs(true);
  });
  watch(() => player.playing, () => {
    syncOutputs(true);
    syncSpectrumFeed();
  });
  watch(() => player.coverParticles, () => {
    if (outputSyncReady) syncOutputs(true);
  });
  watch(() => player.spectrumAtmosphere, () => {
    if (outputSyncReady) syncOutputs(true);
    syncSpectrumFeed();
  });

  return {
    syncOutputs,
    copySoundingFrequency,
    forgetSong,
    forceSyncOutputs,
    setDesktopStage,
    openDesktopLyricWindow,
    initOutputSync,
    bindMediaHandlers,
  };
}
