/**
 * stores/player/queue.ts —— 播放队列的纯数据操作
 *
 * 从 stores/player.ts 抽出的无 audio 依赖部分：歌曲归一、插入/撤销的位置与
 * 计数、下标夹紧、队列持久化快照的编解码。这里不碰 <audio>、IPC、响应式状态，
 * 只对传入数据作答，可直接单测；起播、预热、落盘等副作用仍留在 player.ts。
 */
import { normalizeSongs, songKey } from '../../core/song';
import type { Song } from '../../core/song';

/** 单首或数组输入 → 归一后的歌曲列表（丢弃不可归一的项） */
export function normalizeQueueSongs(input: unknown): Song[] {
  return normalizeSongs(Array.isArray(input) ? input : [input]);
}

/** 下标夹到 [0, length - 1]；空队列按 0 处理（与旧 setQueue / restoreQueue 一致） */
export function clampQueueIndex(index: number, length: number): number {
  return Math.max(0, Math.min(index, length - 1));
}

/** 追加后的队列指针：空队列（<0）首次追加落到 0，其余不动 */
export function queueIdxAfterAppend(queueIdx: number, added: number): number {
  return queueIdx < 0 && added > 0 ? 0 : queueIdx;
}

/** 「下一首播放」的插入位置：当前项之后，没有当前项（<0）则队首 */
export function playNextInsertIndex(queueIdx: number): number {
  return Math.max(0, queueIdx + 1);
}

/** 「下一首播放」撤销：从 at 起连续匹配 wanted 的条目数（只数不改队列） */
export function playNextUndoCount(
  queue: readonly Song[],
  at: number,
  wantedKeys: readonly string[],
): number {
  let count = 0;
  for (let i = 0; i < wantedKeys.length; i++) {
    const cur = queue[at + i];
    if (!cur || songKey(cur) !== wantedKeys[i]) break;
    count += 1;
  }
  return count;
}

/** 按 songKey 找队列项；空 key 视为没有目标 */
export function findQueueIndexByKey(queue: readonly Song[], key: string): number {
  if (!key) return -1;
  return queue.findIndex((s) => songKey(s) === key);
}

/** 持久化用的歌曲形状（契约 save-play-queue 只收这些字段） */
export interface PersistedQueueSong {
  id: string;
  source: string;
  title: string;
  artist: string;
  album: string;
  duration: number;
  cover: string;
  filePath?: string;
  replayGainTrackDb?: unknown;
  replayGainAlbumDb?: unknown;
  replayGainTrackPeak?: unknown;
  replayGainAlbumPeak?: unknown;
  _altSource?: { source: string; id: string };
}

/** 队列 → 落盘快照里的歌曲列表（缺省的可选字段不带，避免契约判类型不符） */
export function serializeQueueForSave(queue: readonly Song[]): PersistedQueueSong[] {
  return queue.map((s) => {
    const alt = s._altSource;
    const altOk = alt && typeof alt === 'object'
      && (alt as { source?: unknown }).source != null
      && (alt as { id?: unknown }).id != null;
    return {
      id: s.id,
      source: s.source,
      title: s.title,
      artist: s.artist,
      album: s.album,
      duration: s.duration,
      cover: s.cover,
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
  });
}

/** 主进程 load-play-queue 的回包（字段一律按 unknown 收） */
export interface QueueSnapshot {
  queue?: unknown;
  playIdx?: unknown;
  progressSec?: unknown;
}

export interface RestoredQueue {
  queue: Song[];
  queueIdx: number;
  current: Song | null;
}

/**
 * 落盘快照 → 可用的队列与指针。
 * 快照里没有歌（或全是不可归一的垃圾）时返回 null，调用方保持现状。
 */
export function restoreQueueSnapshot(snapshot: QueueSnapshot | null | undefined): RestoredQueue | null {
  const list: unknown[] = snapshot && Array.isArray(snapshot.queue) ? snapshot.queue : [];
  if (!list.length) return null;
  const queue = normalizeSongs(list);
  const queueIdx = queue.length
    ? clampQueueIndex(Number(snapshot && snapshot.playIdx) || 0, queue.length)
    : 0;
  return { queue, queueIdx, current: queue[queueIdx] ?? null };
}
