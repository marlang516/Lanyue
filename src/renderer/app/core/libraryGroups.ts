/**
 * core/libraryGroups.ts —— 本地曲库的专辑 / 歌手 / 文件夹聚合（纯函数）
 *
 * 曲库页的「歌曲 / 专辑 / 歌手 / 文件夹」四视图里，后三个视图都是同一件事：
 * 把过滤后的歌曲按某个维度分组。分组规则集中在这里，组件与 store 只消费结果，
 * 保证「网格里看到的计数」与「点进去的歌曲列表」永远同一口径。
 *
 * 纯函数、不碰 DOM / IPC，node:test 直接加载（见 test/local-library-views.test.js）。
 */
import type { LocalSong } from '../stores/types';

export type LibraryGroupKind = 'albums' | 'artists' | 'folders';

/** 一个分组（专辑 / 歌手 / 文件夹卡片 + 点进去后的歌曲列表） */
export interface LocalGroup {
  /** 稳定 key，详情态按它找回分组 */
  key: string;
  /** 显示名；空串表示归入「未知」桶，由视图翻译成「未知专辑 / 未知歌手」 */
  title: string;
  /** 副标题素材：专辑=歌手名，文件夹=相对根目录的标题本身不出现在这里，歌手='' */
  subtitle: string;
  cover: string;
  count: number;
  size: number;
  songs: LocalSong[];
}

const UNKNOWN_ALBUM_KEY = '__unknown_album__';
const UNKNOWN_ARTIST_KEY = '__unknown_artist__';
const UNKNOWN_FOLDER_KEY = '__unknown_folder__';

const text = (v: unknown): string => String(v ?? '').trim();
const byTitle = (a: LocalGroup, b: LocalGroup): number => a.title.localeCompare(b.title, 'zh-Hans-CN');

function pushSong(g: LocalGroup, s: LocalSong, cover: string): void {
  g.songs.push(s);
  g.count += 1;
  g.size += Number(s.fileSize) || 0;
  if (!g.cover && cover) g.cover = cover;
}

/**
 * 按专辑分组。
 * 同名专辑但歌手不同视为两张专辑（分开聚合）；没有专辑标签的曲子归入同一个「未知专辑」桶。
 */
export function groupByAlbum(songs: readonly LocalSong[]): LocalGroup[] {
  const map = new Map<string, LocalGroup>();
  for (const s of songs || []) {
    const album = text(s.album);
    const artist = text(s.artist);
    const key = album ? `a:${album.toLowerCase()}\u0000${artist.toLowerCase()}` : UNKNOWN_ALBUM_KEY;
    let g = map.get(key);
    if (!g) {
      g = { key, title: album, subtitle: artist, cover: '', count: 0, size: 0, songs: [] };
      map.set(key, g);
    }
    pushSong(g, s, String(s.cover || ''));
    if (!g.subtitle && artist) g.subtitle = artist;
  }
  const out = [...map.values()];
  return out.sort((a, b) => {
    const au = a.key === UNKNOWN_ALBUM_KEY;
    const bu = b.key === UNKNOWN_ALBUM_KEY;
    if (au !== bu) return au ? 1 : -1;
    return byTitle(a, b) || a.subtitle.localeCompare(b.subtitle, 'zh-Hans-CN');
  });
}

/** 多位歌手的常见分隔方式（不拆 ',' 与 '&'：避免把 "Earth, Wind & Fire" 拆散） */
const ARTIST_SPLIT = /\s*(?:\/|;|；|、|\bfeat\.?\s+|\bft\.?\s+)\s*/i;

export function splitArtists(raw: unknown): string[] {
  const parts = text(raw).split(ARTIST_SPLIT).map((p) => p.trim()).filter(Boolean);
  const seen = new Set<string>();
  const out: string[] = [];
  for (const p of parts) {
    const k = p.toLowerCase();
    if (seen.has(k)) continue;
    seen.add(k);
    out.push(p);
  }
  return out;
}

/**
 * 按歌手分组。合唱曲会同时出现在每位歌手名下（所以各组计数之和可以大于曲目数）；
 * 没有歌手标签的归入同一个「未知歌手」桶。
 */
export function groupByArtist(songs: readonly LocalSong[]): LocalGroup[] {
  const map = new Map<string, LocalGroup>();
  for (const s of songs || []) {
    const names = splitArtists(s.artist);
    if (!names.length) {
      let g = map.get(UNKNOWN_ARTIST_KEY);
      if (!g) {
        g = { key: UNKNOWN_ARTIST_KEY, title: '', subtitle: '', cover: '', count: 0, size: 0, songs: [] };
        map.set(UNKNOWN_ARTIST_KEY, g);
      }
      pushSong(g, s, String(s.cover || ''));
      continue;
    }
    for (const name of names) {
      const key = `ar:${name.toLowerCase()}`;
      let g = map.get(key);
      if (!g) {
        g = { key, title: name, subtitle: '', cover: '', count: 0, size: 0, songs: [] };
        map.set(key, g);
      }
      pushSong(g, s, String(s.cover || ''));
    }
  }
  const out = [...map.values()];
  return out.sort((a, b) => {
    const au = a.key === UNKNOWN_ARTIST_KEY;
    const bu = b.key === UNKNOWN_ARTIST_KEY;
    if (au !== bu) return au ? 1 : -1;
    return byTitle(a, b);
  });
}

function slashPath(p: string): string {
  return String(p || '').replace(/\\/g, '/').replace(/\/+$/, '');
}

/** 音频文件所在目录（正斜杠形态，根目录返回 ''） */
export function folderOfFile(filePath: unknown): string {
  const p = slashPath(String(filePath || ''));
  const i = p.lastIndexOf('/');
  return i > 0 ? p.slice(0, i) : '';
}

/** 目录相对曲库根目录的路径（'' 表示根目录本身；不在根下则原样返回） */
export function relativeFolder(dir: string, rootDir: string): string {
  const d = slashPath(dir);
  const r = slashPath(rootDir);
  if (!r) return d;
  const dl = d.toLowerCase();
  const rl = r.toLowerCase();
  if (dl === rl) return '';
  if (dl.startsWith(`${rl}/`)) return d.slice(r.length + 1);
  return d;
}

function rootName(rootDir: string): string {
  const r = slashPath(rootDir);
  if (!r) return '';
  const parts = r.split('/');
  return parts[parts.length - 1] || r;
}

/**
 * 按音频文件所在目录分组。标题为相对曲库根目录的路径（根目录本身显示根目录名）；
 * 目录不在当前曲库根下（比如手工改过 dirPath）时退回绝对路径，仍然可读。
 */
export function groupByFolder(songs: readonly LocalSong[], rootDir: string): LocalGroup[] {
  const map = new Map<string, LocalGroup>();
  for (const s of songs || []) {
    const dir = folderOfFile(s.filePath);
    const key = dir ? `f:${dir.toLowerCase()}` : UNKNOWN_FOLDER_KEY;
    let g = map.get(key);
    if (!g) {
      const rel = dir ? relativeFolder(dir, rootDir) : '';
      const title = dir ? (rel || rootName(rootDir) || dir) : '';
      g = { key, title, subtitle: dir, cover: '', count: 0, size: 0, songs: [] };
      map.set(key, g);
    }
    pushSong(g, s, String(s.cover || ''));
  }
  const out = [...map.values()];
  return out.sort((a, b) => {
    const au = a.key === UNKNOWN_FOLDER_KEY;
    const bu = b.key === UNKNOWN_FOLDER_KEY;
    if (au !== bu) return au ? 1 : -1;
    return byTitle(a, b) || a.subtitle.localeCompare(b.subtitle, 'zh-Hans-CN');
  });
}

export function buildGroups(
  kind: LibraryGroupKind,
  songs: readonly LocalSong[],
  rootDir = '',
): LocalGroup[] {
  switch (kind) {
    case 'albums': return groupByAlbum(songs);
    case 'artists': return groupByArtist(songs);
    case 'folders': return groupByFolder(songs, rootDir);
    default: return [];
  }
}

/* ── 封面网格的窗口化（与虚拟列表同一思路）──────────────────── */

export interface GridWindowInput {
  scrollTop: number;
  viewportHeight: number;
  /** 一行的高度（卡片高度 + 行间距） */
  rowHeight: number;
  /** 每行列数（≥1） */
  columns: number;
  total: number;
  overscan?: number;
}

export interface GridWindow {
  startRow: number;
  endRow: number;
  /** 首个渲染项下标（含） */
  start: number;
  /** 末个渲染项下标（不含） */
  end: number;
  totalHeight: number;
}

/**
 * 算出网格当前该渲染哪一段。边界与 computeWindow 同口径：
 * total=0、rowHeight 非法、viewport=0、scrollTop 越界都返回合法窗口（不抛、不越界）。
 */
export function computeGridWindow(input: GridWindowInput): GridWindow {
  const total = Math.max(0, Math.floor(Number(input?.total) || 0));
  const columns = Math.max(1, Math.floor(Number(input?.columns) || 1));
  const rowHeight = Number(input?.rowHeight);
  if (total === 0 || !Number.isFinite(rowHeight) || rowHeight <= 0) {
    return { startRow: 0, endRow: 0, start: 0, end: 0, totalHeight: 0 };
  }
  const overscan = Math.max(0, Math.floor(Number(input?.overscan) || 0));
  const viewport = Math.max(0, Number(input?.viewportHeight) || 0);
  const totalRows = Math.ceil(total / columns);
  const totalHeight = totalRows * rowHeight;
  const maxScroll = Math.max(0, totalHeight - viewport);
  const scrollTop = Math.min(Math.max(0, Number(input?.scrollTop) || 0), maxScroll);
  const firstRow = Math.floor(scrollTop / rowHeight);
  const lastRow = Math.ceil((scrollTop + viewport) / rowHeight);
  const startRow = Math.max(0, firstRow - overscan);
  const endRow = Math.min(totalRows, Math.max(lastRow, firstRow + 1) + overscan);
  return {
    startRow,
    endRow,
    start: startRow * columns,
    end: Math.min(total, endRow * columns),
    totalHeight,
  };
}
