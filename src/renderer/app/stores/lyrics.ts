/**
 * stores/lyrics.ts —— 歌词获取与解析
 *
 * 不依赖 player（避免 store 循环）：全屏页用播放时钟自行求当前行。
 * 行号二分在 core/lyricMotion.js，桌面歌词同步与全屏交接共用一份。
 * LRC 支持一行多个时间标签、[offset:] 元信息与毫秒/厘秒两种小数位。
 */
import { reactive, computed } from 'vue';
import type { ComputedRef } from 'vue';
import { callSafe } from '../core/bridge';
import { getPrefNumber, getPrefString, setPref } from '../core/prefs';
import {
  DESKTOP_LYRIC_LAYOUT_DEFAULT,
  IMMERSIVE_LYRIC_MODE_DEFAULT,
  LYRIC_FONT_FAMILY_DEFAULT,
  LYRIC_FONT_SIZE_DEFAULT,
  normalizeDesktopLyricLayout,
  normalizeImmersiveLyricMode,
  normalizeLyricFontFamily,
  normalizeLyricFontSize,
  stepLyricFontSize as stepFontSize,
} from '../../../shared/lyricLook.mjs';
import { t } from '../core/translate';
import { createLru } from '../core/upcomingWarm';
import type { SongLike } from '../core/song';
import type {
  DesktopLyricLine,
  LocalLrcResult,
  LyricLine,
  LyricWord,
  OnlineLrcResult,
} from './types';

/** 歌词状态 */
interface LyricsState {
  /** 解析后的歌词行（t 为秒） */
  items: LyricLine[];
  loading: boolean;
  error: string;
  /** 正数 = 歌词提前 */
  offsetMs: number;
  loadedKey: string;
}

export const lyrics = reactive<LyricsState>({
  items: [],
  loading: false,
  error: '',
  offsetMs: 0,
  loadedKey: '',
});

const lyricCache = createLru<LyricLine[]>(8);
const lyricInflight = new Set<string>();

function lyricKey(song: SongLike): string {
  return `${song.id}:${song.source}`;
}

export const hasLyrics: ComputedRef<boolean> = computed(() => lyrics.items.length > 0);

/** 歌词外观：字号百分比、字体族 id、桌面歌词版式（single/double/scroll）、沉浸歌词模式（lyrics/starlight）。 */
export interface LyricLookState {
  fontSize: number;
  fontFamily: string;
  desktopLayout: string;
  immersiveMode: string;
}

export const lyricLook = reactive<LyricLookState>({
  fontSize: LYRIC_FONT_SIZE_DEFAULT,
  fontFamily: LYRIC_FONT_FAMILY_DEFAULT,
  desktopLayout: DESKTOP_LYRIC_LAYOUT_DEFAULT,
  immersiveMode: IMMERSIVE_LYRIC_MODE_DEFAULT,
});

export async function loadLyricLook(): Promise<void> {
  const [size, family, layout, mode] = await Promise.all([
    getPrefNumber('lyricFontScale', LYRIC_FONT_SIZE_DEFAULT),
    getPrefString('lyricFontFamily', LYRIC_FONT_FAMILY_DEFAULT),
    getPrefString('desktopLyricLayout', DESKTOP_LYRIC_LAYOUT_DEFAULT),
    getPrefString('immersiveLyricMode', IMMERSIVE_LYRIC_MODE_DEFAULT),
  ]);
  lyricLook.fontSize = normalizeLyricFontSize(size);
  lyricLook.fontFamily = normalizeLyricFontFamily(family);
  lyricLook.desktopLayout = normalizeDesktopLyricLayout(layout);
  lyricLook.immersiveMode = normalizeImmersiveLyricMode(mode);
}

export async function setLyricFontSize(value: unknown): Promise<void> {
  lyricLook.fontSize = normalizeLyricFontSize(value);
  await setPref('lyricFontScale', lyricLook.fontSize);
}

export async function setLyricFontFamily(value: unknown): Promise<void> {
  lyricLook.fontFamily = normalizeLyricFontFamily(value);
  await setPref('lyricFontFamily', lyricLook.fontFamily);
}

export async function setDesktopLyricLayout(value: unknown): Promise<void> {
  lyricLook.desktopLayout = normalizeDesktopLyricLayout(value);
  await setPref('desktopLyricLayout', lyricLook.desktopLayout);
}

export async function setImmersiveLyricMode(value: unknown): Promise<void> {
  lyricLook.immersiveMode = normalizeImmersiveLyricMode(value);
  await setPref('immersiveLyricMode', lyricLook.immersiveMode);
}

export async function stepLyricFontSize(direction: unknown): Promise<void> {
  await setLyricFontSize(stepFontSize(lyricLook.fontSize, direction === 'down' ? 'down' : 'up'));
}

const TAG_RE = /\[(\d{1,2}):(\d{1,2})(?:[.:](\d{1,3}))?\]/g;
const META_RE = /^\[(ar|ti|al|by|offset|length):(.*)\]$/i;

/**
 * 解析 LRC。返回按时间升序的 [{t, text}]。
 * @param text 原始 LRC 文本；非字符串返回空数组
 */
export function parseLrc(text: unknown): LyricLine[] {
  if (!text || typeof text !== 'string') return [];
  let offsetMs = 0;
  const out: LyricLine[] = [];
  for (const raw of text.replace(/\r\n/g, '\n').split('\n')) {
    const line = raw.trim();
    if (!line) continue;
    const meta = line.match(META_RE);
    if (meta) {
      if (meta[1].toLowerCase() === 'offset') {
        const n = Number(meta[2]);
        if (Number.isFinite(n)) offsetMs = n;
      }
      continue;
    }
    const times: number[] = [];
    TAG_RE.lastIndex = 0;
    let m: RegExpExecArray | null;
    while ((m = TAG_RE.exec(line))) {
      const min = Number(m[1]) || 0;
      const sec = Number(m[2]) || 0;
      let frac = 0;
      if (m[3] != null) {
        const d = String(m[3]);
        frac = d.length === 3 ? Number(d) / 1000 : d.length === 2 ? Number(d) / 100 : Number(d) / 10;
      }
      times.push(min * 60 + sec + frac);
    }
    if (!times.length) continue;
    const content = line.replace(TAG_RE, '').trim();
    if (!content) continue;
    for (const t of times) out.push({ t, text: content });
  }
  // offset 为正表示歌词整体提前（LRC 规范：常量为毫秒）
  const shift = offsetMs / 1000;
  return out
    .map((l) => ({ t: Math.max(0, l.t - shift), text: l.text }))
    .sort((a, b) => a.t - b.t);
}

function lrcTextOf(raw: unknown): string {
  if (typeof raw === 'string') return raw;
  if (!raw || typeof raw !== 'object') return '';
  const rec = raw as { lrc?: unknown; content?: unknown };
  if (typeof rec.lrc === 'string' && rec.lrc) return rec.lrc;
  if (typeof rec.content === 'string') return rec.content;
  return typeof rec.lrc === 'string' ? rec.lrc : '';
}

/**
 * 酷狗 KRC / 汽水 karaoke → 带 words 的行。
 * 没有 karaoke、或解出来是空的，返回 null，调用方改走 parseLrc。
 * 词的时间是源上的 startMs/durMs，不按字数均分。
 */
function linesFromKaraoke(raw: unknown): LyricLine[] | null {
  if (!raw || typeof raw !== 'object') return null;
  const karaoke = (raw as { karaoke?: unknown }).karaoke;
  if (!karaoke || typeof karaoke !== 'object') return null;
  const lines = (karaoke as { lines?: unknown }).lines;
  if (!Array.isArray(lines) || !lines.length) return null;
  const out: LyricLine[] = [];
  for (const line of lines) {
    if (!line || typeof line !== 'object') continue;
    const startMs = Number((line as { startMs?: unknown }).startMs);
    if (!Number.isFinite(startMs)) continue;
    const srcWords = Array.isArray((line as { words?: unknown }).words)
      ? (line as { words: unknown[] }).words
      : [];
    const words: LyricWord[] = [];
    for (const w of srcWords) {
      if (!w || typeof w !== 'object') continue;
      const text = String((w as { text?: unknown }).text ?? '');
      if (!text) continue;
      const wt = Number((w as { startMs?: unknown }).startMs);
      if (!Number.isFinite(wt)) continue;
      const durMs = Number((w as { durMs?: unknown }).durMs);
      words.push({
        t: Math.max(0, wt / 1000),
        dur: Number.isFinite(durMs) && durMs > 0 ? durMs / 1000 : 0,
        text,
      });
    }
    const joined = words.map((w) => w.text).join('');
    const text = joined || String((line as { text?: unknown }).text ?? '').trim();
    if (!text) continue;
    const item: LyricLine = { t: Math.max(0, startMs / 1000), text };
    if (words.length) item.words = words;
    out.push(item);
  }
  out.sort((a, b) => a.t - b.t);
  return out.length ? out : null;
}

/**
 * 歌词回包 → 行。有逐字 karaoke 就用它，否则把 lrc / content 交给 parseLrc。
 * loadFor 的在线与本地两条都走这里。
 */
export function linesFromLyricResult(raw: unknown): LyricLine[] {
  return linesFromKaraoke(raw) ?? parseLrc(lrcTextOf(raw));
}

/**
 * 当前播放位置对应的歌词行（-1 表示还没到第一句）。
 * 实现在 core/lyricMotion.js：全屏交接和桌面歌词同步必须共用这一份二分。
 */
export { activeLineIndex } from '../core/lyricMotion.js';

export async function loadOffset(): Promise<void> {
  const v = await getPrefNumber('lyricOffset', 0);
  const n = Number(v);
  lyrics.offsetMs = Number.isFinite(n) ? n : 0;
}

export async function setOffset(ms: number): Promise<void> {
  const n = Number(ms) || 0;
  lyrics.offsetMs = n;
  await setPref('lyricOffset', n);
}

/**
 * 为歌曲加载歌词：本地读 .lrc，在线走 get-lyrics。
 * @param song 归一化后的歌曲对象
 */
export async function loadFor(song: SongLike | null | undefined): Promise<void> {
  if (!song) {
    lyrics.items = [];
    lyrics.error = '';
    lyrics.loadedKey = '';
    return;
  }
  const key = lyricKey(song);
  const cached = lyricCache.get(key);
  if (cached && cached.length) {
    lyrics.loadedKey = key;
    lyrics.items = cached;
    lyrics.error = '';
    lyrics.loading = false;
    return;
  }
  lyrics.loading = true;
  lyrics.error = '';
  lyrics.loadedKey = key;
  lyrics.items = [];
  try {
    const fetched = await fetchLyricLines(song);
    lyricCache.set(key, fetched.items);
    if (lyrics.loadedKey !== key) return;
    if (fetched.items.length) {
      lyrics.error = '';
      lyrics.items = fetched.items;
    } else if (fetched.error) {
      lyrics.error = fetched.error;
    } else {
      lyrics.error = lyrics.error || t('player.lyricsEmpty');
    }
  } catch (e) {
    if (lyrics.loadedKey === key) lyrics.error = errorMessage(e) || t('player.lyricsLoadFailed');
  } finally {
    if (lyrics.loadedKey === key) lyrics.loading = false;
  }
}

/** 预热后面几首的歌词。只写入缓存，不改当前正在显示的那份。 */
export async function prefetchLyrics(song: SongLike | null | undefined): Promise<void> {
  if (!song) return;
  const key = lyricKey(song);
  if (!key || key === ':' || lyricCache.get(key) || lyrics.loadedKey === key || lyricInflight.has(key)) return;
  lyricInflight.add(key);
  try {
    const fetched = await fetchLyricLines(song);
    if (fetched.items.length) lyricCache.set(key, fetched.items);
  } catch {
    /* 预热失败不影响正在听的歌 */
  } finally {
    lyricInflight.delete(key);
  }
}

async function fetchLyricLines(song: SongLike): Promise<{ items: LyricLine[]; error: string }> {
  let raw: unknown = null;
  let error = '';
  if (song.filePath) {
    const r = await callSafe<LocalLrcResult | null>('readLocalLrc', [song.filePath], null);
    const lrc = (r && (r.lrc || r.content)) || '';
    raw = lrc ? r : (typeof song.embeddedLyrics === 'string' ? song.embeddedLyrics : r);
  } else {
    const r = await callSafe<OnlineLrcResult | null>(
      'getLyrics', [song.id, song.source, song.title, song.artist], null,
    );
    raw = r;
    if (!(r && r.lrc) && r && r.error) error = String(r.error);
  }
  return { items: linesFromLyricResult(raw), error };
}

/** 从 unknown 异常里取可读文案（等价于 `(e && e.message) || 兜底`） */
function errorMessage(e: unknown): string {
  if (e && typeof e === 'object' && 'message' in e) {
    const m = (e as { message?: unknown }).message;
    if (typeof m === 'string') return m;
  }
  return '';
}

export function clearLyrics(): void {
  lyrics.items = [];
  lyrics.error = '';
  lyrics.loading = false;
  lyrics.loadedKey = '';
}

/** 桌面歌词仍只要行文本。逐字时间留在全屏页，这里继续交空数组。 */
export function forDesktop(): DesktopLyricLine[] {
  return lyrics.items.map((l) => ({ t: l.t, text: l.text, subText: '', words: [], wordTimes: [] }));
}