/**
 * core/heartbeatPick.ts —— 心动模式：纯过滤逻辑（零 import，可在 node:test 里直接跑）
 *
 * 与接线层（stores/player.ts）分开，是为了让「哪些歌能进队列」这条判据只有一份：
 * 主进程返回的候选可能和现有队列重叠、可能缺 id/source，过滤规则不能被
 * 网络代码或 DOM 代码顺手改写。
 */

/**
 * 候选歌曲：只关心 id / source / title / artist / album 这几个字段。
 * 字段一律按 unknown 收：主进程回什么形状都要能安全地判空，不预设类型。
 */
export interface HeartbeatSongLike {
  id?: unknown;
  source?: unknown;
  title?: unknown;
  artist?: unknown;
  album?: unknown;
}

/**
 * 送过 IPC 的瘦身歌曲：契约只声明这些字段，多送会被拒。
 * 可选字段缺失时值为 undefined —— 契约把 undefined 当「未提供」，
 * 但 null 会被判成类型不符，所以这里一律用 undefined。
 */
export interface HeartbeatSongSlim {
  id: unknown;
  title?: string;
  artist?: string;
  album?: string;
  source?: string;
}

/** 队列/候选的统一键：source:id。缺任一项返回空串（不可播放，直接丢） */
export function heartbeatSongKey(song: HeartbeatSongLike | null | undefined): string {
  if (!song || song.id === null || song.id === undefined) return '';
  if (song.source === null || song.source === undefined || song.source === '') return '';
  return `${song.source as string}:${song.id as string}`;
}

/** 只把播放链路需要的最小字段送过 IPC（契约只声明这些字段，多送会被拒） */
export function slimHeartbeatSong(song: HeartbeatSongLike | null | undefined): HeartbeatSongSlim | null {
  if (!song || typeof song !== 'object') return null;
  const out: HeartbeatSongSlim = {
    id: song.id,
    title: song.title === undefined ? undefined : String(song.title),
    artist: song.artist === undefined ? undefined : String(song.artist),
    album: song.album === undefined ? undefined : String(song.album),
    source: song.source === undefined ? undefined : String(song.source),
  };
  return heartbeatSongKey(out) ? out : null;
}

/**
 * 从候选里挑出「队列里还没有的」歌（保持候选顺序）。
 * @param existing 当前队列
 * @param incoming 主进程返回的候选
 * @param limit 最多取几首
 */
export function pickHeartbeatSongs(
  existing: HeartbeatSongLike[] | null | undefined,
  incoming: HeartbeatSongLike[] | null | undefined,
  limit = 30,
): HeartbeatSongLike[] {
  const cap = Number.isFinite(limit) ? Math.max(0, Math.trunc(limit)) : 30;
  const seen = new Set<string>();
  for (const s of Array.isArray(existing) ? existing : []) {
    const k = heartbeatSongKey(s);
    if (k) seen.add(k);
  }
  const out: HeartbeatSongLike[] = [];
  for (const s of Array.isArray(incoming) ? incoming : []) {
    const k = heartbeatSongKey(s);
    if (!k || seen.has(k)) continue;
    seen.add(k);
    out.push(s);
    if (out.length >= cap) break;
  }
  return out;
}

/** 顺序播放走到队尾：开关开着就自动续，否则只给一次手动续播。 */
export function queueEndAction(heartbeatOn: boolean): 'refill' | 'offer' {
  return heartbeatOn ? 'refill' : 'offer';
}

