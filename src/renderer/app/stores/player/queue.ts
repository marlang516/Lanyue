import { watch } from 'vue';
import { callSafe } from '../../core/bridge';
import { getPrefBool } from '../../core/prefs';
import { normalizeSong } from '../../core/song';
import type { Song } from '../../core/song';
import { pickHeartbeatSongs, slimHeartbeatSong } from '../../core/heartbeatPick';
import type { HeartbeatSongLike, HeartbeatSongSlim } from '../../core/heartbeatPick';
import { toast } from '../../core/toast';
import type { PlayMode, PlayQueueSnapshot } from '../types';

export interface PlayerQueueState {
  queue: Song[];
  queueIdx: number;
  current: Song | null;
  playSource: string;
  playing: boolean;
  mode: PlayMode;
  duration: number;
  progress: number;
}

export interface PlayerQueueHooks {
  activeElement(): { src?: string } | null;
  armNeighbors(song: Song | null): void;
  invalidatePrep(): void;
  settleCrossfade(): void;
  abortCrossfade(): void;
  manualSkipCrossfade(): number | null;
  autoAdvanceBlocked(): boolean;
  replayActive(): boolean;
  playAt(index: number): void;
  noteRestored(song: Song): void;
}

const HEARTBEAT_PREF_KEY = 'heartbeatEnabled';
const HEARTBEAT_LIMIT = 30;
const HEARTBEAT_COOLDOWN_MS = 60_000;

interface HeartbeatReply {
  ok?: unknown;
  songs?: unknown;
}

export interface PlayerQueueApi {
  setQueue(list: unknown, index?: number): void;
  cycleMode(): PlayMode;
  next(auto?: boolean): void;
  prev(): void;
  removeFromQueue(index: number): void;
  clearQueue(): void;
  appendToQueue(songs: unknown): number;
  persistQueue(): Promise<void>;
  restoreQueue(): Promise<void>;
  refillPlayQueue(): Promise<number>;
  resetHeartbeatState(): void;
}

export function createPlayerQueue(player: PlayerQueueState, hooks: PlayerQueueHooks): PlayerQueueApi {
  let heartbeatBusy = false;
  let heartbeatLastAt = 0;

  function armCurrentNeighbor(): void {
    const active = hooks.activeElement();
    if (active && active.src) hooks.armNeighbors(player.queue[player.queueIdx] || null);
  }

  function pickIndex(dir: number): number {
    const n = player.queue.length;
    if (!n) return -1;
    if (player.mode === 'shuffle') {
      if (n === 1) return 0;
      let i = player.queueIdx;
      while (i === player.queueIdx) i = Math.floor(Math.random() * n);
      return i;
    }
    if (player.mode === 'single') return player.queueIdx;
    const nextIdx = player.queueIdx + dir;
    if (nextIdx < 0) return player.mode === 'list-loop' ? n - 1 : 0;
    if (nextIdx >= n) return player.mode === 'list-loop' ? 0 : n - 1;
    return nextIdx;
  }

  function setQueue(list: unknown, index = 0): void {
    player.queue = (Array.isArray(list) ? list : []).map(normalizeSong).filter((s): s is Song => s !== null);
    player.queueIdx = Math.max(0, Math.min(index, player.queue.length - 1));
    armCurrentNeighbor();
  }

  function cycleMode(): PlayMode {
    hooks.settleCrossfade();
    const order: PlayMode[] = ['order', 'list-loop', 'single', 'shuffle'];
    const i = order.indexOf(player.mode);
    player.mode = order[(i + 1) % order.length];
    armCurrentNeighbor();
    return player.mode;
  }

  function appendToQueue(songs: unknown): number {
    const list = (Array.isArray(songs) ? songs : [songs])
      .map(normalizeSong)
      .filter((s): s is Song => s !== null);
    if (!list.length) return 0;
    player.queue.push(...list);
    if (player.queueIdx < 0) player.queueIdx = 0;
    armCurrentNeighbor();
    return list.length;
  }

  async function showHeartbeatToast(n: number): Promise<void> {
    try {
      const { t } = await import('../../core/i18n');
      toast.info(t('heartbeat.added', { n }), 3000);
    } catch {
      // 取词失败不打断续播
    }
  }

  async function refillPlayQueue(): Promise<number> {
    if (heartbeatBusy) return 0;
    if (Date.now() - heartbeatLastAt < HEARTBEAT_COOLDOWN_MS) return 0;
    heartbeatBusy = true;
    try {
      const enabled = await getPrefBool(HEARTBEAT_PREF_KEY, false);
      if (!enabled) return 0;
      const current = player.current || player.queue[player.queueIdx] || null;
      const exclude = player.queue
        .slice(-500)
        .map((s) => slimHeartbeatSong(s))
        .filter((s): s is HeartbeatSongSlim => s !== null);
      const reply = await callSafe<HeartbeatReply | null, null>('generateHeartbeat', [{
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
      const added = appendToQueue(fresh);
      heartbeatLastAt = Date.now();
      if (added > 0) void showHeartbeatToast(added);
      return added;
    } catch (e) {
      console.warn('[heartbeat] 追加失败:', e);
      heartbeatLastAt = Date.now();
      return 0;
    } finally {
      heartbeatBusy = false;
    }
  }

  async function continueAfterQueueEnd(): Promise<void> {
    const before = player.queue.length;
    const added = await refillPlayQueue();
    if (added <= 0) {
      player.playing = false;
      return;
    }
    const first = before;
    if (first < 0 || first >= player.queue.length) {
      player.playing = false;
      return;
    }
    player.queueIdx = first;
    hooks.playAt(first);
  }

  function next(auto = false): void {
    if (auto && hooks.autoAdvanceBlocked()) return;
    const skippedTo = hooks.manualSkipCrossfade();
    if (skippedTo != null && !auto) player.queueIdx = skippedTo;
    if (auto && hooks.replayActive()) return;
    const idx = pickIndex(1);
    if (idx < 0) { player.playing = false; return; }
    if (idx === player.queueIdx && player.mode !== 'single') {
      if (player.mode === 'order' && player.queueIdx === player.queue.length - 1) {
        void continueAfterQueueEnd();
        return;
      }
      player.playing = false;
      return;
    }
    hooks.playAt(idx);
  }

  function prev(): void {
    const skippedTo = hooks.manualSkipCrossfade();
    if (skippedTo != null) player.queueIdx = skippedTo;
    const idx = pickIndex(-1);
    if (idx < 0) return;
    hooks.playAt(idx);
  }

  function removeFromQueue(index: number): void {
    hooks.settleCrossfade();
    if (index < 0 || index >= player.queue.length) return;
    const wasCurrent = index === player.queueIdx;
    player.queue.splice(index, 1);
    if (!player.queue.length) {
      player.queueIdx = -1;
      player.current = null;
      player.playSource = '';
      hooks.invalidatePrep();
      return;
    }
    if (index < player.queueIdx) player.queueIdx -= 1;
    else if (wasCurrent) player.queueIdx = Math.min(index, player.queue.length - 1);
    armCurrentNeighbor();
  }

  function clearQueue(): void {
    hooks.abortCrossfade();
    player.queue.splice(0);
    player.queueIdx = -1;
    hooks.invalidatePrep();
  }

  async function persistQueue(): Promise<void> {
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
          ...(altOk ? {
            _altSource: {
              source: String((alt as { source?: unknown }).source),
              id: String((alt as { id?: unknown }).id),
            },
          } : {}),
        };
      }),
      playIdx: player.queueIdx,
    }], null);
  }

  async function restoreQueue(): Promise<void> {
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
      hooks.noteRestored(cur);
      player.duration = (Number(cur.duration) || 0) / 1000;
      player.progress = 0;
    }
  }

  watch(() => [player.queue.length, player.queueIdx], () => { void persistQueue(); });

  return {
    setQueue,
    cycleMode,
    next,
    prev,
    removeFromQueue,
    clearQueue,
    appendToQueue,
    persistQueue,
    restoreQueue,
    refillPlayQueue,
    resetHeartbeatState() {
      heartbeatBusy = false;
      heartbeatLastAt = 0;
    },
  };
}
