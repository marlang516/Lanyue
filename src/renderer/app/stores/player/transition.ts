import { decideCrossfade, decideTrackTransition } from '../../core/crossfade';
import { neighborIndex, prepKey } from '../../core/skipPrep';
import type { Song } from '../../core/song';
import type { CrossfadeRuntime } from './fade';

export interface CrossfadeSession {
  fromEl: HTMLAudioElement;
  toEl: HTMLAudioElement;
  toSong: Song;
  toIndex: number;
  fromSong: Song | null;
  fromIndex: number;
  metaSwapped: boolean;
}

interface TransitionPlayer {
  queue: Song[];
  queueIdx: number;
  current: Song | null;
  progress: number;
  duration: number;
  playing: boolean;
  error: string | number;
  rate: number;
  mode: string;
  crossfadeMs: number;
  singleSourceHandoff: boolean;
  quality: string;
}

export interface TransitionDeps {
  player: TransitionPlayer;
  getActive(): HTMLAudioElement | null;
  setActive(el: HTMLAudioElement | null): void;
  bumpRequest(): void;
  elementId(el: HTMLAudioElement): string;
  byId(id: string): HTMLAudioElement | undefined;
  setGain(el: HTMLAudioElement, gain: number): void;
  applyAudibleVolume(el: HTMLAudioElement | null): void;
  park(el: HTMLAudioElement | null): void;
  handoff(fromId: string, toId: string, options: { prepare?: (el: HTMLAudioElement) => void }): { ok: boolean; play?: Promise<void> | null };
  ownerKey(el: HTMLAudioElement): string | undefined;
  remainingMs(el: HTMLAudioElement): number | null;
  buffered(song: Song, quality: string): HTMLAudioElement | null;
  publishNotedSource(song: Song): void;
  loadLyrics(song: Song): void;
  addRecent(song: Song): void;
  forgetSong(): void;
  syncOutputs(force?: boolean): void;
  armNeighbors(song: Song | null): void;
  next(auto?: boolean): void;
  playSong(song: Song, request: { index: number; forceHard?: boolean }): void;
  isBenign(e: unknown): boolean;
  resumeError(e: unknown): void;
  fade(): CrossfadeRuntime;
}

export interface Transitions {
  session: CrossfadeSession | null;
  sealed: boolean;
  opening: HTMLAudioElement | null;
  cold: boolean;
  isFading(el: HTMLAudioElement): boolean;
  isIncoming(el: HTMLAudioElement): boolean;
  isOpening(el: HTMLAudioElement): boolean;
  collapse(keep: 'from' | 'to' | 'none', opts?: { pause?: boolean }): void;
  tryBegin(song: Song, index: number): boolean;
  maybeAuto(el: HTMLAudioElement): void;
  onPrimary(id: string): void;
  onRelease(id: string): void;
  onMetadataSwap(): void;
}

export function createTransitions(deps: TransitionDeps): Transitions {
  let session: CrossfadeSession | null = null;
  let sealed = false;
  let opening: HTMLAudioElement | null = null;
  let cold = false;

  function indexOfElement(el: HTMLAudioElement): number {
    const key = deps.ownerKey(el);
    if (!key) return -1;
    return deps.player.queue.findIndex((song) => prepKey(song, deps.player.quality) === key);
  }

  function commit(song: Song, index: number, el: HTMLAudioElement | null): void {
    if (index >= 0 && index < deps.player.queue.length) deps.player.queueIdx = index;
    deps.player.current = song;
    deps.player.progress = el ? (el.currentTime || 0) : 0;
    if (el && Number.isFinite(el.duration) && el.duration > 0) deps.player.duration = el.duration;
    else deps.player.duration = (Number(song.duration) || 0) / 1000;
    deps.player.playing = true;
    deps.player.error = '';
    deps.publishNotedSource(song);
    deps.loadLyrics(song);
    deps.addRecent(song);
    deps.forgetSong();
    deps.syncOutputs(true);
    deps.armNeighbors(song);
  }

  function onPrimary(id: string): void {
    if (!session) return;
    const el = deps.byId(id) || session.toEl;
    deps.setActive(el);
    el.muted = false;
    deps.setGain(el, 1);
    deps.applyAudibleVolume(el);
    el.playbackRate = deps.player.rate;
    if (!session.metaSwapped) {
      session.metaSwapped = true;
      commit(session.toSong, session.toIndex, el);
    }
    deps.player.playing = !el.paused;
    deps.player.progress = el.currentTime || 0;
    if (Number.isFinite(el.duration) && el.duration > 0) deps.player.duration = el.duration;
  }

  function onRelease(id: string): void {
    const current = session;
    const el = deps.byId(id);
    session = null;
    const active = deps.getActive();
    if (el && el !== active) deps.park(el);
    deps.armNeighbors(null);
    if (current && current.toEl.ended) deps.next(true);
  }

  function onMetadataSwap(): void {
    if (!session || session.metaSwapped) return;
    session.metaSwapped = true;
    commit(session.toSong, session.toIndex, session.toEl);
  }

  function collapse(keep: 'from' | 'to' | 'none', opts: { pause?: boolean } = {}): void {
    const current = session;
    if (!current) return;
    session = null;
    deps.fade().abort('collapse');
    const keepEl = keep === 'to' ? current.toEl : keep === 'from' ? current.fromEl : null;
    for (const el of [current.fromEl, current.toEl]) {
      if (el && el !== keepEl) deps.park(el);
    }
    if (!keepEl) {
      deps.player.playing = false;
      return;
    }
    keepEl.muted = false;
    deps.setGain(keepEl, 1);
    deps.applyAudibleVolume(keepEl);
    keepEl.playbackRate = deps.player.rate;
    deps.setActive(keepEl);
    if (keep === 'to' && !current.metaSwapped) {
      commit(current.toSong, current.toIndex, keepEl);
    } else if (keep === 'from') {
      const idx = current.fromIndex >= 0 ? current.fromIndex : indexOfElement(current.fromEl);
      if (current.metaSwapped && current.fromSong) {
        deps.player.current = current.fromSong;
        if (idx >= 0) deps.player.queueIdx = idx;
        deps.player.progress = keepEl.currentTime || 0;
        deps.forgetSong();
        deps.syncOutputs(true);
      } else if (idx >= 0) {
        deps.player.queueIdx = idx;
      }
    }
    if (opts.pause) {
      try { keepEl.pause(); } catch { /* already paused */ }
      deps.player.playing = false;
      return;
    }
    if (keepEl.paused) {
      const pending = keepEl.play();
      if (pending && typeof pending.catch === 'function') {
        pending.catch((e) => { if (!deps.isBenign(e)) deps.resumeError(e); });
      }
    }
    deps.player.playing = true;
  }

  function begin(fromEl: HTMLAudioElement, toEl: HTMLAudioElement, song: Song, index: number, fadeOutMs: number, fadeInMs: number): void {
    deps.bumpRequest();
    session = {
      fromEl,
      toEl,
      toSong: song,
      toIndex: index,
      fromSong: deps.player.current,
      fromIndex: indexOfElement(fromEl),
      metaSwapped: false,
    };
    toEl.muted = false;
    toEl.playbackRate = deps.player.rate;
    try {
      if (toEl.currentTime !== 0) toEl.currentTime = 0;
    } catch { /* metadata not ready */ }
    deps.setGain(toEl, 0);
    deps.applyAudibleVolume(toEl);
    const pending = toEl.play();
    if (pending && typeof pending.then === 'function') {
      pending.catch((e) => {
        if (!session || session.toEl !== toEl) return;
        if (deps.isBenign(e)) return;
        collapse('from');
        deps.playSong(song, { index, forceHard: true });
      });
    }
    deps.fade().start({ fromId: deps.elementId(fromEl), toId: deps.elementId(toEl), fadeOutMs, fadeInMs, preloadOk: true });
  }

  function beginHandoff(fromEl: HTMLAudioElement, toEl: HTMLAudioElement, song: Song, index: number): boolean {
    opening = toEl;
    sealed = true;
    try {
      const result = deps.handoff(deps.elementId(fromEl), deps.elementId(toEl), {
        prepare: (el) => {
          el.playbackRate = deps.player.rate;
          try {
            if (el.currentTime !== 0) el.currentTime = 0;
          } catch { /* metadata not ready */ }
        },
      });
      if (!result.ok) return false;
      deps.bumpRequest();
      deps.setActive(toEl);
      commit(song, index, toEl);
      const pending = result.play;
      if (pending && typeof pending.then === 'function') {
        pending.catch((e: unknown) => {
          if (deps.getActive() !== toEl) return;
          if (deps.isBenign(e)) return;
          deps.playSong(song, { index, forceHard: true });
        });
      }
      return true;
    } finally {
      opening = null;
      sealed = false;
    }
  }

  function tryBegin(song: Song, index: number): boolean {
    const fromEl = deps.getActive();
    if (!fromEl || !fromEl.src || fromEl.error || fromEl.paused) return false;
    const incoming = deps.buffered(song, deps.player.quality);
    if (!incoming || incoming === fromEl || incoming.error) return false;
    const remainingMs = deps.remainingMs(fromEl);
    if (deps.player.singleSourceHandoff) {
      const decision = decideTrackTransition({
        handoff: true,
        fadeMs: deps.player.crossfadeMs,
        preloadOk: true,
        remainingMs,
        sameStream: false,
        predictable: deps.player.mode !== 'shuffle',
        trigger: 'manual',
      });
      if (decision.mode !== 'handoff') return false;
      return beginHandoff(fromEl, incoming, song, index);
    }
    if (!deps.fade().usesFade()) return false;
    const decision = decideCrossfade({
      fadeMs: deps.player.crossfadeMs,
      enabled: deps.player.crossfadeMs > 0,
      preloadOk: true,
      remainingMs,
      sameStream: false,
      predictable: deps.player.mode !== 'shuffle',
      trigger: 'manual',
    });
    if (decision.mode !== 'none') return false;
    begin(fromEl, incoming, song, index, decision.fadeOutMs, decision.fadeInMs);
    return true;
  }

  function maybeAuto(el: HTMLAudioElement): void {
    if (sealed || session || el !== deps.getActive() || el.paused) return;
    if (deps.player.mode === 'shuffle' || deps.player.mode === 'single') return;
    if (!deps.player.singleSourceHandoff && !(deps.player.crossfadeMs > 0)) return;
    const idx = neighborIndex(deps.player.queue.length, deps.player.queueIdx, deps.player.mode as 'order', 1);
    if (idx == null) return;
    const song = deps.player.queue[idx];
    if (!song) return;
    const incoming = deps.buffered(song, deps.player.quality);
    if (!incoming || incoming === el || incoming.error) return;
    const remainingMs = deps.remainingMs(el);
    if (deps.player.singleSourceHandoff) {
      const decision = decideTrackTransition({
        handoff: true,
        fadeMs: deps.player.crossfadeMs,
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
    if (!deps.fade().usesFade()) return;
    const decision = decideCrossfade({
      fadeMs: deps.player.crossfadeMs,
      enabled: true,
      preloadOk: true,
      remainingMs,
      sameStream: false,
      predictable: true,
      trigger: 'auto',
    });
    if (decision.mode !== 'none') return;
    begin(el, incoming, song, idx, decision.fadeOutMs, decision.fadeInMs);
  }

  return {
    get session() { return session; },
    get sealed() { return sealed; },
    get opening() { return opening; },
    set opening(el) { opening = el; },
    get cold() { return cold; },
    set cold(value) { cold = value; },
    isFading(el) { return !!(session && (el === session.fromEl || el === session.toEl)); },
    isIncoming(el) { return !!(session && el === session.toEl); },
    isOpening(el) { return el === opening; },
    collapse,
    tryBegin,
    maybeAuto,
    onPrimary,
    onRelease,
    onMetadataSwap,
  };
}
