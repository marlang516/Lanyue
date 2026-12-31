<script setup lang="ts">
import { onMounted, computed, ref } from 'vue';
import {
  playlists, activePlaylist, activeSongs, selectedCount, loadPlaylists, loadTrash,
  selectPlaylist, createPlaylist, renamePlaylist, removePlaylist, restorePlaylist, purgePlaylist,
  removeSongFrom, removeSelected, toggleSelect, toggleSelectAll, downloadActive,
  dedupeActive, exportActiveM3U, toggleAggregateFavorites, FAVORITES_ID,
  reorderActive, moveSelectedToPlaylist, moveSelectedToNewPlaylist,
} from '../stores/playlist';
import { platformName } from '../core/format';
import { pickDialog } from '../core/dialog';
import { player, currentKey, playFromList, appendToQueue } from '../stores/player';
import { setView } from '../stores/ui';
import { downloadSongs } from '../stores/search';
import type { SongLike } from '../core/song';
import { toast } from '../core/toast';
import { t } from '../core/i18n';
import SongTable from '../components/data/SongTable.vue';
import Icon from '../components/common/Icon.vue';

/** 排序档位 → 词条键；模块级只留键名，文字随语言切换重算 */
const SORT_KEYS: Record<string, string> = {
  default: 'pl.sortDefault',
  title: 'pl.sortTitle',
  artist: 'pl.sortArtist',
  duration: 'pl.sortDuration',
};

const SORTS = computed(() => [
  { id: 'default', label: t(SORT_KEYS.default) },
  { id: 'title', label: t(SORT_KEYS.title) },
  { id: 'artist', label: t(SORT_KEYS.artist) },
  { id: 'duration', label: t(SORT_KEYS.duration) },
]);

onMounted(async () => {
  await Promise.all([loadPlaylists(), loadTrash()]);
});

/** R-07：收藏歌单的跨源合并视图（只在该歌单 + 聚合激活时替换展示列表） */
const isFavorites = computed(() => activePlaylist.value?.id === FAVORITES_ID);
const playable = computed(() => (playlists.aggregate.active ? playlists.aggregate.songs : activeSongs.value));

function onPlay(i: number) {
  if (playable.value[i]) playFromList(playable.value, i);
}

function onQueue(song: SongLike) {
  const n = appendToQueue([song]);
  toast.success(t('search.queued', { n }));
}

async function onDownload(song: SongLike) {
  await downloadSongs([song]);
}

function onRemove(song: SongLike) {
  if (!activePlaylist.value) return;
  removeSongFrom(activePlaylist.value.id, song);
}

/** 拖拽排序仅在默认顺序 + 未搜索 + 非聚合视图下开放（展示下标 = 存储下标） */
const canReorder = computed(() => (
  !!activePlaylist.value
  && !playlists.aggregate.active
  && !playlists.batchMode
  && playlists.sort === 'default'
  && !playlists.keyword.trim()
));

/** 右键菜单「移动到歌单」的源歌单；聚合视图的条目不属于当前歌单，不给移动 */
const moveSourceId = computed<string | null>(() => (
  activePlaylist.value && !playlists.aggregate.active ? activePlaylist.value.id : null
));

function onReorder(from: number, to: number) {
  void reorderActive(from, to);
}

const MOVE_NEW_ID = '__new__';

/** 次要操作收进「更多」菜单，避免歌单头部按钮堆满 */
const moreOpen = ref(false);
function runMore(fn: () => void): void {
  moreOpen.value = false;
  fn();
}

/** 批量移动到歌单：选目标（现有歌单或新建）后原子迁移 */
async function onMoveSelected() {
  const pl = activePlaylist.value;
  if (!pl || !selectedCount.value) return;
  const targets = playlists.lists.filter((p) => p.id !== pl.id);
  const pick = await pickDialog({
    title: t('pl.moveTitle'),
    body: t('pl.moveBody', { n: selectedCount.value }),
    options: [
      ...targets.map((p) => ({ id: p.id, label: p.name, hint: t('pl.count', { n: (p.songs || []).length }) })),
      { id: MOVE_NEW_ID, label: t('pl.moveNew'), hint: '' },
    ],
  });
  if (!pick) return;
  if (pick === MOVE_NEW_ID) await moveSelectedToNewPlaylist();
  else await moveSelectedToPlaylist(pick);
}

function openTrash() {
  playlists.trashMode = true;
  loadTrash();
}

function exitTrash() {
  playlists.trashMode = false;
}

function playAll() {
  if (!playable.value.length) return toast.warn(t('toast.playlistEmpty'));
  playFromList(playable.value, 0);
}

function onExport() {
  exportActiveM3U();
}

/** 排序下拉：取值按 HTMLSelectElement 收窄 */
function onSortChange(e: Event) {
  if (e.target instanceof HTMLSelectElement) playlists.sort = e.target.value;
}

/** 封面加载失败时移除自身（与原内联 handler 等价，额外容忍 target 为空） */
function dropBrokenImg(e: Event): void {
  if (e.target instanceof HTMLElement) e.target.remove();
}
</script>

<template>
  <div class="pv">
    <aside class="side ly-card">
      <div class="side-head">
        <h2>{{ t('pl.mine') }}</h2>
        <button class="ly-icon-btn" :title="t('pl.newTitle')" :aria-label="t('pl.newTitle')" @click="createPlaylist">
          <Icon name="plus" />
        </button>
      </div>

      <button
        v-for="pl in playlists.lists" :key="pl.id"
        class="plitem" :class="{ on: !playlists.trashMode && playlists.activeId === pl.id }"
        @click="selectPlaylist(pl.id)"
      >
        <span class="plico" :class="{ fav: pl.id === 'favorites' }">
          <Icon :name="pl.id === 'favorites' ? 'heart' : 'playlist'" :size="15" />
        </span>
        <span class="pltx">
          <b>{{ pl.name }}</b>
          <small>{{ t('pl.count', { n: (pl.songs || []).length }) }}</small>
        </span>
      </button>

      <button class="plitem trash" :class="{ on: playlists.trashMode }" @click="openTrash">
        <span class="plico"><Icon name="trash" :size="15" /></span>
        <span class="pltx">
          <b>{{ t('pl.trash') }}</b>
          <small>{{ t('pl.trashCount', { n: playlists.trash.length }) }}</small>
        </span>
      </button>
    </aside>

    <section class="detail ly-card">
      <!-- 回收站 -->
      <template v-if="playlists.trashMode">
        <header class="head">
          <div>
            <h2>{{ t('pl.trash') }}</h2>
            <p>{{ t('pl.trashHint') }}</p>
          </div>
          <button class="ly-btn" @click="exitTrash">{{ t('pl.backToLists') }}</button>
        </header>
        <div class="body">
          <div v-if="!playlists.trash.length" class="ly-empty">
            <Icon name="trash" /><b>{{ t('pl.trashEmpty') }}</b>
          </div>
          <div v-else class="trash-list">
            <div v-for="item in playlists.trash" :key="item.id" class="trash-row">
              <span class="tico"><Icon name="playlist" :size="16" /></span>
              <div class="ttx">
                <b>{{ item.name }}</b>
                <small>{{ t('pl.trashMeta', { n: (item.songs || []).length, d: item.daysLeft ?? '—' }) }}</small>
              </div>
              <button class="ly-btn ly-btn-sm" @click="restorePlaylist(item)">{{ t('pl.restore') }}</button>
              <button class="ly-btn ly-btn-sm ly-btn-danger" @click="purgePlaylist(item)">{{ t('pl.trash.purge') }}</button>
            </div>
          </div>
        </div>
      </template>

      <!-- 歌单详情 -->
      <template v-else-if="playlists.loading">
        <header class="head"><h2>{{ t('pl.loading') }}</h2></header>
        <div class="body"><div class="ly-empty"><b>{{ t('pl.loading') }}</b></div></div>
      </template>
      <template v-else-if="playlists.error">
        <header class="head"><h2>{{ playlists.error }}</h2></header>
        <div class="body">
          <div class="ly-empty">
            <Icon name="warning" />
            <b>{{ playlists.error }}</b>
            <button type="button" class="ly-btn" @click="loadPlaylists">{{ t('pl.retry') }}</button>
          </div>
        </div>
      </template>
      <template v-else>
        <header class="head" v-if="activePlaylist">
          <div class="cover" :class="{ fav: activePlaylist.id === 'favorites' }">
            <img v-if="activePlaylist.cover" :src="activePlaylist.cover" alt="" @error="dropBrokenImg" />
            <Icon v-else :name="activePlaylist.id === 'favorites' ? 'heart' : 'playlist'" :size="28" />
          </div>
          <div class="htx">
            <h2>{{ activePlaylist.name }}</h2>
            <p>
              {{ t('pl.count', { n: playable.length }) }}
              <template v-if="activePlaylist.updatedAt"> · {{ t('pl.updatedAt', { date: new Date(activePlaylist.updatedAt).toLocaleDateString() }) }}</template>
              <template v-if="activePlaylist.system"> · {{ t('pl.system') }}</template>
            </p>
          </div>
          <div class="hacts">
            <button class="ly-btn ly-btn-primary" @click="playAll"><Icon name="play" :size="12" /> {{ t('pl.playAll') }}</button>
            <button class="ly-btn" @click="downloadActive"><Icon name="download" :size="14" /> {{ t('pl.downloadAll') }}</button>
            <div class="more-wrap" @mouseleave="moreOpen = false">
              <button
                class="ly-btn" :class="{ 'ly-btn-primary': moreOpen }"
                :title="t('pl.moreActions')" :aria-label="t('pl.moreActions')"
                :aria-expanded="moreOpen" @click="moreOpen = !moreOpen"
              ><Icon name="more" :size="14" /></button>
              <div v-if="moreOpen" class="hmore ly-card" role="menu">
                <button type="button" role="menuitem" @click="runMore(dedupeActive)">
                  <Icon name="layers" :size="14" /> {{ t('pl.dedupe') }}
                </button>
                <button type="button" role="menuitem" :title="t('pl.exportTitle')" @click="runMore(onExport)">
                  <Icon name="copy" :size="14" /> {{ t('pl.export') }}
                </button>
                <button
                  v-if="isFavorites" type="button" role="menuitem"
                  :class="{ on: playlists.aggregate.active }" :aria-pressed="playlists.aggregate.active"
                  :disabled="playlists.aggregate.loading" @click="runMore(toggleAggregateFavorites)"
                >
                  <Icon name="layers" :size="14" /> {{ playlists.aggregate.loading ? t('pl.aggregateLoading') : t('pl.aggregateToggle') }}
                </button>
                <button v-if="!playlists.aggregate.active" type="button" role="menuitem" :class="{ on: playlists.batchMode }" @click="runMore(() => { playlists.batchMode = !playlists.batchMode; playlists.selected.clear(); })">
                  <Icon name="check" :size="14" /> {{ t('download.select') }}
                </button>
                <button v-if="!activePlaylist.system" type="button" role="menuitem" @click="runMore(() => renamePlaylist(activePlaylist))">
                  <Icon name="edit" :size="14" /> {{ t('pl.rename') }}
                </button>
                <button
                  v-if="!activePlaylist.system" type="button" role="menuitem" class="danger ly-btn-danger"
                  :aria-label="t('pl.deleteLabel', { name: activePlaylist.name })" :title="t('pl.deleteLabel', { name: activePlaylist.name })"
                  @click="runMore(() => removePlaylist(activePlaylist))"
                ><Icon name="trash" :size="14" /> {{ t('pl.deleteLabel', { name: activePlaylist.name }) }}</button>
              </div>
            </div>
          </div>
        </header>
        <header v-else class="head"><h2>{{ t('pl.card.empty') }}</h2></header>

        <div class="tools">
          <div class="ly-search kw">
            <Icon name="search" :size="16" />
            <input v-model="playlists.keyword" :placeholder="t('pl.searchPlaceholder')" :aria-label="t('pl.searchLabel')" />
          </div>
          <select class="ly-input sort" :value="playlists.sort" :aria-label="t('pl.sortLabel')" @change="onSortChange">
            <option v-for="s in SORTS" :key="s.id" :value="s.id">{{ s.label }}</option>
          </select>
          <span v-if="canReorder" class="drag-hint">{{ t('pl.dragHint') }}</span>
        </div>

        <div class="body">
          <p v-if="playlists.aggregate.active" class="agg-note">{{ t('pl.aggregateHint') }}</p>
          <p v-if="playlists.aggregate.error" class="agg-note err">{{ playlists.aggregate.error }}</p>
          <p v-if="playlists.aggregate.active && playlists.aggregate.failed.length" class="agg-note err">{{ t('pl.aggregatePartial', { names: playlists.aggregate.failed.map(platformName).join(t('common.listSep')) }) }}</p>
          <SongTable
            :songs="playable" :active-key="currentKey"
            :selected="playlists.batchMode && !playlists.aggregate.active ? playlists.selected : null"
            :batch-mode="playlists.batchMode && !playlists.aggregate.active"
            :empty-text="t('pl.emptySongs')" :empty-hint="t('pl.emptySongsHint')"
            :removable="!playlists.trashMode" :move-from="moveSourceId"
            :reorderable="canReorder"
            @play="onPlay" @queue="onQueue" @download="onDownload" @select="toggleSelect" @remove="onRemove"
            @reorder="onReorder"
          />
          <div v-if="!playable.length" class="empty-cta">
            <button class="ly-btn ly-btn-primary" @click="setView('search')"><Icon name="search" :size="14" /> {{ t('common.goSearch') }}</button>
          </div>
        </div>

        <footer v-if="playlists.batchMode && !playlists.aggregate.active" class="batch">
          <label class="all"><input type="checkbox" :checked="selectedCount > 0 && selectedCount >= activeSongs.length" @change="toggleSelectAll" /> {{ t('search.selectAll') }}</label>
          <span class="ly-num">{{ t('search.selected', { count: selectedCount }) }}</span>
          <button class="ly-btn" :disabled="!selectedCount" @click="onMoveSelected"><Icon name="playlist" :size="14" /> {{ t('pl.moveSelected') }}</button>
          <button class="ly-btn ly-btn-danger" :disabled="!selectedCount" @click="removeSelected">{{ t('pl.row.remove') }}</button>
          <button class="ly-btn ly-btn-ghost" @click="playlists.batchMode = false; playlists.selected.clear()">{{ t('pl.exitSelect') }}</button>
        </footer>
      </template>
    </section>
  </div>
</template>

<style scoped>
.pv { flex: 1; min-height: 0; display: grid; grid-template-columns: 250px 1fr; gap: var(--gap-app); }
.side { min-height: 0; display: flex; flex-direction: column; gap: 4px; padding: var(--sp-4) var(--sp-3); overflow-y: auto; }
.side-head { display: flex; align-items: center; justify-content: space-between; padding: 0 var(--sp-2) var(--sp-2); }
.side-head h2 { font-size: var(--fs-lg); font-weight: var(--fw-bold); }
.agg-note { margin: 0 0 var(--sp-2); font-size: var(--fs-xs); color: var(--ink-3); line-height: 1.6; }
.agg-note.err { color: var(--danger, #d9534f); }
.plitem {
  display: flex; align-items: center; gap: var(--sp-3);
  padding: 8px var(--sp-3); border: 0; border-radius: var(--r-md);
  background: transparent; text-align: left; cursor: pointer; color: inherit;
  transition: background var(--dur-1);
}
.plitem:hover { background: var(--glass-3); }
.plitem.on { background: var(--accent-soft); box-shadow: inset 0 0 0 1px var(--accent-line); }
.plico {
  width: 32px; height: 32px; flex-shrink: 0; border-radius: 10px;
  display: inline-flex; align-items: center; justify-content: center;
  background: var(--glass-3); color: var(--ink-2);
}
.plico.fav { background: linear-gradient(135deg, rgba(255, 95, 176, .22), rgba(124, 92, 255, .2)); color: var(--au-3-ink); }
.pltx { min-width: 0; display: flex; flex-direction: column; }
.pltx b { font-size: var(--fs-sm); font-weight: var(--fw-med); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.pltx small { font-size: var(--fs-2xs); color: var(--ink-3); margin-top: 1px; }
.plitem.trash { margin-top: auto; border-top: 1px solid var(--hairline); padding-top: 10px; border-radius: 0; }

.detail { min-height: 0; display: flex; flex-direction: column; padding: var(--sp-4) var(--sp-5); overflow: hidden; }
.head { display: flex; align-items: center; gap: var(--sp-4); padding-bottom: var(--sp-3); }
.cover {
  width: 72px; height: 72px; flex-shrink: 0; border-radius: var(--r-lg);
  overflow: hidden; display: flex; align-items: center; justify-content: center;
  background: linear-gradient(135deg, var(--glass-2), var(--accent-soft)); color: var(--ink-3);
}
.cover.fav { color: var(--au-3-ink); background: linear-gradient(135deg, rgba(255, 95, 176, .25), rgba(124, 92, 255, .22)); }
.cover img { width: 100%; height: 100%; object-fit: cover; }
.htx { flex: 1; min-width: 0; }
.htx h2 { font-size: var(--fs-2xl); font-weight: var(--fw-black); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.htx p { margin-top: 3px; font-size: var(--fs-xs); color: var(--ink-3); }
.hacts { display: flex; align-items: center; gap: var(--sp-2); flex-wrap: wrap; justify-content: flex-end; max-width: 55%; }
.more-wrap { position: relative; display: inline-flex; }
.hmore {
  position: absolute; top: calc(100% + 6px); right: 0; z-index: var(--z-popover);
  min-width: 190px; max-width: 280px; padding: var(--sp-1);
  display: flex; flex-direction: column; gap: 2px;
  background: var(--surface-popover);
  backdrop-filter: blur(28px) saturate(140%);
  -webkit-backdrop-filter: blur(28px) saturate(140%);
  border-radius: var(--r-md); box-shadow: var(--shadow-pop);
}
.hmore button {
  display: flex; align-items: center; gap: var(--sp-2);
  height: 34px; padding: 0 var(--sp-3); border: 0; border-radius: var(--r-sm);
  background: transparent; color: var(--ink-2); font-size: var(--fs-sm);
  text-align: left; cursor: pointer; white-space: nowrap;
  overflow: hidden; text-overflow: ellipsis;
}
.hmore button:hover { background: var(--glass-3); color: var(--ink); }
.hmore button.on { color: var(--au-1-ink); background: var(--accent-soft); }
.hmore button.danger { color: var(--danger-ink); }
.hmore button.danger:hover { background: rgba(229, 72, 77, .1); }

.tools { display: flex; gap: var(--sp-2); align-items: center; padding: var(--sp-2) 0 var(--sp-3); border-bottom: 1px solid var(--hairline); }
.kw { flex: 1; min-width: 200px; }
.sort { width: 130px; flex-shrink: 0; height: 36px; }
.drag-hint { font-size: var(--fs-2xs); color: var(--ink-3); white-space: nowrap; }
.body { flex: 1; min-height: 0; display: flex; flex-direction: column; padding-top: var(--sp-3); overflow: hidden; }
.empty-cta { display: flex; justify-content: center; padding: 0 0 var(--sp-4); }
.batch { flex-shrink: 0; display: flex; align-items: center; gap: var(--sp-3); padding-top: var(--sp-3); border-top: 1px solid var(--hairline); }
.batch .all { display: flex; align-items: center; gap: var(--sp-2); font-size: var(--fs-sm); color: var(--ink-2); }
.batch input { accent-color: var(--au-1-ink); }

.trash-list { display: flex; flex-direction: column; gap: 2px; overflow-y: auto; }
.trash-row { display: flex; align-items: center; gap: var(--sp-3); padding: 10px var(--sp-3); border-radius: var(--r-md); }
.trash-row:hover { background: var(--glass-3); }
.tico { width: 34px; height: 34px; border-radius: 10px; background: var(--glass-3); display: inline-flex; align-items: center; justify-content: center; color: var(--ink-3); }
.ttx { flex: 1; min-width: 0; }
.ttx b { display: block; font-size: var(--fs-sm); font-weight: var(--fw-med); }
.ttx small { font-size: var(--fs-2xs); color: var(--ink-3); }

/* 窄窗：标题独占一行，操作组整体下移，防止 hacts 把歌名压到 0 宽或逐字竖排 */
@media (max-width: 1100px) {
  .pv { grid-template-columns: 210px 1fr; }
  .head { flex-wrap: wrap; }
  .htx { flex: 1 1 100%; }
  .hacts { flex-shrink: 0; justify-content: flex-start; max-width: none; }
}
@media (max-width: 920px) {
  .pv { grid-template-columns: 180px 1fr; }
  .cover { width: 56px; height: 56px; }
  .detail { padding: var(--sp-3); }
}
</style>