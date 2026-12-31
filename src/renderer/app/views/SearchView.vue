<script setup lang="ts">
import { ref, computed, onMounted, onBeforeUnmount, watch, nextTick } from 'vue';
import {
  search, initSearch, doSearch, setType, setSource, cycleSort,
  toggleSelect, toggleSelectAll, selectedCount, visibleSongs, detailSongs,
  platformsWithAll,
  openAlbum, openSinger, switchSingerTab, backToResults, goPage,
  downloadSelected, addSelectedToQueue, clearHistory, removeHistoryItem,
  downloadSongs, searchResultSlot,
} from '../stores/search';
import type { SearchAlbum, SearchSinger } from '../stores/types';
import type { SongLike } from '../core/song';
import { player, currentKey, setQuality, playFromList, appendToQueue } from '../stores/player';
import { ui, setView } from '../stores/ui';
import { GENRE_PRESETS, SCENE_PRESETS, presetQuery } from '../core/radioPresets';
import type { RadioPreset } from '../core/radioPresets';
import { fmtDuration, platformName } from '../core/format';
import { t } from '../core/i18n';
import { toast } from '../core/toast';
import SongTable from '../components/data/SongTable.vue';
import Icon from '../components/common/Icon.vue';

const kwInput = ref(search.keyword || '');
const showHistory = ref(false);
const inputEl = ref<HTMLInputElement | null>(null);
let blurTimer: ReturnType<typeof setTimeout> | undefined;
// 切路由后失焦定时器仍可能挂起，向已卸载组件的 ref 赋值（m-23）。
onBeforeUnmount(() => clearTimeout(blurTimer));

/** 搜索类型：标签走语言包，整表随语言切换重算 */
const TYPES = computed(() => [
  { id: 'song', label: t('search.single'), icon: 'music' },
  { id: 'album', label: t('search.album'), icon: 'disc' },
  { id: 'singer', label: t('search.singer'), icon: 'mic' },
]);

/** 排序档位 → 词条键；模块级只留键名，文字随语言切换重算 */
const SORT_KEYS: Record<string, string> = {
  default: 'search.sort.default',
  duration: 'search.sort.duration',
  source: 'search.sort.source',
};

const sortLabel = computed(() => t(SORT_KEYS[search.sort] || SORT_KEYS.default));

const listForPlay = computed(() => (search.detail ? detailSongs.value : visibleSongs.value));
const resultSlot = computed(() => searchResultSlot({ keyword: search.keyword, type: search.type }));

const resultTitle = computed(() => {
  const d = search.detail;
  if (d) {
    if (d.name) return d.name;
    return d.kind === 'album' ? t('search.album') : t('search.singer');
  }
  return search.keyword ? t('search.resultTitle', { kw: search.keyword }) : t('nav.search');
});

/** 快捷搜索词：文字走语言包，语言切换后跟着变 */
const QUICK_KEYWORDS = computed(() => [
  t('search.quick.jayChou'),
  t('search.quick.taylorSwift'),
  t('search.quick.lightMusic'),
  t('search.quick.lofi'),
]);

onMounted(async () => {
  await initSearch();
  consumePending();
});

watch(() => ui.pendingSearch, consumePending);

function consumePending() {
  const seed = String(ui.pendingSearch || '').trim();
  if (!seed) return;
  ui.pendingSearch = '';
  kwInput.value = seed;
  search.keyword = seed;
  search.detail = null;
  doSearch(1);
}

function submit() {
  const kw = kwInput.value.trim();
  if (!kw) return;
  search.keyword = kw;
  showHistory.value = false;
  doSearch(1);
}

/** 搜索预设：点一下曲风/场景词条，立刻用它的检索词搜一轮 */
function applyPreset(preset: RadioPreset) {
  const kw = presetQuery(preset);
  if (!kw) return;
  kwInput.value = kw;
  showHistory.value = false;
  search.keyword = kw;
  doSearch(1);
}

function openRadio() {
  setView('radio');
}

function switchType(t: string) {
  setType(t);
  if (search.keyword) doSearch(1);
}

function changeSource(e: Event) {
  if (!(e.target instanceof HTMLSelectElement)) return;
  setSource(e.target.value);
  if (search.keyword) doSearch(1);
}

function changeQuality(e: Event) {
  if (e.target instanceof HTMLSelectElement) setQuality(e.target.value);
}

function pickHistory(h: string) {
  inputEl.value?.focus();
  kwInput.value = h;
  submit();
}

function clearSearchHistory() {
  clearHistory();
  inputEl.value?.focus();
}

function removeSearchHistoryItem(h: string) {
  removeHistoryItem(h);
  inputEl.value?.focus();
}

function hideHistorySoon(e: FocusEvent) {
  const form = inputEl.value?.form;
  if (e.relatedTarget instanceof Node && form?.contains(e.relatedTarget)) return;
  clearTimeout(blurTimer);
  blurTimer = setTimeout(() => { showHistory.value = false; }, 160);
}

function keepHistory() {
  clearTimeout(blurTimer);
  showHistory.value = true;
}

function playAt(i: number) {
  const list = listForPlay.value;
  if (list[i]) playFromList(list, i);
}

function onQueue(song: SongLike) {
  const n = appendToQueue([song]);
  toast.success(t('search.queued', { n }));
}

async function onDownload(song: SongLike) {
  await downloadSongs([song]);
}

function playAllDetail() {
  if (!detailSongs.value.length) return;
  playFromList(detailSongs.value, 0);
}

async function downloadAllDetail() {
  if (!detailSongs.value.length) return;
  await downloadSongs(detailSongs.value);
}

function onAlbumRow(a: SearchAlbum) {
  openAlbum(a.mid, a.source || search.source || 'qq', String(a.title || ''));
}

function onSingerRow(s: SearchSinger) {
  openSinger(s.mid, s.name, s.source || search.source || 'qq');
}

function exitBatch() {
  search.batchMode = false;
  search.selected.clear();
}

/** 封面加载失败时移除自身（与原内联 handler 等价，额外容忍 target 为空） */
function dropBrokenImg(e: Event): void {
  if (e.target instanceof HTMLElement) e.target.remove();
}
</script>

<template>
  <div class="sv">
    <!-- 搜索工具条 -->
    <section class="bar ly-card">
      <div class="row">
        <div class="types ly-seg" role="tablist" :aria-label="t('search.typeLabel')">
          <button
            v-for="tp in TYPES" :key="tp.id"
            :class="{ on: search.type === tp.id }" role="tab"
            :aria-selected="search.type === tp.id"
            @click="switchType(tp.id)"
          >
            {{ tp.label }}
          </button>
        </div>

        <form class="ly-search input-wrap" role="search" @submit.prevent="submit" @focusout="hideHistorySoon">
          <Icon name="search" :size="16" />
          <input
            ref="inputEl"
            v-model="kwInput"
            :placeholder="t('search.placeholderFull')"
            :aria-label="t('search.keywordLabel')"
            @focus="keepHistory"
            @keydown.enter.prevent="submit"
          />
          <button class="ly-btn ly-btn-sm ly-btn-primary" type="submit">{{ t('nav.search') }}</button>

          <Transition name="ly-pop">
            <div v-if="showHistory && search.history.length && !kwInput.trim()" class="history" @mousedown.prevent>
              <header>
                <span>{{ t('search.historyTitle') }}</span>
                <button class="ly-btn ly-btn-sm ly-btn-ghost" type="button" @click="clearSearchHistory">{{ t('home.clear') }}</button>
              </header>
              <div class="hlist">
                <div v-for="h in search.history" :key="h" class="hitem">
                  <button class="hbtn" type="button" @click="pickHistory(h)">
                    <Icon name="clock" :size="13" /> {{ h }}
                  </button>
                  <button class="hdel" type="button" :aria-label="t('search.removeHistory')" @click="removeSearchHistoryItem(h)">
                    <Icon name="x" :size="11" />
                  </button>
                </div>
              </div>
            </div>
          </Transition>
        </form>

        <select class="ly-input src" :value="search.source" :aria-label="t('search.sourceLabel')" @change="changeSource">
          <option v-for="p in platformsWithAll" :key="p.id" :value="p.id">{{ p.name }}</option>
        </select>

        <select class="ly-input q" :value="player.quality" :aria-label="t('search.qualityLabel')" @change="changeQuality">
          <option value="standard">{{ t('search.quality.standard') }}</option>
          <option value="hq">{{ t('search.quality.hq') }}</option>
          <option value="lossless">{{ t('search.quality.lossless') }}</option>
        </select>

        <button class="ly-btn" :title="t('search.sortTitle', { v: sortLabel })" @click="cycleSort">
          <Icon name="sort" :size="14" /> {{ sortLabel }}
        </button>

        <!-- R-08：全源搜索合并同曲展示（只留代表条目；徽标见 SongTable） -->
        <button
          v-if="search.source === 'all' && search.type === 'song' && !search.detail"
          class="ly-btn" :class="{ 'ly-btn-primary': search.mergedOnly }"
          :aria-pressed="search.mergedOnly" :title="t('aggregate.mergedOnlyHint')"
          @click="search.mergedOnly = !search.mergedOnly"
        >
          <Icon name="layers" :size="14" /> {{ t('aggregate.mergedOnly') }}
        </button>

        <button
          class="ly-btn" :class="{ 'ly-btn-primary': search.batchMode }"
          :aria-pressed="search.batchMode"
          :disabled="search.type !== 'song' || !!search.detail"
          @click="search.batchMode = !search.batchMode; search.selected.clear()"
        >
          <Icon name="check" :size="14" /> {{ t('download.select') }}
        </button>
      </div>
    </section>

    <!-- 结果区 -->
    <section class="res ly-card">
      <header class="res-head">
        <div class="rh-tx">
          <button v-if="search.detail" class="ly-btn ly-btn-sm" @click="backToResults">
            <Icon name="chevron-left" :size="13" /> {{ t('search.back') }}
          </button>
          <div>
            <h2>{{ resultTitle }}</h2>
            <p v-if="search.detail">
              {{ search.detail.kind === 'album' ? t('search.album') : t('search.singer') }} ·
              {{ platformName(search.detail.source) }}
            </p>
            <p v-else-if="search.keyword && search.loading">{{ t('search.searching') }}</p>
            <p v-else-if="search.keyword">{{ t('search.resultCount', { n: search.total, type: search.type === 'song' ? t('search.single') : search.type === 'album' ? t('search.album') : t('search.singer') }) }}</p>
            <p v-else>{{ t('search.emptyHint') }}</p>
          </div>
        </div>

        <div v-if="search.detail" class="rh-acts">
          <button class="ly-btn ly-btn-primary" :disabled="!detailSongs.length" @click="playAllDetail">
            <Icon name="play" :size="12" /> {{ t('search.playAll') }}
          </button>
          <button class="ly-btn" :disabled="!detailSongs.length" @click="downloadAllDetail">
            <Icon name="download" :size="14" /> {{ t('search.downloadAll') }}
          </button>
          <button
            v-if="search.detail.kind === 'singer'"
            class="ly-btn" @click="appendToQueue(detailSongs); toast.success(t('toast.addedToPlayQueue'))"
          >
            <Icon name="plus" :size="14" /> {{ t('search.enqueue') }}
          </button>
        </div>
      </header>

      <!-- 详情：歌手页签 -->
      <div v-if="search.detail && search.detail.kind === 'singer'" class="detail-tabs">
        <button
          class="ly-btn ly-btn-sm" :class="{ 'ly-btn-primary': search.singerTab === 'songs' }"
          @click="switchSingerTab('songs')"
        >{{ t('search.singerSongs') }}</button>
        <button
          class="ly-btn ly-btn-sm" :class="{ 'ly-btn-primary': search.singerTab === 'albums' }"
          @click="switchSingerTab('albums')"
        >{{ t('search.singerAlbums') }}</button>
      </div>

      <div class="res-body">
        <!-- 加载 -->
        <div v-if="search.loading || (search.detail && search.detail.loading)" class="skels">
          <div v-for="n in 8" :key="n" class="ly-skeleton" style="height: 52px"></div>
        </div>

        <!-- 错误 / 空 -->
        <div v-else-if="search.detail && search.detail.error" class="ly-empty">
          <Icon name="warning" />
          <b>{{ search.detail.error }}</b>
          <button class="ly-btn ly-btn-sm" @click="backToResults">{{ t('search.backToResults') }}</button>
        </div>
        <div v-else-if="!search.detail && search.error" class="ly-empty">
          <Icon name="search" />
          <b>{{ search.error }}</b>
          <p>{{ t('search.errorHint') }}</p>
        </div>

        <!-- 专辑详情 -->
        <SongTable
          v-else-if="search.detail && search.detail.kind === 'album'"
          :songs="detailSongs" :active-key="currentKey"
          :selected="search.batchMode ? search.selected : null" :batch-mode="search.batchMode"
          @play="playAt" @queue="onQueue" @download="onDownload" @select="toggleSelect"
        />

        <!-- 歌手详情 -->
        <template v-else-if="search.detail && search.detail.kind === 'singer'">
          <SongTable
            v-if="search.singerTab === 'songs'"
            :songs="detailSongs" :active-key="currentKey" :empty-text="t('search.emptySongs')"
            @play="playAt" @queue="onQueue" @download="onDownload"
          />
          <div v-else class="album-grid">
            <button v-for="a in search.detail.albums" :key="a.mid + a.source" class="acard" @click="onAlbumRow(a)">
              <div class="acov" :class="{ ph: !a.cover }">
                <img v-if="a.cover" :src="a.cover" alt="" loading="lazy" @error="dropBrokenImg" />
                <Icon v-else name="disc" :size="22" />
              </div>
              <div class="at">{{ a.title }}</div>
              <div class="am">{{ a.artist }}<template v-if="a.publishTime"> · {{ a.publishTime }}</template></div>
            </button>
            <div v-if="!search.detail.albums?.length" class="ly-empty"><Icon name="disc" /><b>{{ t('search.emptyAlbums') }}</b></div>
          </div>
        </template>

        <!-- 搜索结果：没关键词只欢迎；三类列表按类型分开，单曲空结果不再掉进歌手列表 -->
        <template v-else>
          <div v-if="resultSlot === 'welcome'" class="ly-empty welcome">
            <Icon name="music" />
            <b>{{ t('search.welcome.text') }}</b>
            <p>{{ t('search.welcome.hint') }}</p>
            <div class="quick">
              <button v-for="w in QUICK_KEYWORDS" :key="w" class="ly-btn ly-btn-sm" @click="kwInput = w; submit()">{{ w }}</button>
            </div>
            <div class="presets">
              <div class="pg">
                <span class="pg-label">{{ t('search.preset.genre') }}</span>
                <div class="pchips">
                  <button
                    v-for="p in GENRE_PRESETS" :key="p.id" type="button"
                    class="pchip" @click="applyPreset(p)"
                  >
                    <Icon :name="p.icon" :size="13" /> {{ t(p.labelKey) }}
                  </button>
                </div>
              </div>
              <div class="pg">
                <span class="pg-label">{{ t('search.preset.scene') }}</span>
                <div class="pchips">
                  <button
                    v-for="p in SCENE_PRESETS" :key="p.id" type="button"
                    class="pchip" @click="applyPreset(p)"
                  >
                    <Icon :name="p.icon" :size="13" /> {{ t(p.labelKey) }}
                  </button>
                </div>
              </div>
              <button class="ly-btn ly-btn-sm preset-radio" type="button" @click="openRadio">
                <Icon name="rss" :size="13" /> {{ t('search.preset.openRadio') }}
              </button>
            </div>
          </div>

          <SongTable
            v-else-if="resultSlot === 'songs' && search.songs.length"
            :songs="visibleSongs" :active-key="currentKey"
            :selected="search.batchMode ? search.selected : null" :batch-mode="search.batchMode"
            @play="playAt" @queue="onQueue" @download="onDownload" @select="toggleSelect"
          />
          <div v-else-if="resultSlot === 'songs'" class="ly-empty">
            <Icon name="search" />
            <b>{{ t('search.noResult') }}</b>
          </div>

          <div v-else-if="resultSlot === 'albums'" class="album-list">
            <button v-for="a in search.albums" :key="a.mid + a.source" class="arow" @click="onAlbumRow(a)">
              <div class="acov sm" :class="{ ph: !a.cover }">
                <img v-if="a.cover" :src="a.cover" alt="" loading="lazy" @error="dropBrokenImg" />
                <Icon v-else name="disc" :size="18" />
              </div>
              <div class="atx">
                <div class="at">{{ a.title }}</div>
                <div class="am">{{ a.artist }}<template v-if="a.songCount"> · {{ t('home.trackCount', { n: a.songCount }) }}</template><template v-if="a.publishTime"> · {{ a.publishTime }}</template></div>
              </div>
              <span class="ly-tag">{{ platformName(a.source) }}</span>
              <Icon name="chevron-right" :size="14" class="arrow" />
            </button>
            <div v-if="!search.albums.length" class="ly-empty"><Icon name="disc" /><b>{{ t('search.noAlbumMatch') }}</b></div>
          </div>

          <div v-else-if="resultSlot === 'singers'" class="singer-list">
            <button v-for="s in search.singers" :key="s.mid + s.source" class="srow" @click="onSingerRow(s)">
              <div class="avatar" :class="{ ph: !s.avatar }">
                <img v-if="s.avatar" :src="s.avatar" alt="" loading="lazy" @error="dropBrokenImg" />
                <Icon v-else name="mic" :size="18" />
              </div>
              <div class="atx">
                <div class="at">{{ s.name }}</div>
                <div class="am">{{ t('search.singerStats', { songs: s.songCount || 0, albums: s.albumCount || 0, mv: s.mvCount || 0 }) }}</div>
              </div>
              <span class="ly-tag">{{ platformName(s.source) }}</span>
              <Icon name="chevron-right" :size="14" class="arrow" />
            </button>
            <div v-if="!search.singers.length" class="ly-empty"><Icon name="mic" /><b>{{ t('search.noSingerMatch') }}</b></div>
          </div>
        </template>

        <p v-if="search.failedSources.length && (search.songs.length || search.albums.length)" class="partial" role="status">
          {{ t('search.partialFailed', { names: search.failedSources.map(platformName).join(t('common.listSep')) }) }}
        </p>
      </div>

      <!-- 分页 -->
      <footer v-if="!search.detail && search.keyword && !search.loading && !search.error" class="pager">
        <button class="ly-btn ly-btn-sm" :disabled="search.page <= 1" @click="goPage(-1)">{{ t('history.prevPage') }}</button>
        <span class="ly-num">{{ t('search.pageNum', { n: search.page }) }}</span>
        <button class="ly-btn ly-btn-sm" :disabled="!search.hasNext" @click="goPage(1)">{{ t('history.nextPage') }}</button>
      </footer>

      <!-- 批量工具栏 -->
      <footer v-if="search.batchMode && !search.detail" class="batch">
        <label class="all"><input type="checkbox" :checked="selectedCount > 0 && selectedCount >= visibleSongs.length" @change="toggleSelectAll" /> {{ t('search.selectAll') }}</label>
        <span class="ly-num">{{ t('search.selected', { count: selectedCount }) }}</span>
        <button class="ly-btn ly-btn-primary" :disabled="!selectedCount" @click="downloadSelected">{{ t('search.batchDownload') }}</button>
        <button class="ly-btn" :disabled="!selectedCount" @click="addSelectedToQueue">{{ t('pl.row.enqueue') }}</button>
        <button class="ly-btn ly-btn-ghost" @click="exitBatch">{{ t('search.exitSelect') }}</button>
      </footer>
    </section>
  </div>
</template>

<style scoped>
.sv { flex: 1; min-height: 0; display: flex; flex-direction: column; gap: var(--gap-app); }
.bar { flex-shrink: 0; padding: var(--sp-2) var(--sp-3); }
.row { display: flex; align-items: center; gap: var(--sp-2); flex-wrap: wrap; }
.types button { display: inline-flex; align-items: center; gap: 4px; }
.input-wrap { flex: 1; min-width: 260px; }
.history {
  position: absolute; left: 0; right: 0; top: calc(100% + 6px);
  z-index: var(--z-popover);
  padding: var(--sp-3);
  border-radius: var(--r-md);
  background: var(--surface-popover); backdrop-filter: blur(28px) saturate(140%);
  -webkit-backdrop-filter: blur(28px) saturate(140%);
  border: 1px solid var(--stroke); box-shadow: var(--shadow-pop);
}
.input-wrap { position: relative; }
.history header { display: flex; align-items: center; justify-content: space-between; padding-bottom: var(--sp-2); font-size: var(--fs-xs); color: var(--ink-3); }
.hlist { display: flex; flex-direction: column; gap: 1px; max-height: 240px; overflow-y: auto; }
.hitem { display: flex; align-items: center; }
.hbtn {
  flex: 1; min-width: 0; display: flex; align-items: center; gap: var(--sp-2);
  padding: 7px var(--sp-2); border: 0; border-radius: var(--r-sm);
  background: transparent; color: var(--ink-2); text-align: left;
  font-size: var(--fs-sm); cursor: pointer;
  white-space: nowrap; overflow: hidden; text-overflow: ellipsis;
}
.hbtn:hover { background: var(--glass-2); color: var(--ink); }
.hdel { width: 24px; height: 24px; border: 0; border-radius: var(--r-xs); background: transparent; color: var(--ink-3); cursor: pointer; display: inline-flex; align-items: center; justify-content: center; }
.hdel:hover { color: var(--danger-ink); background: rgba(229, 72, 77, .1); }
.src { width: auto; min-width: 92px; max-width: 168px; flex: 0 1 auto; height: 34px; }
.q { width: auto; min-width: 92px; max-width: 160px; flex: 0 1 auto; height: 34px; }

.res { flex: 1; min-height: 0; display: flex; flex-direction: column; padding: var(--sp-3) var(--sp-4); overflow: hidden; }
.res-head { display: flex; align-items: center; justify-content: space-between; gap: var(--sp-4); padding-bottom: var(--sp-2); }
.rh-tx { display: flex; align-items: center; gap: var(--sp-3); min-width: 0; }
.rh-tx h2 { font-size: var(--fs-lg); font-weight: var(--fw-bold); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; line-height: 1.25; }
.rh-tx p { margin-top: 2px; font-size: var(--fs-xs); color: var(--ink-3); }
.rh-acts { display: flex; gap: var(--sp-2); flex-shrink: 0; }
.detail-tabs { display: flex; gap: var(--sp-2); padding-bottom: var(--sp-3); border-bottom: 1px solid var(--hairline); }
.res-body { flex: 1; min-height: 0; display: flex; flex-direction: column; padding-top: var(--sp-2); overflow-y: auto; }
.partial {
  margin: var(--sp-2) var(--sp-3) 0;
  color: var(--ink-3);
  font-size: var(--fs-xs);
}
.skels { display: flex; flex-direction: column; gap: var(--sp-2); }

.album-list, .singer-list { display: flex; flex-direction: column; gap: 2px; }
.arow, .srow {
  display: flex; align-items: center; gap: var(--sp-3);
  padding: 8px var(--sp-3); border: 0; border-radius: var(--r-md);
  background: transparent; text-align: left; cursor: pointer; color: inherit;
  transition: background var(--dur-1);
}
.arow:hover, .srow:hover { background: var(--glass-3); }
.acov {
  width: 48px; height: 48px; flex-shrink: 0; border-radius: 10px; overflow: hidden;
  background: linear-gradient(135deg, var(--glass-2), var(--accent-soft)); display: flex; align-items: center; justify-content: center; color: var(--ink-3);
}
.acov.sm { width: 44px; height: 44px; }
.acov img { width: 100%; height: 100%; object-fit: cover; }
.acov.ph, .avatar.ph { background: linear-gradient(135deg, var(--glass-2), var(--accent-soft)); }
.atx { flex: 1; min-width: 0; }
.at { font-size: var(--fs-sm); font-weight: var(--fw-med); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.am { margin-top: 2px; font-size: var(--fs-xs); color: var(--ink-3); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.arrow { color: var(--ink-3); flex-shrink: 0; }

.avatar { width: 48px; height: 48px; flex-shrink: 0; border-radius: 50%; overflow: hidden; background: linear-gradient(135deg, var(--glass-2), var(--accent-soft)); display: flex; align-items: center; justify-content: center; color: var(--ink-3); }
.avatar img { width: 100%; height: 100%; object-fit: cover; }

.album-grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(140px, 1fr)); gap: var(--sp-4); overflow-y: auto; }
.acard { display: flex; flex-direction: column; gap: var(--sp-2); border: 0; background: transparent; text-align: left; cursor: pointer; min-width: 0; color: inherit; }
.acard .acov { width: 100%; aspect-ratio: 1 / 1; height: auto; border-radius: var(--r-md); }
.acard:hover .acov { box-shadow: var(--shadow-pop); }

.welcome { margin: auto; }
.quick { display: flex; gap: var(--sp-2); margin-top: var(--sp-2); }
.presets { margin-top: var(--sp-4); display: flex; flex-direction: column; gap: var(--sp-3); width: min(680px, 100%); }
.pg { display: flex; flex-direction: column; gap: var(--sp-2); }
.pg-label { font-size: var(--fs-xs); color: var(--ink-3); letter-spacing: .04em; }
.pchips { display: flex; flex-wrap: wrap; gap: var(--sp-2); justify-content: center; }
.pchip {
  display: inline-flex; align-items: center; gap: 5px;
  padding: 6px 12px; border-radius: var(--r-full);
  border: 1px solid var(--stroke); background: var(--glass-2);
  color: var(--ink-2); font-size: var(--fs-sm); cursor: pointer;
  transition: color var(--dur-1) var(--ease), background var(--dur-1) var(--ease), border-color var(--dur-1) var(--ease);
}
.pchip:hover { color: var(--ink); border-color: var(--accent-line); background: var(--accent-soft); }
.preset-radio { align-self: center; margin-top: var(--sp-1); }

.pager { flex-shrink: 0; display: flex; align-items: center; justify-content: center; gap: var(--sp-4); padding-top: var(--sp-2); border-top: 1px solid var(--hairline); font-size: var(--fs-sm); color: var(--ink-2); }
.batch {
  flex-shrink: 0; display: flex; align-items: center; gap: var(--sp-3);
  padding-top: var(--sp-3); border-top: 1px solid var(--hairline);
}
.batch .all { display: flex; align-items: center; gap: var(--sp-2); font-size: var(--fs-sm); color: var(--ink-2); }
.batch input { accent-color: var(--au-1-ink); }

@media (max-width: 1100px) {
  .input-wrap { flex: 1 1 100%; order: -1; }
  .src, .q { max-width: 132px; }
  .types button { padding: 0 10px; }
}
@media (max-width: 920px) {
  .res-head { flex-wrap: wrap; }
  .rh-acts { flex-wrap: wrap; }
}
</style>