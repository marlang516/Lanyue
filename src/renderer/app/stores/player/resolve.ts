import { createPlayableResolver } from '../../core/wire';
import { playingSourceId } from '../../core/playerSourceBadge';
import { prepKey } from '../../core/skipPrep';
import type { Song } from '../../core/song';

export interface PlayableHit {
  fileUrl?: string;
  error?: string;
  source?: string;
  matchedSong?: { source?: string; id?: string } | null;
  degradedLocal?: boolean;
  fromAltMemory?: boolean;
}

export interface PlaybackResolver {
  resolvePlayable: (
    song: Song,
    quality: string,
    options?: { allowToggleSource?: boolean; avoidSource?: string } | null,
  ) => Promise<PlayableHit>;
  notePlaySource: (
    song: Song,
    resolved: {
      source?: string;
      fileUrl?: string;
      degradedLocal?: boolean;
      error?: string;
      matchedSong?: { source?: unknown; id?: unknown } | null;
    } | null,
    publish: boolean,
  ) => void;
  publishNotedSource: (song: Song) => void;
}

export function createPlaybackResolver(options: {
  invoke: (method: string, ...args: unknown[]) => Promise<unknown>;
  quality: () => string;
  setPlaySource: (id: string) => void;
}): PlaybackResolver {
  const sourceByKey = new Map<string, string>();
  const resolvePlayable = createPlayableResolver({
    invoke: options.invoke,
  }) as PlaybackResolver['resolvePlayable'];

  function rememberMatched(song: Song, matched: { source?: unknown; id?: unknown } | null | undefined): void {
    if (!matched || matched.source == null || matched.id == null) return;
    if (String(matched.source).trim() === '' || String(matched.id).trim() === '') return;
    song._altSource = { source: String(matched.source), id: String(matched.id) };
  }

  function notePlaySource(
    song: Song,
    resolved: Parameters<PlaybackResolver['notePlaySource']>[1],
    publish: boolean,
  ): void {
    const id = playingSourceId(song, resolved);
    const key = prepKey(song, options.quality());
    if (key && id) sourceByKey.set(key, id);
    if (resolved) rememberMatched(song, resolved.matchedSong);
    if (publish && id) options.setPlaySource(id);
  }

  function publishNotedSource(song: Song): void {
    const key = prepKey(song, options.quality());
    const noted = key ? sourceByKey.get(key) : '';
    options.setPlaySource(noted || playingSourceId(song, song.filePath ? { fileUrl: 'file:' } : null));
  }

  return { resolvePlayable, notePlaySource, publishNotedSource };
}
