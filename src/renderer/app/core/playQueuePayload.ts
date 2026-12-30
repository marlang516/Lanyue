/**
 * core/playQueuePayload.ts —— 播放队列落盘载荷构造（纯函数）
 *
 * 从 stores/player.ts 的 persistQueue 抽离：主进程 savePlayQueue 的入参契约
 * 只带队列项白名单字段，_altSource 仅在 source/id 都存在时写入，filePath 仅在
 * 非空时写入，进度秒数统一走 clampProgressSec。不触碰响应式状态与 IPC。
 */
import { clampProgressSec } from './resumePoint';
import type { Song } from './song';

export interface PersistedAltSource {
  source: string;
  id: string;
}

export interface PersistedQueueSong {
  id: string;
  source: string;
  title: string;
  artist: string;
  album: string;
  duration: number;
  cover: string;
  filePath?: string;
  _altSource?: PersistedAltSource;
}

export interface PlayQueuePayload {
  queue: PersistedQueueSong[];
  playIdx: number;
  progressSec: number;
}

/** 单首队列项 → 落盘白名单形状（不把整个 Song 的未知字段写进磁盘） */
export function persistedQueueSong(s: Song): PersistedQueueSong {
  const alt = s._altSource as { source?: unknown; id?: unknown } | undefined;
  const altOk = !!(alt && typeof alt === 'object' && alt.source != null && alt.id != null);
  return {
    id: s.id,
    source: s.source,
    title: s.title,
    artist: s.artist,
    album: s.album,
    duration: s.duration,
    cover: s.cover,
    ...(s.filePath ? { filePath: s.filePath } : {}),
    ...(altOk ? {
      _altSource: {
        source: String(alt.source),
        id: String(alt.id),
      },
    } : {}),
  };
}

/** savePlayQueue 调用载荷 */
export function buildPlayQueuePayload(
  queue: readonly Song[],
  playIdx: number,
  progressSec: unknown,
): PlayQueuePayload {
  return {
    queue: queue.map(persistedQueueSong),
    playIdx,
    progressSec: clampProgressSec(progressSec),
  };
}
