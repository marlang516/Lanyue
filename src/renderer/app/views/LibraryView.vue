<script setup lang="ts">
import { computed, onMounted } from 'vue';
import {
  library, filteredSongs, formats, libraryStats, selectedCount, SORT_OPTIONS, LIBRARY_VIEWS,
  groups, focusGroup, visibleSongs,
  initLibrary, scanLibrary, chooseDirectory, toggleSelect, toggleSelectAll,
  addSelectedToQueue, deleteSong, openInFolder, setView, openGroup, closeGroup,
  cancelScan, fetchSelectedLyrics, cancelFetchLyrics,
} from '../stores/library';
import type { LibraryView } from '../stores/library';
import type { LocalSong } from '../stores/types';
import { player, currentKey, playFromList, appendToQueue } from '../stores/player';
import { fmtSize, timeAgo } from '../core/format';
import { toast } from '../core/toast';
import { t } from '../core/i18n';
import { isUndecodableExt, isUndecodablePath } from '../../../shared/audioFormats.mjs';
import SongTable from '../components/data/SongTable.vue';
import LibraryGrid from '../components/data/LibraryGrid.vue';
import Icon from '../components/common/Icon.vue';

onMounted(initLibrary);

/** 排序项的文案跟着语言走，模板里读这一份。 */
const sortOptions = computed(() => SORT_OPTIONS.value);
const viewOptions = computed(() => LIBRARY_VIEWS.value);

const viewTitle = computed(() => {
  if (library.view === 'albums') return t('local.viewAlbums');
  if (library.view === 'artists') return t('local.viewArtists');
  if (library.view === 'folders') return t('local.viewFolders');
  return t('library.tabFiles');
});

const detail = computed(() => focusGroup.value);

const detailIcon = computed(() => {
  if (library.view === 'artists') return 'mic';
  if (library.view === 'folders') return 'folder';
  return 'disc';
});

const detailTitle = computed(() => {
  const g = detail.value;
  if (!g) return '';
  if (g.title) return g.title;
  return library.view === 'artists' ? t('common.unknownArtist') : t('local.unknownAlbum');
});

const detailSubtitle = computed(() => {
  const g = detail.value;
  if (!g) return '';
  const count = t('local.trackCount', { n: g.count });
  if (library.view === 'albums') return `${g.subtitle || t('common.unknownArtist')} · ${count}`;
  if (library.view === 'folders') return `${count} · ${fmtSize(g.size)}`;
  return count;
});

/** 当前播放内核解不了的本地格式：点播前明确告知，而不是让它抛解码失败 */
function undecodable(song: LocalSong): boolean {
  return song.ext ? isUndecodableExt(song.ext) : isUndecodablePath(song.filePath || '');
}

function warnUnsupported(song: LocalSong): void {
  const ext = String(song.ext || '').replace('.', '').toUpperCase();
  toast.warn(t('local.unsupportedFormat', { ext }));
}

function onPlay(i: number) {
  const list = visibleSongs.value;
  const song = list[i];
  if (!song) return;
  if (undecodable(song)) {
    warnUnsupported(song);
    return;
  }
  playFromList(list, i);
}

function onQueue(song: LocalSong) {
  const n = appendToQueue([song]);
  toast.success(t('toast.localQueuedOne', { n }));
}

function onOpenGroup(group: { key: string }) {
  openGroup(group.key);
}

function playGroup() {
  if (!visibleSongs.value.length) return;
  onPlay(0);
}

function queueGroup() {
  const list = visibleSongs.value;
  if (!list.length) return;
  const n = appendToQueue(list);
  toast.success(t('toast.localQueuedBatch', { n }));
}

/** 下拉框取值：事件目标按 HTMLSelectElement 收窄，非表单元素直接忽略 */
function onSelectValue(e: Event, apply: (v: string) => void): void {
  if (e.target instanceof HTMLSelectElement) apply(e.target.value);
}

function onFormatChange(e: Event) {
  onSelectValue(e, (v) => { library.format = v; });
}

function onQualityChange(e: Event) {
  onSelectValue(e, (v) => { library.quality = v; });
}

function onSortChange(e: Event) {
  onSelectValue(e, (v) => { library.sort = v; });
}

function exitBatch() {
  library.batchMode = false;
  library.selected.clear();
}

function onViewClick(v: LibraryView) {
  setView(v);
}
</script>

<template>
  <div class="lv">
    <section class="head ly-card">
      <div class="line">
        <div class="dir">
          <span class="dico"><Icon name="folder" :size="16" /></span>
          <span class="dpath" :title="library.dirPath">{{ library.dirPath || t('local.noDirSelected') }}</span>
        </div>
        <button class="ly-btn" @click="chooseDirectory">{{ t('local.chooseDir') }}</button>
        <button class="ly-btn ly-btn-primary" :disabled="library.scanning || !library.dirPath" @click="scanLibrary()">
          <Icon name="refresh" :size="14" :class="{ spin: library.scanning }" />
          {{ library.scanning ? t('local.scanning') : t('local.scan') }}
        </button>
        <button v-if="library.scanning" class="ly-btn ly-btn-danger" @click="cancelScan">
          {{ t('local.scanCancel') }}
        </button>
      </div>
      <p v-if="library.scanning && library.scanMsg" class="scan-msg">{{ library.scanMsg }}</p>

      <div class="line">
        <div class="ly-search kw">
          <Icon name="search" :size="16" />
          <input v-model="library.keyword" :placeholder="t('local.filterPh')" :aria-label="t('local.filterAria')" />
        </div>

        <select class="ly-input fmt" :value="library.format" :aria-label="t('local.formatLabel')" @change="onFormatChange">
          <option value="all">{{ t('local.formatAll') }}</option>
          <option v-for="f in formats" :key="f" :value="f">{{ f.toUpperCase() }}</option>
        </select>

        <select class="ly-input qual" :value="library.quality" :aria-label="t('local.qualityLabel')" @change="onQualityChange">
          <option value="all">{{ t('local.qualityAll') }}</option>
          <option value="high">{{ t('local.qualityHighPlus') }}</option>
          <option value="lossless">{{ t('local.qualityLossless') }}</option>
        </select>

        <select class="ly-input sort" :value="library.sort" :aria-label="t('local.sortLabel')" @change="onSortChange">
          <option v-for="o in sortOptions" :key="o.id" :value="o.id">{{ o.label }}</option>
        </select>

        <button class="ly-btn" :class="{ 'ly-btn-primary': library.batchMode }" :aria-pressed="library.batchMode" @click="library.batchMode = !library.batchMode; library.selected.clear()">
          <Icon name="check" :size="14" /> {{ t('local.select') }}
        </button>
      </div>

      <div class="meta">
        <div class="views" role="tablist" :aria-label="t('local.viewLabel')">
          <button
            v-for="v in viewOptions"
            :key="v.id"
            type="button"
            role="tab"
            class="vtab"
            :class="{ on: library.view === v.id }"
            :aria-selected="library.view === v.id"
            @click="onViewClick(v.id)"
          >
            <Icon :name="v.icon" :size="14" /> {{ v.label }}
          </button>
        </div>

        <div class="stats">
          <div class="st"><b>{{ libraryStats.count }}</b><span>{{ t('local.statTracks') }}</span></div>
          <div class="st"><b>{{ formats.length }}</b><span>{{ t('local.formatLabel') }}</span></div>
          <div class="st"><b>{{ fmtSize(libraryStats.size) }}</b><span>{{ t('local.statSize') }}</span></div>
          <div class="st"><b>{{ library.lastScan ? timeAgo(library.lastScan) : '—' }}</b><span>{{ t('local.statLastScan') }}</span></div>
        </div>
      </div>
    </section>

    <section class="body ly-card">
      <header class="bh">
        <div>
          <h2 v-if="detail" class="detail-title">{{ detailTitle }}</h2>
          <h2 v-else>{{ viewTitle }}</h2>
          <p>
            <template v-if="detail">{{ detailSubtitle }}</template>
            <template v-else>
              {{ t('local.countOf', { shown: visibleSongs.length, total: library.songs.length }) }}<template v-if="player.current && player.current.filePath"> · {{ t('local.nowPlaying', { title: player.current.title }) }}</template>
            </template>
          </p>
        </div>
        <button class="ly-btn ly-btn-sm" :title="t('local.reloadIndexTip')" @click="initLibrary">
          <Icon name="refresh" :size="13" /> {{ t('aggregate.refresh') }}
        </button>
      </header>

      <div class="content">
        <div v-if="library.loading" class="skels">
          <div v-for="n in 8" :key="n" class="ly-skeleton" style="height: 52px"></div>
        </div>

        <div v-else-if="library.error" class="ly-empty">
          <Icon name="warning" />
          <b>{{ library.error }}</b>
          <button class="ly-btn ly-btn-sm" @click="scanLibrary()">{{ t('local.retry') }}</button>
        </div>

        <template v-else-if="library.view === 'songs'">
          <SongTable
            local
            :songs="filteredSongs" :active-key="player.current && player.current.filePath ? player.current.filePath : ''"
            :selected="library.batchMode ? library.selected : null" :batch-mode="library.batchMode"
            @play="onPlay" @queue="onQueue" @open="openInFolder" @delete="deleteSong" @select="toggleSelect"
          />
        </template>

        <template v-else-if="detail">
          <div class="group-head">
            <button class="ly-btn ly-btn-sm" @click="closeGroup">
              <Icon name="chevron-left" :size="14" /> {{ t('local.back') }}
            </button>
            <div class="gcover" :class="{ nocover: !detail.cover }">
              <img v-if="detail.cover" :src="detail.cover" alt="" />
              <Icon v-else :name="detailIcon" :size="22" />
            </div>
            <div class="gactions">
              <button class="ly-btn ly-btn-primary ly-btn-sm" @click="playGroup">
                <Icon name="play" :size="13" /> {{ t('local.playAll') }}
              </button>
              <button class="ly-btn ly-btn-sm" @click="queueGroup">
                <Icon name="plus" :size="14" /> {{ t('local.enqueueAll') }}
              </button>
            </div>
          </div>
          <SongTable
            local
            :songs="visibleSongs" :active-key="player.current && player.current.filePath ? player.current.filePath : ''"
            :selected="library.batchMode ? library.selected : null" :batch-mode="library.batchMode"
            @play="onPlay" @queue="onQueue" @open="openInFolder" @delete="deleteSong" @select="toggleSelect"
          />
        </template>

        <LibraryGrid v-else :groups="groups" :kind="library.view" @open="onOpenGroup" />
      </div>

      <footer v-if="library.batchMode" class="batch">
        <label class="all"><input type="checkbox" :checked="selectedCount > 0 && selectedCount >= visibleSongs.length" @change="toggleSelectAll" /> {{ t('local.selectAll') }}</label>
        <span class="ly-num">{{ t('local.selected', { count: selectedCount }) }}</span>
        <button class="ly-btn ly-btn-primary" :disabled="!selectedCount" @click="addSelectedToQueue">{{ t('pl.row.enqueue') }}</button>
        <button class="ly-btn" :disabled="!selectedCount || library.lyricsBusy" @click="fetchSelectedLyrics">{{ t('local.fetchLyrics') }}</button>
        <button v-if="library.lyricsBusy" class="ly-btn ly-btn-danger" @click="cancelFetchLyrics">{{ t('local.lyricsCancel') }}</button>
        <span v-if="library.lyricsMsg" class="ly-num lyrics-msg">{{ library.lyricsMsg }}</span>
        <button class="ly-btn ly-btn-ghost" @click="exitBatch">{{ t('local.exitSelect') }}</button>
      </footer>
    </section>
  </div>
</template>

<style scoped>
.lv { flex: 1; min-height: 0; display: flex; flex-direction: column; gap: var(--gap-app); }
/* 卡片表面由模板上的 .ly-card 统一提供，此处只写布局 */
.head { flex-shrink: 0; padding: var(--sp-3) var(--sp-4); display: flex; flex-direction: column; gap: var(--sp-2); }
.line { display: flex; align-items: center; gap: var(--sp-2); flex-wrap: wrap; }
.dir { flex: 1; min-width: 240px; display: flex; align-items: center; gap: var(--sp-2); color: var(--ink-2); font-size: var(--fs-sm); }
.dico { color: var(--au-1-ink); display: inline-flex; }
.dpath { min-width: 0; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; font-family: var(--font-mono); font-size: var(--fs-xs); }
.kw { flex: 1; min-width: 240px; }
.fmt { width: auto; min-width: 78px; max-width: 140px; flex: 0 1 auto; height: 34px; }
.qual { width: auto; min-width: 100px; max-width: 180px; flex: 0 1 auto; height: 34px; }
.sort { width: auto; min-width: 100px; max-width: 180px; flex: 0 1 auto; height: 34px; }
.meta { display: flex; align-items: center; justify-content: space-between; gap: var(--sp-2); flex-wrap: wrap; }

.views { display: flex; flex-wrap: wrap; gap: 4px; padding: 4px; align-self: flex-start; border-radius: var(--r-full); background: var(--accent-soft); border: 1px solid var(--accent-line); }
.vtab {
  display: inline-flex; align-items: center; gap: 6px;
  padding: 5px 12px; border: 0; border-radius: var(--r-full);
  background: transparent; color: var(--ink-2); font-size: var(--fs-sm); font-weight: var(--fw-med); cursor: pointer;
  transition: background var(--dur-1) var(--ease), color var(--dur-1) var(--ease);
}
.vtab:hover { color: var(--ink); }
.vtab.on { background: var(--au-grad-btn); color: #fff; box-shadow: var(--glow-accent); }

.stats { display: flex; align-items: center; gap: var(--sp-1); flex-wrap: wrap; }
.st {
  display: inline-flex; align-items: baseline; gap: 4px;
  padding: 3px 8px; border-radius: var(--r-full);
  background: var(--accent-soft); border: 1px solid var(--accent-line);
}
.st b { font-size: var(--fs-xs); font-weight: var(--fw-bold); color: var(--au-1-ink); }
.st span { font-size: var(--fs-2xs); color: var(--ink-2); }

.body { flex: 1; min-height: 0; display: flex; flex-direction: column; padding: var(--sp-3) var(--sp-4); overflow: hidden; }
.bh { display: flex; align-items: flex-start; justify-content: space-between; gap: var(--sp-3); padding-bottom: var(--sp-3); }
.bh h2 { font-size: var(--fs-xl); font-weight: var(--fw-bold); }
.bh h2.detail-title { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.bh p { margin-top: 2px; font-size: var(--fs-xs); color: var(--ink-3); }
.content { flex: 1; min-height: 0; display: flex; flex-direction: column; padding-top: var(--sp-2); overflow: hidden; }

.group-head { flex-shrink: 0; display: flex; align-items: center; gap: var(--sp-3); padding-bottom: var(--sp-3); margin-bottom: var(--sp-2); border-bottom: 1px solid var(--hairline); }
.gcover { width: 44px; height: 44px; flex-shrink: 0; border-radius: var(--r-md); overflow: hidden; background: var(--glass-3); }
.gcover img { width: 100%; height: 100%; object-fit: cover; }
.gcover.nocover { display: flex; align-items: center; justify-content: center; color: var(--ink-3); background: linear-gradient(135deg, var(--glass-2), var(--accent-soft)); }
.gactions { margin-left: auto; display: flex; gap: var(--sp-2); }

.skels { display: flex; flex-direction: column; gap: var(--sp-2); }
.batch { flex-shrink: 0; display: flex; align-items: center; gap: var(--sp-3); padding-top: var(--sp-3); border-top: 1px solid var(--hairline); }
.batch .all { display: flex; align-items: center; gap: var(--sp-2); font-size: var(--fs-sm); color: var(--ink-2); }
.batch input { accent-color: var(--au-1-ink); }
.lyrics-msg { max-width: 260px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.scan-msg { margin: 0; font-size: var(--fs-xs); color: var(--ink-3); }
.spin { animation: spin 1s linear infinite; }
@keyframes spin { to { transform: rotate(360deg); } }

@media (max-width: 1100px) {
  .fmt, .qual, .sort { max-width: 128px; }
  .views { padding: 3px; }
  .vtab { padding: 4px 10px; }
}
@media (max-width: 920px) {
  .stats { width: 100%; }
}
</style>
