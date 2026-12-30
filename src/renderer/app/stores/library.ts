/**
 * stores/library.ts —— 本地曲库
 *
 * 数据源：load-library-index（秒开缓存）→ scan-local-library（增量扫描）。
 * 本地歌曲字段与主进程一致：filePath / durationMs / ext / bitrate / fileSize / mtime。
 */
import { reactive, computed } from 'vue';
import type { ComputedRef } from 'vue';
import { call, callSafe } from '../core/bridge';
import { getPrefString, setPref } from '../core/prefs';
import { toast, errText } from '../core/toast';
import { t } from '../core/i18n';
import { confirmDialog } from '../core/dialog';
import { appendToQueue } from './player';
import { buildGroups, type LocalGroup } from '../core/libraryGroups';
import type {
  DeleteFileResult,
  LibraryIndexResult,
  LocalSong,
  ScanLibraryResult,
} from './types';

/** 曲库视图：歌曲列表 / 专辑网格 / 歌手网格 / 文件夹网格 */
export type LibraryView = 'songs' | 'albums' | 'artists' | 'folders';

/** 曲库状态 */
interface LibraryState {
  dirPath: string;
  songs: LocalSong[];
  lastScan: number;
  loading: boolean;
  scanning: boolean;
  error: string;
  keyword: string;
  format: string;
  quality: string;
  sort: string;
  view: LibraryView;
  /** 网格点进分组后的详情 key；空串 = 停在网格 */
  focusKey: string;
  batchMode: boolean;
  selected: Set<string>;
}

export const library = reactive<LibraryState>({
  dirPath: '',
  songs: [],
  lastScan: 0,
  loading: false,
  scanning: false,
  error: '',
  keyword: '',
  format: 'all',
  quality: 'all',
  sort: 'mtime-desc',
  view: 'songs',
  focusKey: '',
  batchMode: false,
  selected: new Set<string>(),
});

export const selectedCount: ComputedRef<number> = computed(() => library.selected.size);

export const formats: ComputedRef<string[]> = computed(() => {
  const set = new Set<string>();
  for (const s of library.songs) {
    const ext = String(s.ext || '').replace('.', '').toLowerCase();
    if (ext) set.add(ext);
  }
  return [...set].sort();
});

export const libraryStats: ComputedRef<{ count: number; size: number; formats: number }> = computed(() => {
  let size = 0;
  for (const s of library.songs) size += Number(s.fileSize) || 0;
  return { count: library.songs.length, size, formats: formats.value.length };
});

/** 本身就是无损容器的扩展名（码率读不到时也算无损） */
const LOSSLESS_EXTS = new Set(['.flac', '.wav', '.ape', '.aiff', '.aif']);

export const filteredSongs: ComputedRef<LocalSong[]> = computed(() => {
  let arr = library.songs;
  const kw = library.keyword.trim().toLowerCase();
  if (kw) {
    arr = arr.filter((s) => `${s.title || ''} ${s.artist || ''} ${s.album || ''}`.toLowerCase().includes(kw));
  }
  if (library.format !== 'all') {
    arr = arr.filter((s) => String(s.ext || '').replace('.', '').toLowerCase() === library.format);
  }
  if (library.quality !== 'all') {
    arr = arr.filter((s) => {
      // 主进程给的 bitrate 是 bps（music-metadata 原值，列表里显示时才除以 1000）。
      // 直接拿 900 / 320 比，320kbps 的 MP3 也会被当成无损。
      const kbps = (Number(s.bitrate) || 0) / 1000;
      const ext = String(s.ext || '').toLowerCase();
      const lossless = LOSSLESS_EXTS.has(ext) || kbps >= 900;
      return library.quality === 'lossless' ? lossless : (lossless || kbps >= 320);
    });
  }
  return sortLocal(arr, library.sort);
});

function sortLocal(arr: LocalSong[], mode: string): LocalSong[] {
  const out = arr.slice();
  const text = (v: unknown): string => String(v || '');
  switch (mode) {
    case 'title':
      return out.sort((a, b) => text(a.title).localeCompare(text(b.title), 'zh-Hans-CN'));
    case 'artist':
      return out.sort((a, b) => text(a.artist).localeCompare(text(b.artist), 'zh-Hans-CN'));
    case 'album':
      return out.sort((a, b) => text(a.album).localeCompare(text(b.album), 'zh-Hans-CN'));
    case 'duration':
      return out.sort((a, b) => (Number(b.durationMs) || 0) - (Number(a.durationMs) || 0));
    case 'bitrate':
      return out.sort((a, b) => (Number(b.bitrate) || 0) - (Number(a.bitrate) || 0));
    case 'mtime-asc':
      return out.sort((a, b) => (Number(a.mtime) || 0) - (Number(b.mtime) || 0));
    case 'mtime-desc':
    default:
      return out.sort((a, b) => (Number(b.mtime) || 0) - (Number(a.mtime) || 0));
  }
}

/** 排序选项。label 走 t()，必须用 computed 包住 —— 模块级常量在加载时只求值一次，
 *  切语言后不会重算，界面就还停在旧语言。 */
export const SORT_OPTIONS: ComputedRef<readonly { id: string; label: string }[]> = computed(() => [
  { id: 'mtime-desc', label: t('local.sortMtimeDesc') },
  { id: 'mtime-asc', label: t('local.sortMtimeAsc') },
  { id: 'title', label: t('local.sortTitle') },
  { id: 'artist', label: t('search.singer') },
  { id: 'album', label: t('search.album') },
  { id: 'duration', label: t('local.sortDuration') },
  { id: 'bitrate', label: t('local.sortBitrate') },
]);

/** 外部导入（拖拽 / 文件关联）后即时并入当前曲库列表，无需等下一次扫描 */
export function addImportedSongs(songs: LocalSong[]): void {
  const known = new Set(library.songs.map((s) => s.filePath).filter(Boolean));
  const fresh = songs.filter((s) => s.filePath && !known.has(s.filePath));
  if (fresh.length) library.songs = [...fresh, ...library.songs];
}

/** 视图切换项。label 同样走 computed，切语言即时生效。 */
export const LIBRARY_VIEWS: ComputedRef<readonly { id: LibraryView; label: string; icon: string }[]> = computed(() => [
  { id: 'songs', label: t('local.viewSongs'), icon: 'music' },
  { id: 'albums', label: t('local.viewAlbums'), icon: 'disc' },
  { id: 'artists', label: t('local.viewArtists'), icon: 'mic' },
  { id: 'folders', label: t('local.viewFolders'), icon: 'folder' },
]);

/** 当前网格视图（专辑 / 歌手 / 文件夹）的分组；歌曲视图为空数组 */
export const groups: ComputedRef<LocalGroup[]> = computed(() => {
  if (library.view === 'songs') return [];
  return buildGroups(library.view, filteredSongs.value, library.dirPath);
});

/** 网格点进去的当前分组（分组被过滤掉时自动回落到 null） */
export const focusGroup: ComputedRef<LocalGroup | null> = computed(() => {
  if (!library.focusKey) return null;
  return groups.value.find((g) => g.key === library.focusKey) || null;
});

/** 当前实际展示的歌曲：详情态是分组内歌曲，否则是全部过滤结果 */
export const visibleSongs: ComputedRef<LocalSong[]> = computed(() => {
  if (focusGroup.value) return focusGroup.value.songs;
  return filteredSongs.value;
});

export function setView(view: LibraryView): void {
  library.view = view;
  library.focusKey = '';
  library.batchMode = false;
  library.selected.clear();
}

export function openGroup(key: string): void {
  library.focusKey = key;
  library.batchMode = false;
  library.selected.clear();
}

export function closeGroup(): void {
  library.focusKey = '';
  library.batchMode = false;
  library.selected.clear();
}

export async function initLibrary(): Promise<void> {
  library.loading = true;
  library.error = '';
  try {
    const [index, dir] = await Promise.all([
      callSafe<LibraryIndexResult, LibraryIndexResult>('loadLibraryIndex', [], { songs: [] }),
      getPrefString('localDirPath', ''),
    ]);
    library.songs = Array.isArray(index && index.songs) ? (index.songs as LocalSong[]) : [];
    library.dirPath = (index && index.dirPath) || dir || '';
    library.lastScan = Number(index && index.lastScan) || 0;
  } catch (e) {
    library.error = errText(e, t('local.indexReadFailed'));
  } finally {
    library.loading = false;
  }
  // 有目录则静默增量扫描一次（索引已先显示，用户不用等）
  if (library.dirPath) void scanLibrary(library.dirPath, true);
}

let scanSeq = 0;
/** 扫描串行执行。进行中的不能取消，但过期结果不能落地；结束后若还有更新的目录，再扫那一次。 */
let scanChain: Promise<void> = Promise.resolve();

export function scanLibrary(dir: string = library.dirPath, silent = false): Promise<void> {
  if (!dir) return Promise.resolve();
  const seq = ++scanSeq;
  const job = scanChain.then(() => performScan(seq, dir, silent));
  scanChain = job.then(() => undefined, () => undefined);
  return job;
}

async function performScan(seq: number, dir: string, silent: boolean): Promise<void> {
  // 排队期间又选了更新的目录：跳过这一次，避免主进程索引停在中间目录。
  if (seq !== scanSeq) return;
  library.scanning = true;
  if (!silent) library.error = '';
  try {
    const r = await call<ScanLibraryResult>('scanLocalLibrary', dir);
    if (seq !== scanSeq) return;
    if (r && r.error) {
      library.error = r.error;
    } else {
      library.songs = Array.isArray(r && r.songs) ? (r.songs as LocalSong[]) : [];
      library.lastScan = Date.now();
      library.dirPath = dir;
      const relinked = r && r.relinked;
      if (!silent) {
        let msg = t('toast.localScanComplete', { count: library.songs.length });
        if (relinked && relinked.fixed) msg += t('toast.localRelinkNote', { n: relinked.fixed });
        toast.success(msg);
      }
    }
  } catch (e) {
    if (seq !== scanSeq) return;
    library.error = errText(e, t('local.scanFailed'));
  } finally {
    if (seq === scanSeq) library.scanning = false;
  }
}

export async function chooseDirectory(): Promise<void> {
  const dir = await callSafe<string | null>('selectDir', [], null);
  if (!dir) return;
  library.dirPath = dir;
  await setPref('localDirPath', dir);
  await scanLibrary(dir);
}

export function toggleSelect(song: LocalSong): void {
  const key = song.filePath;
  if (!key) return;
  if (library.selected.has(key)) library.selected.delete(key);
  else library.selected.add(key);
}

export function isSelected(song: LocalSong | null | undefined): boolean {
  return !!song && library.selected.has(song.filePath as string);
}

export function toggleSelectAll(): void {
  const list = visibleSongs.value;
  if (library.selected.size >= list.length) {
    library.selected.clear();
    return;
  }
  for (const s of list) if (s.filePath) library.selected.add(s.filePath);
}

export function selectedSongs(): LocalSong[] {
  return visibleSongs.value.filter((s) => library.selected.has(s.filePath as string));
}

export function addSelectedToQueue(): void {
  const list = selectedSongs();
  if (!list.length) { toast.warn(t('toast.localNeedSelect')); return; }
  const n = appendToQueue(list);
  toast.success(t('toast.localQueuedBatch', { n }));
}

export async function deleteSong(song: LocalSong): Promise<void> {
  const ok = await confirmDialog({
    title: t('local.moveToTrash'),
    body: t('local.confirmMoveToTrash', { title: song.title }),
    danger: true,
    okText: t('local.moveToTrash'),
  });
  if (!ok) return;
  const fail: DeleteFileResult = { success: false };
  const r = await callSafe<DeleteFileResult, DeleteFileResult>('deleteFile', [song.filePath], fail);
  if (r && r.success) {
    library.songs = library.songs.filter((s) => s.filePath !== song.filePath);
    library.selected.delete(song.filePath as string);
    toast.success(t('toast.localTrashed'));
  } else {
    toast.error((r && r.error) || t('toast.deleteFailedShort'));
  }
}

export function openInFolder(song: LocalSong | null | undefined): void {
  if (song && song.filePath) void callSafe('openFolder', [song.filePath], null);
}