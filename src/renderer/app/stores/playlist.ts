/**
 * stores/playlist.ts —— 用户歌单与收藏
 *
 * 收藏是 id='favorites' 的系统歌单（与主进程同一事实来源），
 * 红心状态一律从它派生，前端不维护第二份集合。
 */
import { reactive, computed } from 'vue';
import type { ComputedRef } from 'vue';
import { call, callSafe } from '../core/bridge';
import { normalizeSong, songKey } from '../core/song';
import type { Song, SongLike } from '../core/song';
import { toast, errText } from '../core/toast';
import { promptDialog, confirmDialog } from '../core/dialog';
import { t } from '../core/i18n';
import { downloadSongs } from './search';
import type { MutationResult, SavePlaylistResult, UserPlaylist } from './types';

export const FAVORITES_ID = 'favorites';

/** 歌单域状态 */
interface PlaylistsState {
  lists: UserPlaylist[];
  activeId: string;
  loading: boolean;
  error: string;
  keyword: string;
  sort: string;
  batchMode: boolean;
  selected: Set<string>;
  trashMode: boolean;
  trash: UserPlaylist[];
  /** 跨源「我的歌」聚合视图（R-07）：收藏歌单专用的同曲合并展示 */
  aggregate: AggregateState;
}

export interface AggregateState {
  active: boolean;
  loading: boolean;
  songs: Song[];
  stats: Record<string, unknown> | null;
  failed: string[];
  error: string;
}

export const playlists = reactive<PlaylistsState>({
  lists: [],
  activeId: FAVORITES_ID,
  loading: false,
  error: '',
  keyword: '',
  sort: 'default',
  batchMode: false,
  selected: new Set<string>(),
  trashMode: false,
  trash: [],
  aggregate: {
    active: false,
    loading: false,
    songs: [],
    stats: null,
    failed: [],
    error: '',
  },
});

export const activePlaylist: ComputedRef<UserPlaylist | null> = computed(
  () => playlists.lists.find((p) => p.id === playlists.activeId) || playlists.lists[0] || null,
);

export const favoriteKeys: ComputedRef<Set<string>> = computed(() => {
  const fav = playlists.lists.find((p) => p.id === FAVORITES_ID);
  const set = new Set<string>();
  for (const s of (fav && fav.songs) || []) set.add(songKey(s));
  return set;
});

export function isFavorite(song: unknown): boolean {
  return favoriteKeys.value.has(songKey(song));
}

export const activeSongs: ComputedRef<Song[]> = computed(() => {
  const pl = activePlaylist.value;
  let arr = (pl && Array.isArray(pl.songs) ? pl.songs : [])
    .map(normalizeSong)
    .filter((s): s is Song => s !== null);
  const kw = playlists.keyword.trim().toLowerCase();
  if (kw) {
    arr = arr.filter((s) => `${s.title} ${s.artist} ${s.album}`.toLowerCase().includes(kw));
  }
  if (playlists.sort === 'title') {
    arr = arr.slice().sort((a, b) => a.title.localeCompare(b.title, 'zh-Hans-CN'));
  } else if (playlists.sort === 'artist') {
    arr = arr.slice().sort((a, b) => a.artist.localeCompare(b.artist, 'zh-Hans-CN'));
  } else if (playlists.sort === 'duration') {
    arr = arr.slice().sort((a, b) => (b.duration || 0) - (a.duration || 0));
  }
  return arr;
});

export const selectedCount: ComputedRef<number> = computed(() => playlists.selected.size);

export async function loadPlaylists(): Promise<void> {
  playlists.loading = true;
  playlists.error = '';
  try {
    const list = await call<UserPlaylist[]>('getUserPlaylists');
    playlists.lists = Array.isArray(list) ? list : [];
    if (!playlists.lists.some((p) => p.id === playlists.activeId)) {
      playlists.activeId = playlists.lists[0]?.id || FAVORITES_ID;
    }
  } catch (e) {
    playlists.error = errText(e, t('pl.readFailed'));
  } finally {
    playlists.loading = false;
  }
}

export async function loadTrash(): Promise<void> {
  try {
    const list = await call<UserPlaylist[]>('getUserPlaylists', { trash: true });
    // 主进程 trashView 的原样结构是 [{ playlist, deletedAt, daysLeft }]（嵌套不摊平）：
    // 渲染层的回收站行按摊平后的 UserPlaylist 读取（item.name / item.songs / item.daysLeft），
    // 这里做一次显式摊平，避免「删除进回收站后界面显示空白歌单」。
    playlists.trash = (Array.isArray(list) ? list : []).map((raw) => {
      const entry = raw as unknown as { playlist?: UserPlaylist; daysLeft?: unknown };
      if (entry && entry.playlist && typeof entry.playlist === 'object') {
        return {
          ...entry.playlist,
          daysLeft: typeof entry.daysLeft === 'number' ? entry.daysLeft : null,
        };
      }
      return raw;
    });
  } catch (_e) {
    playlists.trash = [];
  }
}

export function selectPlaylist(id: string): void {
  playlists.activeId = id;
  playlists.selected.clear();
  playlists.batchMode = false;
  playlists.trashMode = false;
  playlists.aggregate.active = false;
}

/* ── 跨源「我的歌」聚合视图（R-07）────────────────────────── */

/** 切换收藏歌单的跨源合并视图；首次打开时向主进程要聚合结果 */
export async function toggleAggregateFavorites(): Promise<void> {
  if (playlists.activeId !== FAVORITES_ID) return;
  if (playlists.aggregate.active) {
    playlists.aggregate.active = false;
    return;
  }
  await loadAggregateFavorites();
}

export async function loadAggregateFavorites(): Promise<void> {
  if (playlists.aggregate.loading) return;
  playlists.aggregate.loading = true;
  playlists.aggregate.error = '';
  try {
    const r = await call<Record<string, unknown>>('aggregateCrossSource', { markDuplicates: true, orderMerged: true });
    const rawSongs = r && Array.isArray(r.songs) ? (r.songs as SongLike[]) : [];
    playlists.aggregate.songs = rawSongs.map(normalizeSong).filter((s): s is Song => s !== null);
    playlists.aggregate.stats = r && typeof r.stats === 'object' ? (r.stats as Record<string, unknown>) : null;
    playlists.aggregate.failed = r && Array.isArray(r.failed) ? (r.failed as unknown[]).map(String) : [];
    playlists.aggregate.active = true;
  } catch (e) {
    playlists.aggregate.error = errText(e, t('pl.aggregateFailed'));
    playlists.aggregate.active = false;
  } finally {
    playlists.aggregate.loading = false;
  }
}

export async function createPlaylist(): Promise<void> {
  const name = await promptDialog({
    title: t('pl.newTitle'), inputLabel: t('pl.nameLabel'), placeholder: t('pl.namePlaceholder'), okText: t('pl.create'),
  });
  if (!name || !name.trim()) return;
  const r = await callSafe<SavePlaylistResult | null>('saveUserPlaylist', [{ name: name.trim() }], null);
  if (r && r.success) {
    toast.success(t('toast.plCreated'));
    await loadPlaylists();
    if (r.playlist) selectPlaylist(r.playlist.id);
  } else {
    toast.error((r && r.error) || t('pl.createFailed'));
  }
}

export async function renamePlaylist(pl: UserPlaylist | null | undefined): Promise<void> {
  if (!pl || pl.system) return;
  const name = await promptDialog({
    title: t('pl.renameTitle'), inputLabel: t('pl.nameLabel'), value: pl.name, okText: t('settings.accounts.save'),
  });
  if (!name || !name.trim() || name === pl.name) return;
  const r = await callSafe<SavePlaylistResult | null>('saveUserPlaylist', [{ ...pl, name: name.trim() }], null);
  if (r && r.success) {
    toast.success(t('pl.renamed'));
    await loadPlaylists();
  } else {
    toast.error((r && r.error) || t('pl.renameFailed'));
  }
}

export async function removePlaylist(pl: UserPlaylist | null | undefined): Promise<void> {
  if (!pl || pl.system) return;
  const ok = await confirmDialog({
    title: t('pl.deleteTitle'), body: t('pl.deleteBody', { name: pl.name }), danger: true, okText: t('pl.card.delete'),
  });
  if (!ok) return;
  const r = await callSafe<MutationResult | null>('deleteUserPlaylist', [pl.id], null);
  if (r && r.success) {
    toast.success(t('pl.movedToTrash'));
    await loadPlaylists();
  } else {
    toast.error((r && r.error) || t('toast.deleteFailedShort'));
  }
}

export async function restorePlaylist(item: UserPlaylist): Promise<void> {
  const r = await callSafe<SavePlaylistResult | null>('saveUserPlaylist', [item], null);
  if (r && r.success) {
    toast.success(t('pl.restored'));
    await Promise.all([loadPlaylists(), loadTrash()]);
  } else {
    toast.error((r && r.error) || t('toast.plRestoreFailedShort'));
  }
}

export async function purgePlaylist(item: UserPlaylist): Promise<void> {
  const ok = await confirmDialog({
    title: t('pl.trash.purge'), body: t('pl.purgeBody', { name: item.name }), danger: true, okText: t('pl.trash.purge'),
  });
  if (!ok) return;
  const r = await callSafe<MutationResult | null>('deleteUserPlaylist', [item.id], null);
  if (r && r.success) {
    toast.success(t('pl.purged'));
    await loadTrash();
  } else {
    toast.error((r && r.error) || t('toast.deleteFailedShort'));
  }
}

export async function addSongTo(playlistId: string, song: unknown): Promise<boolean> {
  const s = normalizeSong(song);
  if (!s) return false;
  const r = await callSafe<SavePlaylistResult | null>('addToUserPlaylist', [playlistId, s], null);
  if (r && r.success) {
    if (r.skipped) toast.info(t('pl.alreadyIn'));
    else toast.success(t('pl.added'));
    await loadPlaylists();
    return true;
  }
  toast.error((r && r.error) || t('pl.addFailed'));
  return false;
}

export async function addSongToPlaylist(song: unknown): Promise<boolean> {
  const targets = playlists.lists.filter((p) => !p.system);
  if (!targets.length) {
    toast.warn(t('pl.needCreate'));
    return false;
  }
  if (targets.length === 1) return addSongTo(targets[0].id, song);
  // 多个歌单：用选择式提示（prompt 输入名称最直接，避免再造一个弹层）
  const name = await promptDialog({
    title: t('pl.addTitle'), inputLabel: t('pl.chooseLabel', { names: targets.map((p) => p.name).join(' / ') }),
    placeholder: targets[0].name, okText: t('pl.add'),
  });
  if (!name) return false;
  // 名字对不上时不能悄悄落到第一个歌单：那是写错地方。没有就说明，不加。
  const wanted = name.trim();
  const target = targets.find((p) => p.name === wanted)
    || targets.find((p) => p.name.trim().toLowerCase() === wanted.toLowerCase());
  if (!target) {
    toast.warn(t('pl.chooseMissing', { name: wanted }));
    return false;
  }
  return addSongTo(target.id, song);
}

/** 右键菜单的「新建歌单…」：建好后直接把这首歌加进去 */
export async function addSongToNewPlaylist(song: unknown): Promise<boolean> {
  const name = await promptDialog({
    title: t('pl.newTitle'), inputLabel: t('pl.nameLabel'), placeholder: t('pl.namePlaceholder'), okText: t('pl.create'),
  });
  if (!name || !name.trim()) return false;
  const r = await callSafe<SavePlaylistResult | null>('saveUserPlaylist', [{ name: name.trim() }], null);
  if (!r || !r.success || !r.playlist) {
    toast.error((r && r.error) || t('pl.createFailed'));
    return false;
  }
  await loadPlaylists();
  return addSongTo(r.playlist.id, song);
}

export async function removeSongFrom(playlistId: string, song: unknown): Promise<void> {
  const s = normalizeSong(song);
  if (!s) return;
  const r = await callSafe<MutationResult | null>('removeFromUserPlaylist', [playlistId, s.id, s.source], null);
  if (r && r.success) {
    await loadPlaylists();
  } else {
    toast.error((r && r.error) || t('toast.plRemoveFailedShort'));
  }
}

async function removedOk(playlistId: string, song: { id?: unknown; source?: unknown }): Promise<boolean> {
  const r = await callSafe<MutationResult | null>(
    'removeFromUserPlaylist',
    [playlistId, song.id, song.source],
    null,
  );
  return !!(r && r.success);
}

function keepFailedSelected(failed: unknown[]): void {
  playlists.batchMode = true;
  playlists.selected.clear();
  for (const s of failed) {
    const k = songKey(normalizeSong(s));
    if (k) playlists.selected.add(k);
  }
}

export async function removeSelected(): Promise<void> {
  const pl = activePlaylist.value;
  if (!pl) return;
  const songs = activeSongs.value.filter((s) => playlists.selected.has(songKey(s)));
  if (!songs.length) return;
  const failed: Song[] = [];
  let ok = 0;
  for (const s of songs) {
    if (await removedOk(pl.id, s)) ok += 1;
    else failed.push(s);
  }
  await loadPlaylists();
  if (failed.length) {
    keepFailedSelected(failed);
    toast.error(t('pl.removePartial', { ok, fail: failed.length }));
    return;
  }
  playlists.selected.clear();
  playlists.batchMode = false;
  toast.success(t('pl.removedCount', { n: songs.length }));
}

export async function toggleFavorite(song: unknown): Promise<void> {
  const s = normalizeSong(song);
  if (!s) return;
  const r = await callSafe<MutationResult | null>('toggleFavorite', [s.source, s.id, s], null);
  if (r && r.success) {
    await loadPlaylists();
    toast.success(r.favorited ? t('pl.favorited') : t('pl.unfavorited'));
  } else {
    toast.error((r && r.error) || t('pl.opFailed'));
  }
}

export function toggleSelect(song: unknown): void {
  const k = songKey(song);
  if (playlists.selected.has(k)) playlists.selected.delete(k);
  else playlists.selected.add(k);
}

export function isSelected(song: unknown): boolean {
  return playlists.selected.has(songKey(song));
}

export function toggleSelectAll(): void {
  const list = activeSongs.value;
  if (playlists.selected.size >= list.length) {
    playlists.selected.clear();
    return;
  }
  for (const s of list) playlists.selected.add(songKey(s));
}

export async function downloadActive(): Promise<void> {
  const list = activeSongs.value;
  if (!list.length) { toast.warn(t('toast.playlistEmpty')); return; }
  await downloadSongs(list);
}

/** 去重：同 source+id 只保留第一条，其余逐条移除 */
export async function dedupeActive(): Promise<void> {
  const pl = activePlaylist.value;
  if (!pl) return;
  const seen = new Set<string>();
  const dups: SongLike[] = [];
  for (const s of (pl.songs || [])) {
    const k = songKey(normalizeSong(s));
    if (!k) continue;
    if (seen.has(k)) dups.push(s);
    else seen.add(k);
  }
  if (!dups.length) { toast.info(t('pl.noDupFound')); return; }
  const ok = await confirmDialog({
    title: t('pl.dedupeTitle'), body: t('pl.dedupeBody', { n: dups.length }), okText: t('pl.dedupeOk'),
  });
  if (!ok) return;
  const failed: SongLike[] = [];
  let removed = 0;
  for (const s of dups) {
    if (await removedOk(pl.id, s)) removed += 1;
    else failed.push(s);
  }
  await loadPlaylists();
  if (failed.length) {
    keepFailedSelected(failed);
    toast.error(t('pl.removePartial', { ok: removed, fail: failed.length }));
    return;
  }
  toast.success(t('pl.dedupedCount', { n: dups.length }));
}

/** 导出当前歌单为 M3U 文本并复制到剪贴板 */
export async function exportActiveM3U(): Promise<void> {
  const pl = activePlaylist.value;
  if (!pl) return;
  const lines = ['#EXTM3U'];
  for (const s of activeSongs.value) {
    lines.push(`#EXTINF:${Math.round((Number(s.duration) || 0) / 1000)},${s.artist || ''} - ${s.title}`);
    lines.push(s.filePath || `# source:${s.source} id:${s.id}`);
  }
  const text = lines.join('\n');
  try {
    await navigator.clipboard.writeText(text);
    toast.success(t('pl.copiedM3U', { n: activeSongs.value.length }));
  } catch (_e) {
    toast.error(t('pl.copyFailed'));
  }
}