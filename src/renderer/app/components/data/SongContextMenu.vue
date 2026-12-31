<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import Icon from '../common/Icon.vue';
import { closeSongMenu, songMenu } from '../../core/songMenu';
import type { SongMenuExtra } from '../../core/songMenu';
import {
  playlists, isFavorite, toggleFavorite, addSongTo, addSongToNewPlaylist, loadPlaylists,
  moveSongsToPlaylist, moveSongsToNewPlaylist,
} from '../../stores/playlist';
import { playFromList, appendToQueue, playNext } from '../../stores/player';
import { downloadSongs } from '../../stores/search';
import { normalizeSong } from '../../core/song';
import { fmtDurationMs, fmtSize, qualityBadge, platformName } from '../../core/format';
import { infoDialog } from '../../core/dialog';
import type { DialogRow } from '../../core/dialog';
import { toast } from '../../core/toast';
import { t } from '../../core/i18n';

const view = ref<'main' | 'playlist' | 'move'>('main');
const pos = ref({ left: 0, top: 0 });
const menuEl = ref<HTMLElement | null>(null);

const fav = computed(() => (songMenu.song ? isFavorite(songMenu.song) : false));
const customLists = computed(() => playlists.lists.filter((p) => !p.system));
/** 移动目标：除源歌单以外的全部歌单（含收藏） */
const moveTargets = computed(() => {
  const src = songMenu.moveFrom?.sourceId;
  return playlists.lists.filter((p) => p.id !== src);
});

async function place(): Promise<void> {
  await nextTick();
  const el = menuEl.value;
  const w = el?.offsetWidth || 220;
  const h = el?.offsetHeight || 280;
  const maxX = Math.max(8, window.innerWidth - w - 8);
  const maxY = Math.max(8, window.innerHeight - h - 8);
  pos.value = {
    left: Math.max(8, Math.min(songMenu.x, maxX)),
    top: Math.max(8, Math.min(songMenu.y, maxY)),
  };
  el?.focus();
}

watch([() => songMenu.seq, () => songMenu.open], ([, open]) => {
  if (!open) return;
  view.value = 'main';
  void place();
  if (!playlists.lists.length) void loadPlaylists();
});

watch(view, () => { void place(); });

function onDocPointer(e: PointerEvent): void {
  if (!songMenu.open) return;
  if (menuEl.value && e.target instanceof Node && menuEl.value.contains(e.target)) return;
  closeSongMenu();
}

function onDocKey(e: KeyboardEvent): void {
  if (songMenu.open && e.key === 'Escape') closeSongMenu();
}

onMounted(() => {
  document.addEventListener('pointerdown', onDocPointer, true);
  window.addEventListener('keydown', onDocKey);
});
onBeforeUnmount(() => {
  document.removeEventListener('pointerdown', onDocPointer, true);
  window.removeEventListener('keydown', onDocKey);
});

function onMenuKeydown(e: KeyboardEvent): void {
  if (e.key === 'Escape') {
    e.preventDefault();
    e.stopPropagation();
    closeSongMenu();
    return;
  }
  if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
  e.preventDefault();
  const items = Array.from(menuEl.value?.querySelectorAll<HTMLElement>('button.menu-item') || []);
  if (!items.length) return;
  const idx = items.indexOf(document.activeElement as HTMLElement);
  const step = e.key === 'ArrowDown' ? 1 : -1;
  const nextIdx = idx < 0 ? (step > 0 ? 0 : items.length - 1) : (idx + step + items.length) % items.length;
  items[nextIdx].focus();
}

function doPlay(): void {
  const s = songMenu.song;
  if (!s) { closeSongMenu(); return; }
  const run = songMenu.onPlay;
  closeSongMenu();
  if (run) run();
  else void playFromList([s], 0);
}

function doPlayNext(): void {
  const s = songMenu.song;
  if (!s) return;
  const res = playNext(s);
  closeSongMenu();
  if (!res) return;
  toast.success(t('menu.playNextDone'), 3200, {
    label: t('menu.undo'),
    run: () => { if (res.undo()) toast.info(t('menu.undoDone')); },
  });
}

function doQueue(): void {
  const s = songMenu.song;
  if (!s) return;
  const n = appendToQueue([s]);
  closeSongMenu();
  if (n) toast.success(t('menu.queued'));
}

function doFavorite(): void {
  const s = songMenu.song;
  closeSongMenu();
  if (s) void toggleFavorite(s);
}

function doDownload(): void {
  const s = songMenu.song;
  closeSongMenu();
  if (s) void downloadSongs([s]);
}

function openPlaylistView(): void {
  view.value = 'playlist';
}

function doAdd(playlistId: string): void {
  const s = songMenu.song;
  closeSongMenu();
  if (s) void addSongTo(playlistId, s);
}

function doNewPlaylist(): void {
  const s = songMenu.song;
  closeSongMenu();
  if (s) void addSongToNewPlaylist(s);
}

function openMoveView(): void {
  view.value = 'move';
}

function doMove(targetId: string): void {
  const ctx = songMenu.moveFrom;
  closeSongMenu();
  if (ctx) void moveSongsToPlaylist(ctx.sourceId, targetId, ctx.songs);
}

function doNewMove(): void {
  const ctx = songMenu.moveFrom;
  closeSongMenu();
  if (ctx) void moveSongsToNewPlaylist(ctx.sourceId, ctx.songs);
}

function runExtra(extra: SongMenuExtra): void {
  closeSongMenu();
  extra.run();
}

function doInfo(): void {
  const raw = songMenu.song;
  const local = songMenu.local;
  closeSongMenu();
  if (!raw) return;
  const s = normalizeSong(raw);
  if (!s) return;
  const rows: DialogRow[] = [
    { label: t('menu.fieldTitle'), value: s.title },
    { label: t('menu.fieldArtist'), value: s.artist || t('common.unknownArtist') },
  ];
  if (s.album) rows.push({ label: t('menu.fieldAlbum'), value: s.album });
  if (!local) {
    rows.push({ label: t('menu.fieldSource'), value: platformName(s.source) });
    const q = qualityBadge(s);
    if (q) rows.push({ label: t('menu.fieldQuality'), value: q });
  }
  if (s.duration) rows.push({ label: t('menu.fieldDuration'), value: fmtDurationMs(s.duration) });
  const extra = raw as Record<string, unknown>;
  const ext = String(extra.ext || '').replace('.', '').toUpperCase();
  if (local && ext) rows.push({ label: t('menu.fieldFormat'), value: ext });
  if (local && Number(extra.bitrate)) {
    rows.push({ label: t('menu.fieldBitrate'), value: `${Math.round(Number(extra.bitrate) / 1000)} kbps` });
  }
  if (local && Number(extra.fileSize)) {
    rows.push({ label: t('menu.fieldSize'), value: fmtSize(Number(extra.fileSize)) });
  }
  if (s.filePath) rows.push({ label: t('menu.fieldPath'), value: s.filePath });
  void infoDialog({ title: t('menu.infoTitle'), rows });
}
</script>

<template>
  <Teleport to="body">
    <Transition name="ctx">
      <div
        v-if="songMenu.open && songMenu.song"
        ref="menuEl"
        class="ctx-menu ly-card"
        role="menu"
        :aria-label="t('menu.label')"
        tabindex="-1"
        :style="{ left: pos.left + 'px', top: pos.top + 'px' }"
        @keydown="onMenuKeydown"
        @contextmenu.prevent
      >
        <template v-if="view === 'main'">
          <button type="button" class="menu-item" role="menuitem" @click="doPlay">
            <Icon name="play" :size="15" /><span>{{ t('menu.play') }}</span>
          </button>
          <button type="button" class="menu-item" role="menuitem" @click="doPlayNext">
            <Icon name="next" :size="15" /><span>{{ t('menu.playNext') }}</span>
          </button>
          <button type="button" class="menu-item" role="menuitem" @click="doQueue">
            <Icon name="queue" :size="15" /><span>{{ t('menu.enqueue') }}</span>
          </button>

          <template v-if="!songMenu.local">
            <div class="sep"></div>
            <button type="button" class="menu-item" role="menuitem" @click="openPlaylistView">
              <Icon name="playlist" :size="15" /><span>{{ t('menu.addToPlaylist') }}</span>
              <Icon name="chevron-right" :size="13" class="arrow" />
            </button>
            <button
              v-if="songMenu.moveFrom" type="button" class="menu-item" role="menuitem" @click="openMoveView"
            >
              <Icon name="playlist" :size="15" /><span>{{
                songMenu.moveFrom.songs.length > 1
                  ? t('menu.moveToPlaylistN', { n: songMenu.moveFrom.songs.length })
                  : t('menu.moveToPlaylist')
              }}</span>
              <Icon name="chevron-right" :size="13" class="arrow" />
            </button>
            <button type="button" class="menu-item" role="menuitem" :class="{ fav }" @click="doFavorite">
              <Icon name="heart" :size="15" /><span>{{ fav ? t('menu.unfavorite') : t('menu.favorite') }}</span>
            </button>
            <button type="button" class="menu-item" role="menuitem" @click="doDownload">
              <Icon name="download" :size="15" /><span>{{ t('menu.download') }}</span>
            </button>
          </template>

          <template v-if="songMenu.extra.length">
            <div class="sep"></div>
            <button
              v-for="ex in songMenu.extra" :key="ex.id"
              type="button" class="menu-item" role="menuitem"
              :class="{ danger: ex.danger }"
              @click="runExtra(ex)"
            >
              <Icon :name="ex.icon || 'info'" :size="15" /><span>{{ ex.label }}</span>
            </button>
          </template>

          <div class="sep"></div>
          <button type="button" class="menu-item" role="menuitem" @click="doInfo">
            <Icon name="info" :size="15" /><span>{{ t('menu.info') }}</span>
          </button>
        </template>

        <template v-else-if="view === 'playlist'">
          <button type="button" class="menu-item back" role="menuitem" @click="view = 'main'">
            <Icon name="chevron-left" :size="15" /><span>{{ t('menu.back') }}</span>
          </button>
          <div class="sep"></div>
          <button
            v-for="pl in customLists" :key="pl.id"
            type="button" class="menu-item" role="menuitem"
            @click="doAdd(pl.id)"
          >
            <Icon name="playlist" :size="15" /><span>{{ pl.name }}</span>
          </button>
          <button type="button" class="menu-item" role="menuitem" @click="doNewPlaylist">
            <Icon name="plus" :size="15" /><span>{{ t('menu.newPlaylist') }}</span>
          </button>
        </template>

        <template v-else>
          <button type="button" class="menu-item back" role="menuitem" @click="view = 'main'">
            <Icon name="chevron-left" :size="15" /><span>{{ t('menu.back') }}</span>
          </button>
          <div class="sep"></div>
          <button
            v-for="pl in moveTargets" :key="pl.id"
            type="button" class="menu-item" role="menuitem"
            @click="doMove(pl.id)"
          >
            <Icon :name="pl.id === 'favorites' ? 'heart' : 'playlist'" :size="15" /><span>{{ pl.name }}</span>
          </button>
          <button type="button" class="menu-item" role="menuitem" @click="doNewMove">
            <Icon name="plus" :size="15" /><span>{{ t('menu.newPlaylist') }}</span>
          </button>
        </template>
      </div>
    </Transition>
  </Teleport>
</template>

<style scoped>
.ctx-menu {
  position: fixed; z-index: calc(var(--z-modal) + 10);
  min-width: 196px; max-width: 264px; padding: var(--sp-1);
  max-height: calc(100vh - 16px); overflow-y: auto;
  border-radius: var(--r-md); box-shadow: var(--shadow-pop);
  background: var(--surface-popover);
  backdrop-filter: blur(28px) saturate(140%);
  -webkit-backdrop-filter: blur(28px) saturate(140%);
  display: flex; flex-direction: column; gap: 2px;
}
.ctx-menu:focus { outline: none; }
.menu-item {
  display: flex; align-items: center; gap: var(--sp-2);
  height: 34px; padding: 0 var(--sp-3); border: 0; border-radius: var(--r-sm);
  background: transparent; color: var(--ink-2); font-size: var(--fs-sm);
  text-align: left; cursor: pointer; white-space: nowrap;
}
.menu-item span { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; }
.menu-item:hover, .menu-item:focus-visible { background: var(--glass-3); color: var(--ink); outline: none; }
.menu-item.fav { color: var(--au-1-ink); }
.menu-item.fav :deep(svg) { fill: currentColor; }
.menu-item.danger { color: var(--danger-ink); }
.menu-item.danger:hover, .menu-item.danger:focus-visible { background: rgba(229, 72, 77, .1); }
.menu-item .arrow { margin-left: auto; opacity: .6; }
.sep { height: 1px; margin: 3px var(--sp-2); background: var(--hairline); }

.ctx-enter-active, .ctx-leave-active { transition: opacity var(--dur-1) var(--ease), transform var(--dur-1) var(--ease-emph); }
.ctx-enter-from, .ctx-leave-to { opacity: 0; transform: scale(.96); }
</style>
