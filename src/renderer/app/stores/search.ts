/**
 * stores/search.ts —— 搜索域状态（单曲 / 专辑 / 歌手）
 *
 * 请求序号守卫：切换关键词、类型、翻页、连点专辑时，迟到的旧响应
 * 一律丢弃。这是旧层 renderer-audit 钉过的真实缺陷（点 A 显示 B）。
 */
import { reactive, computed } from 'vue';
import type { ComputedRef } from 'vue';
import { call, callSafe } from '../core/bridge';
import { normalizeSongs, songKey, sortSongs } from '../core/song';
import type { Song, SongLike } from '../core/song';
import { toast, errText } from '../core/toast';
import { platformName, rememberPlatformNames } from '../core/format';
import { t, getLang } from '../core/i18n';
import { getPref, getPrefString } from '../core/prefs';
import { appendToQueue } from './player';
import type {
  AddQueueResult,
  DownloadOutcome,
  PlatformInfo,
  SearchAlbum,
  SearchAlbumResult,
  SearchDetail,
  SearchSinger,
  SearchSingerResult,
  SearchSongResult,
  SearchSortKey,
  SearchType,
  SingerAlbumsResult,
} from './types';

const PAGE_SIZE = 20;

/** 搜索域状态 */
interface SearchState {
  keyword: string;
  source: string;
  /** song | album | singer */
  type: SearchType;
  page: number;
  songs: Song[];
  albums: SearchAlbum[];
  singers: SearchSinger[];
  total: number;
  hasNext: boolean;
  loading: boolean;
  error: string;
  /** 聚合搜索里挂掉的平台 id。有结果时只作提示，不当成整次失败。 */
  failedSources: string[];
  /** 全源搜索合并同曲展示：只保留每组同曲的代表条目（R-08） */
  mergedOnly: boolean;
  platforms: PlatformInfo[];
  history: string[];
  showHistory: boolean;
  /** default | duration | source */
  sort: SearchSortKey;
  batchMode: boolean;
  selected: Set<string>;
  /** 专辑/歌手详情：null 时展示搜索结果 */
  detail: SearchDetail | null;
  singerTab: string;
}

export const search = reactive<SearchState>({
  keyword: '',
  source: 'all',
  type: 'song',            // song | album | singer
  page: 1,
  songs: [],
  albums: [],
  singers: [],
  total: 0,
  hasNext: false,
  loading: false,
  error: '',
  failedSources: [],
  mergedOnly: false,
  platforms: [],
  history: [],
  showHistory: false,
  sort: 'default',         // default | duration | source
  batchMode: false,
  selected: new Set<string>(),
  // 专辑/歌手详情：null 时展示搜索结果
  detail: null,            // { kind, id, name, source, songs?, loading, error }
  singerTab: 'songs',
});

let _reqSeq = 0;
/** 本次搜索各页实际条数，下标 0 是第 1 页。换词、换类型、回到第 1 页时作废。 */
let _pageLens: number[] = [];
let _pageScope = '';

/**
 * 结果区槽位。没有关键词只显示欢迎；有关键词时单曲 / 专辑 / 歌手各看各的，
 * 单曲空结果不能掉进歌手列表。
 */
export function searchResultSlot(state: { keyword?: unknown; type?: unknown }): 'welcome' | 'songs' | 'albums' | 'singers' {
  if (!String((state && state.keyword) || '').trim()) return 'welcome';
  if (state.type === 'album') return 'albums';
  if (state.type === 'singer') return 'singers';
  return 'songs';
}

/**
 * 专辑 / 歌手是否还有下一页。
 * 有 total：前面各页实际条数之和 + 本页条数 < total（不把页大小写死成 20）。
 * 无 total：本页条数 ≥ 接口给的 limit / pageSize，没有就退回 PAGE_SIZE。
 * 本页 0 条一定没有下一页。
 */
function hasAnotherPage(count: number, raw: unknown): boolean {
  if (count <= 0) return false;
  const scope = `${search.type}\0${search.source}\0${String(search.keyword || '').trim()}`;
  const page = Math.max(1, Number(search.page) || 1);
  if (scope !== _pageScope || page <= 1) {
    _pageScope = scope;
    _pageLens = [];
  }
  const idx = page - 1;
  let skipped = 0;
  for (let i = 0; i < idx; i += 1) skipped += _pageLens[i] || 0;
  _pageLens[idx] = count;
  _pageLens.length = idx + 1;
  const rec = raw && typeof raw === 'object' ? raw as Record<string, unknown> : null;
  const total = Number(rec && rec.total);
  if (Number.isFinite(total) && total > 0) return skipped + count < total;
  const limit = Number(rec && (rec.limit ?? rec.pageSize ?? rec.pagesize));
  const size = Number.isFinite(limit) && limit > 0 ? limit : PAGE_SIZE;
  return count >= size;
}

export const selectedCount: ComputedRef<number> = computed(() => search.selected.size);

export const visibleSongs: ComputedRef<SongLike[]> = computed(() => {
  const out = sortSongs(search.songs, search.sort === 'default' ? 'default' : search.sort, 'asc');
  // R-08：全源搜索合并展示 —— 只留每组同曲的代表条目（_primary === false 是换源备选）
  if (search.source === 'all' && search.mergedOnly) {
    return out.filter((s) => (s as unknown as Record<string, unknown>)._primary !== false);
  }
  return out;
});

/**
 * 平台清单（含「全部平台」）。显示名跟随当前语言：
 * 英文界面取 nameEn，中文界面取 name；nameEn 字段本身保留不动。
 */
export const platformsWithAll: ComputedRef<PlatformInfo[]> = computed(() => {
  const en = getLang() === 'en';
  return [
    { id: 'all', name: t('search.allPlatforms') },
    ...search.platforms.map((p) => (en && p.nameEn ? { ...p, name: p.nameEn } : p)),
  ];
});

export function isSelected(song: unknown): boolean {
  return search.selected.has(songKey(song));
}

export function isActiveSong(song: unknown): boolean {
  return search.detail === null && search.songs.length > 0 && songKey(song) === songKey(search.songs[0]) ? false : false;
}

export async function initSearch(): Promise<void> {
  const [platforms, history] = await Promise.all([
    callSafe<PlatformInfo[], PlatformInfo[]>('getPlatforms', [], []),
    callSafe<string[], string[]>('getSearchHistory', [], []),
  ]);
  search.platforms = Array.isArray(platforms) ? platforms : [];
  rememberPlatformNames(search.platforms);
  search.history = Array.isArray(history) ? history : [];
}

export function setKeyword(kw: unknown): void {
  search.keyword = String(kw || '');
}

export function setType(type: string): void {
  if (!['song', 'album', 'singer'].includes(type)) return;
  search.type = type as SearchType;
  search.detail = null;
  search.page = 1;
  search.selected.clear();
}

export function setSource(source: string | null | undefined): void {
  search.source = source || 'all';
  search.page = 1;
}

export function cycleSort(): void {
  const order: SearchSortKey[] = ['default', 'duration', 'source'];
  const i = order.indexOf(search.sort);
  search.sort = order[(i + 1) % order.length];
}

function commitHistory(kw: unknown): void {
  const k = String(kw || '').trim();
  if (!k) return;
  search.history = [k, ...search.history.filter((x) => x !== k)].slice(0, 20);
  void callSafe('setSearchHistory', [search.history], null);
}

export async function clearHistory(): Promise<void> {
  search.history = [];
  await callSafe('setSearchHistory', [[]], null);
}

export async function removeHistoryItem(kw: string): Promise<void> {
  search.history = search.history.filter((x) => x !== kw);
  await callSafe('setSearchHistory', [search.history], null);
}

export function readFailedSources(r: { failed?: unknown } | null | undefined): string[] {
  const raw = r && r.failed;
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of raw) {
    const id = String(item || '').trim();
    if (!id || seen.has(id)) continue;
    seen.add(id);
    out.push(id);
  }
  return out;
}

export function failedSourceNotice(ids: string[]): string {
  const names = ids.map((id) => platformName(id)).join(t('common.listSep'));
  return t('search.partialFailed', { names });
}

/** 发起搜索。detail 存在时先退出详情（除非调用方要求保留）。 */
export async function doSearch(page = 1): Promise<void> {
  const kw = String(search.keyword || '').trim();
  if (!kw) return;
  const reqId = ++_reqSeq;
  search.page = Math.max(1, Number(page) || 1);
  search.loading = true;
  search.error = '';
  search.failedSources = [];
  search.detail = null;
  search.selected.clear();

  try {
    if (search.type === 'song') {
      const r = await call<SearchSongResult>('searchMusic', kw, search.source, search.page);
      if (reqId !== _reqSeq) return;
      search.songs = normalizeSongs(r && r.songs);
      search.albums = [];
      search.singers = [];
      search.total = search.songs.length;
      // hasMore 由聚合层按「该源本页是否取满」给出。旧启发式 length>=20
      // 会把 5sing 这种每页 10 条的源当成没有下一页，也会在全部平台
      // 被截成十几条时让翻页请求打回同一页。
      const more = r && r.hasMore;
      search.hasNext = typeof more === 'boolean' ? more : search.songs.length >= PAGE_SIZE;
      search.failedSources = readFailedSources(r);
      if (!search.songs.length) {
        search.error = (r && r.error) || (search.failedSources.length
          ? failedSourceNotice(search.failedSources)
          : t('search.noResult'));
      }
    } else if (search.type === 'album') {
      const r = await call<SearchAlbumResult>('searchAlbum', kw, search.source, search.page);
      if (reqId !== _reqSeq) return;
      search.albums = Array.isArray(r && r.albums) ? (r.albums as SearchAlbum[]) : [];
      search.songs = [];
      search.singers = [];
      search.total = Number(r && r.total) || search.albums.length;
      search.hasNext = hasAnotherPage(search.albums.length, r);
      search.failedSources = readFailedSources(r);
      if (!search.albums.length) {
        search.error = (r && r.error) || (search.failedSources.length
          ? failedSourceNotice(search.failedSources)
          : t('search.noAlbumMatch'));
      }
    } else {
      const r = await call<SearchSingerResult>('searchSinger', kw, search.source, search.page);
      if (reqId !== _reqSeq) return;
      search.singers = Array.isArray(r && r.singers) ? (r.singers as SearchSinger[]) : [];
      search.songs = [];
      search.albums = [];
      search.total = Number(r && r.total) || search.singers.length;
      search.hasNext = hasAnotherPage(search.singers.length, r);
      if (!search.singers.length) search.error = t('search.noSingerMatch');
    }
    commitHistory(kw);
  } catch (e) {
    if (reqId === _reqSeq) search.error = errText(e, t('search.failed'));
  } finally {
    if (reqId === _reqSeq) search.loading = false;
  }
}

export function goPage(delta: number): void {
  const p = search.page + delta;
  if (p < 1) return;
  if (delta > 0 && !search.hasNext) return;
  void doSearch(p);
}

/* ── 批量选择 ─────────────────────────────────────────────── */

export function toggleSelect(song: unknown): void {
  const k = songKey(song);
  if (!k) return;
  if (search.selected.has(k)) search.selected.delete(k);
  else search.selected.add(k);
}

export function toggleSelectAll(): void {
  if (search.selected.size >= search.songs.length) {
    search.selected.clear();
    return;
  }
  for (const s of search.songs) search.selected.add(songKey(s));
}

export function selectedSongs(): Song[] {
  return search.songs.filter((s) => search.selected.has(songKey(s)));
}

export async function addSelectedToQueue(): Promise<void> {
  const list = selectedSongs();
  if (!list.length) { toast.warn(t('toast.pickSongs')); return; }
  appendToQueue(list);
  toast.success(t('toast.playQueueAdded', { n: list.length }));
}

/** 批量下载：复用 addToQueue 契约；saveDir/quality 读偏好，缺省交给主进程兜底 */
export async function downloadSelected(): Promise<void> {
  const list = selectedSongs();
  if (!list.length) { toast.warn(t('toast.pickSongs')); return; }
  await downloadSongs(list);
}

export async function downloadSongs(list: unknown): Promise<DownloadOutcome> {
  const songs = normalizeSongs(list);
  if (!songs.length) return { queued: 0, skipped: 0 };
  const [saveDir, quality] = await Promise.all([
    getPref('saveDir', null),
    getPrefString('quality', 'standard'),
  ]);
  let queued = 0;
  let skipped = 0;
  let failed = 0;
  for (const s of songs) {
    try {
      const r = await call<AddQueueResult>(
        'addToQueue', { ...s, ...(saveDir ? { saveDir } : {}), quality: quality || 'standard' },
      );
      if (r && r.queued) queued += 1;
      else if (r && r.alreadyDownloaded) skipped += 1;
      else failed += 1;
    } catch (_e) {
      failed += 1;
    }
  }
  let msg = t('toast.dlQueued', { n: queued });
  if (skipped) msg += t('toast.dlQueuedSkipped', { n: skipped });
  if (failed) msg += t('toast.dlQueuedFailed', { n: failed });
  (queued ? toast.success : toast.warn)(msg);
  return { queued, skipped, failed };
}

/* ── 专辑 / 歌手详情 ──────────────────────────────────────── */

export async function openAlbum(mid: string, source?: string, name?: string): Promise<void> {
  const reqId = ++_reqSeq;
  // 带上专辑名：详情页标题显示专辑本身，而不是笼统的「专辑」。
  search.detail = { kind: 'album', id: mid, name: name || '', source, loading: true, songs: [], error: '' };
  const d = search.detail;
  search.selected.clear();
  try {
    const songs = await call<unknown>('getAlbumSongs', source || 'qq', mid, 999);
    if (reqId !== _reqSeq) return;
    d.songs = normalizeSongs(songs);
    d.loading = false;
    if (!d.songs.length) d.error = t('search.albumNoSongs');
  } catch (e) {
    if (reqId !== _reqSeq) return;
    d.loading = false;
    d.error = errText(e, t('search.albumLoadFailed'));
  }
}

export async function openSinger(mid: string, name?: string, source?: string): Promise<void> {
  const reqId = ++_reqSeq;
  search.detail = {
    kind: 'singer', id: mid, name: name || '', source: source || 'qq',
    loading: true, songs: [], albums: [], error: '',
  };
  search.singerTab = 'songs';
  search.selected.clear();
  await loadSingerDetail(reqId);
}

export async function switchSingerTab(tab: string): Promise<void> {
  if (!['songs', 'albums'].includes(tab)) return;
  search.singerTab = tab;
  const reqId = ++_reqSeq;
  await loadSingerDetail(reqId);
}

async function loadSingerDetail(reqId: number): Promise<void> {
  const d = search.detail;
  if (!d || d.kind !== 'singer') return;
  d.loading = true;
  d.error = '';
  try {
    if (search.singerTab === 'songs') {
      // 带上歌手所属平台：酷狗歌手的数字 id 不带平台会先打到网易云的同号歌手。
      const songs = await call<unknown>('getSingerSongs', d.id, 50, d.source || '');
      if (reqId !== _reqSeq) return;
      d.songs = normalizeSongs(songs);
      if (!d.songs.length) d.error = t('search.emptySongs');
    } else {
      const r = await call<SingerAlbumsResult>('getSingerAlbums', d.id, d.source, 1, 99);
      if (reqId !== _reqSeq) return;
      const albums = Array.isArray(r && r.albums) ? (r.albums as SearchAlbum[]) : [];
      d.albums = albums;
      if (!albums.length) d.error = t('search.emptyAlbums');
    }
    d.loading = false;
  } catch (e) {
    if (reqId !== _reqSeq) return;
    d.loading = false;
    d.error = errText(e, t('search.loadFailed'));
  }
}

export function backToResults(): void {
  search.detail = null;
}

/** 当前详情列表里的歌曲（专辑详情 / 歌手歌曲页用） */
export const detailSongs: ComputedRef<Song[]> = computed(() => {
  const d = search.detail;
  if (!d) return [];
  return d.songs || [];
});