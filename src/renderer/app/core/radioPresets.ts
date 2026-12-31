/**
 * core/radioPresets.ts —— 场景电台 / 搜索预设（按曲风与场景）
 *
 * 预设表是唯一事实来源：搜索页的预设词条与场景电台共用同一份。
 * keywords 是发给平台搜索的检索词（数据，不是界面文案）：第一个也是
 * 搜索预设点击时直接搜的词；电台会按顺序轮换全部关键词并逐页取歌。
 */
import { normalizeSong, songKey } from './song';
import type { Song } from './song';

export type RadioPresetKind = 'genre' | 'scene';

export interface RadioPreset {
  id: string;
  kind: RadioPresetKind;
  labelKey: string;
  icon: string;
  keywords: readonly string[];
}

/** 曲风（10 个） */
export const GENRE_PRESETS: readonly RadioPreset[] = Object.freeze([
  { id: 'pop', kind: 'genre', labelKey: 'radio.preset.pop', icon: 'music', keywords: ['华语流行', '流行音乐', '热门流行'] },
  { id: 'rock', kind: 'genre', labelKey: 'radio.preset.rock', icon: 'equalizer', keywords: ['摇滚', '经典摇滚', '摇滚乐队'] },
  { id: 'folk', kind: 'genre', labelKey: 'radio.preset.folk', icon: 'mic', keywords: ['民谣', '校园民谣', '民谣吉他'] },
  { id: 'guofeng', kind: 'genre', labelKey: 'radio.preset.guofeng', icon: 'sparkle', keywords: ['国风', '古风', '中国风'] },
  { id: 'rap', kind: 'genre', labelKey: 'radio.preset.rap', icon: 'sparkle', keywords: ['说唱', '中文说唱', '嘻哈'] },
  { id: 'electronic', kind: 'genre', labelKey: 'radio.preset.electronic', icon: 'equalizer', keywords: ['电子音乐', '电音', 'EDM'] },
  { id: 'rnb', kind: 'genre', labelKey: 'radio.preset.rnb', icon: 'heart', keywords: ['R&B', '节奏布鲁斯', '灵魂乐'] },
  { id: 'jazz', kind: 'genre', labelKey: 'radio.preset.jazz', icon: 'disc', keywords: ['爵士', '爵士乐', '蓝调'] },
  { id: 'classical', kind: 'genre', labelKey: 'radio.preset.classical', icon: 'star', keywords: ['古典音乐', '钢琴曲', '交响乐'] },
  { id: 'cantonese', kind: 'genre', labelKey: 'radio.preset.cantonese', icon: 'music', keywords: ['粤语金曲', '粤语经典', '港乐'] },
]);

/** 场景（8 个） */
export const SCENE_PRESETS: readonly RadioPreset[] = Object.freeze([
  { id: 'commute', kind: 'scene', labelKey: 'radio.preset.commute', icon: 'car', keywords: ['轻松流行', '轻快歌曲', '流行'] },
  { id: 'focus', kind: 'scene', labelKey: 'radio.preset.focus', icon: 'book', keywords: ['轻音乐', '纯音乐', '钢琴曲'] },
  { id: 'sleep', kind: 'scene', labelKey: 'radio.preset.sleep', icon: 'moon', keywords: ['助眠', '轻音乐', '催眠曲'] },
  { id: 'workout', kind: 'scene', labelKey: 'radio.preset.workout', icon: 'dumbbell', keywords: ['励志歌曲', '电子音乐', '摇滚'] },
  { id: 'cafe', kind: 'scene', labelKey: 'radio.preset.cafe', icon: 'coffee', keywords: ['咖啡馆', '爵士', '民谣'] },
  { id: 'party', kind: 'scene', labelKey: 'radio.preset.party', icon: 'sparkle', keywords: ['派对', '舞曲', 'DJ'] },
  { id: 'rain', kind: 'scene', labelKey: 'radio.preset.rain', icon: 'cloud', keywords: ['雨天', '抒情', '民谣'] },
  { id: 'nostalgia', kind: 'scene', labelKey: 'radio.preset.nostalgia', icon: 'clock', keywords: ['怀旧经典', '经典老歌', '往日时光'] },
]);

export const RADIO_PRESETS: readonly RadioPreset[] = Object.freeze([
  ...GENRE_PRESETS,
  ...SCENE_PRESETS,
]);

export function findPreset(id: unknown): RadioPreset | null {
  const key = String(id ?? '').trim();
  if (!key) return null;
  return RADIO_PRESETS.find((p) => p.id === key) || null;
}

/** 搜索预设点击时直接搜索的词 */
export function presetQuery(preset: RadioPreset | null | undefined): string {
  return preset && preset.keywords.length ? preset.keywords[0] : '';
}

/** 电台取歌游标：依次轮换全部关键词，全部走过一遍再翻页 */
export interface RadioCursor {
  kw: number;
  page: number;
}

export function advanceRadioCursor(cursor: RadioCursor, keywordCount: number): RadioCursor {
  const n = Math.max(1, Math.trunc(Number(keywordCount) || 0));
  const kw = Math.max(0, Math.trunc(Number(cursor && cursor.kw) || 0));
  const page = Math.max(1, Math.trunc(Number(cursor && cursor.page) || 1));
  if (kw + 1 < n) return { kw: kw + 1, page };
  return { kw: 0, page: page + 1 };
}

export function currentRadioQuery(
  preset: RadioPreset | null | undefined,
  cursor: RadioCursor,
): { keyword: string; page: number } {
  const words = preset ? preset.keywords : [];
  if (!words.length) return { keyword: '', page: 1 };
  const kw = Math.max(0, Math.trunc(Number(cursor && cursor.kw) || 0)) % words.length;
  const page = Math.max(1, Math.trunc(Number(cursor && cursor.page) || 1));
  return { keyword: words[kw], page };
}

/**
 * 从一次搜索结果里挑出还没进过电台的歌：
 * 丢掉缺 id/source 的条目，按 source:id 去重（含本次已挑出的），最多 limit 首。
 */
export function pickRadioSongs(
  seen: Iterable<string>,
  incoming: unknown,
  limit = 30,
): { songs: Song[]; keys: string[] } {
  const cap = Number.isFinite(limit) ? Math.max(0, Math.trunc(limit)) : 30;
  const known = new Set<string>();
  for (const k of seen || []) if (k) known.add(String(k));
  const songs: Song[] = [];
  const keys: string[] = [];
  if (cap <= 0) return { songs, keys };
  const list = Array.isArray(incoming) ? incoming : [];
  for (const raw of list) {
    if (songs.length >= cap) break;
    if (!raw || typeof raw !== 'object') continue;
    const song = normalizeSong(raw);
    if (!song || !song.id || !song.source) continue;
    const key = songKey(song);
    if (!key || known.has(key)) continue;
    known.add(key);
    songs.push(song);
    keys.push(key);
  }
  return { songs, keys };
}

/** 当前队列里是否还有这个电台放过的歌（判断电台是否仍拥有当前队列） */
export function queueHasRadioSongs(keys: Iterable<string>, queue: unknown): boolean {
  const known = new Set<string>();
  for (const k of keys || []) if (k) known.add(String(k));
  if (!known.size) return false;
  const list = Array.isArray(queue) ? queue : [];
  for (const raw of list) {
    if (!raw || typeof raw !== 'object') continue;
    const song = normalizeSong(raw);
    if (!song || !song.id || !song.source) continue;
    if (known.has(songKey(song))) return true;
  }
  return false;
}
