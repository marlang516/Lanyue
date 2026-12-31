<script setup lang="ts">
import { ref, computed, onMounted } from 'vue';
import {
  downloads, queueStats, initDownloads, loadHistory, loadHistoryStats,
  cancelDownload, retryDownload, removeQueueItem, moveQueueItem, togglePauseQueue,
  clearFinished, clearAll, removeHistoryEntry, removeDeadEntries, clearHistory,
  historyNext, historyPrev, openHistoryItem,
} from '../stores/download';
import type { AddQueueResult, DownloadHistoryItem, DownloadTask } from '../stores/types';
import { callSafe } from '../core/bridge';
import { confirmDialog } from '../core/dialog';
import { fmtSize, fmtDuration, platformName, timeAgo } from '../core/format';
import { toast } from '../core/toast';
import { t } from '../core/i18n';
import Icon from '../components/common/Icon.vue';

const tab = ref('queue');
const historyKeyword = ref('');

/**
 * 队列/历史状态徽标：缺失状态回退为原值展示。
 *
 * 用 computed 而不是模块级常量：模块级常量在加载时只求值一次，
 * 文案写死中文的话，语言切到 English 后徽标还是中文。
 */
const STATUS = computed<Record<string, { label: string; cls: string }>>(() => ({
  pending: { label: t('download.statusPending'), cls: '' },
  downloading: { label: t('download.filterActive'), cls: 'ly-tag-accent' },
  done: { label: t('download.filterDone'), cls: 'ly-tag-ok' },
  error: { label: t('download.filterError'), cls: 'ly-tag-danger' },
}));

/** 历史排序下拉的选项：同理，取词要跟着语言走 */
const HIST_SORTS = computed(() => ([
  { id: 'recent', label: t('download.sortRecent') },
  { id: 'oldest', label: t('download.sortOldest') },
  { id: 'title', label: t('download.sortTitle') },
  { id: 'artist', label: t('search.singer') },
  { id: 'size', label: t('download.sortSize') },
]));

const histPages = computed(() => Math.max(1, Math.ceil(downloads.history.total / downloads.history.limit)));

onMounted(async () => {
  initDownloads();
  await Promise.all([loadHistory(1), loadHistoryStats()]);
});

function switchTab(id: string) {
  tab.value = id;
  if (id === 'history') loadHistory(1);
}

function prog(q: DownloadTask) {
  const p = downloads.progress[q.taskId];
  if (p) return p.progress;
  return Number(q.progress) || 0;
}
function speedOf(q: DownloadTask) {
  const p = downloads.progress[q.taskId];
  if (!p || !p.speedBps) return '';
  return `${(p.speedBps / 1024 / 1024).toFixed(2)} MB/s`;
}
function etaOf(q: DownloadTask) {
  const p = downloads.progress[q.taskId];
  if (!p || !Number.isFinite(p.etaSec)) return '';
  return t('download.remaining', { time: fmtDuration(p.etaSec) });
}

async function onClearAll() {
  const ok = await confirmDialog({
    title: t('download.clearQueueTitle'),
    body: t('download.clearQueueBody'),
    danger: true,
    okText: t('home.clear'),
  });
  if (!ok) return;
  await clearAll();
}

async function onClearFinished() {
  await clearFinished();
}

async function onClearHistory() {
  const ok = await confirmDialog({
    title: t('download.clearHistoryTitle'),
    body: t('download.clearHistoryBody'),
    danger: true,
    okText: t('download.clearHistory'),
  });
  if (!ok) return;
  await clearHistory();
}

async function onRemoveDead() {
  const n = (downloads.history.deadEntries || []).length;
  if (!n) return toast.info(t('toast.noDeadEntries'));
  await removeDeadEntries();
  toast.success(t('toast.deadEntriesCleared', { count: n }));
}

function searchHistory() {
  downloads.history.keyword = historyKeyword.value;
  loadHistory(1);
}

/** 历史筛选下拉：取值按 HTMLSelectElement 收窄，随后立即重查第一页 */
function onHistoryStatusChange(e: Event) {
  if (!(e.target instanceof HTMLSelectElement)) return;
  downloads.history.status = e.target.value;
  loadHistory(1);
}

function onHistorySortChange(e: Event) {
  if (!(e.target instanceof HTMLSelectElement)) return;
  downloads.history.sort = e.target.value;
  loadHistory(1);
}

async function redownload(item: DownloadHistoryItem) {
  const r = await callSafe<AddQueueResult>('addToQueue', [{
    id: item.id, source: item.source, title: item.title, artist: item.artist,
    album: item.album, duration: item.duration, cover: item.cover, forceRedownload: true,
  }], null);
  if (r && r.queued) toast.success(t('toast.requeuedForDownload'));
  else toast.warn((r && (r.error || t('toast.alreadyQueued'))) || t('toast.addToQueueFailedShort'));
}

/** 封面加载失败时移除自身（与原内联 handler 等价，额外容忍 target 为空） */
function dropBrokenImg(e: Event): void {
  if (e.target instanceof HTMLElement) e.target.remove();
}
</script>

<template>
  <div class="dv">
    <section class="head ly-card">
      <div class="htx">
        <h2>{{ t('nav.download') }}</h2>
        <p>
          {{ t('download.stats', {
            total: queueStats.total,
            downloading: queueStats.downloading,
            pending: queueStats.pending,
          }) }}<template v-if="queueStats.error"> · {{ t('download.statsFailed', { error: queueStats.error }) }}</template>
        </p>
      </div>

      <div class="tabs ly-seg">
        <button :class="{ on: tab === 'queue' }" @click="switchTab('queue')">{{ t('download.tabQueue') }}</button>
        <button :class="{ on: tab === 'history' }" @click="switchTab('history')">{{ t('download.tabHistory') }}</button>
      </div>

      <div class="acts">
        <template v-if="tab === 'queue'">
          <button class="ly-btn" @click="togglePauseQueue">
            <Icon :name="downloads.paused ? 'play' : 'pause'" :size="13" />
            {{ downloads.paused ? t('download.resume') : t('download.pause') }}
          </button>
          <button class="ly-btn" @click="onClearFinished">{{ t('download.clearDone') }}</button>
          <button class="ly-btn ly-btn-danger" @click="onClearAll">{{ t('download.clearQueue') }}</button>
        </template>
        <template v-else>
          <button class="ly-btn" @click="loadHistory(1); loadHistoryStats()">{{ t('aggregate.refresh') }}</button>
          <button class="ly-btn" :disabled="!(downloads.history.deadEntries || []).length" @click="onRemoveDead">
            {{ t('download.cleanDead') }}
          </button>
          <button class="ly-btn ly-btn-danger" @click="onClearHistory">{{ t('download.clearHistory') }}</button>
        </template>
      </div>
    </section>

    <!-- 队列 -->
    <section v-if="tab === 'queue'" class="body ly-card">
      <div v-if="!downloads.queue.length" class="ly-empty">
        <Icon name="download" />
        <b>{{ t('download.queueEmpty') }}</b>
        <p>{{ t('download.queueEmptyHint') }}</p>
      </div>

      <div v-else class="qlist">
        <div v-for="q in downloads.queue" :key="q.taskId" class="qrow" :class="q.status">
          <div class="cov" :class="{ ph: !q.cover }">
            <img v-if="q.cover" :src="q.cover" alt="" @error="dropBrokenImg" />
            <Icon v-else name="music" :size="16" />
          </div>

          <div class="qmeta">
            <div class="qt">
              <span class="title">{{ q.title || q.fileName || t('pl.merge.unnamed') }}</span>
              <span class="ly-tag" :class="STATUS[q.status]?.cls">{{ STATUS[q.status]?.label || q.status }}</span>
            </div>
            <div class="qa">{{ q.artist || '' }}<template v-if="q.album"> · {{ q.album }}</template> · {{ platformName(q.source) }}</div>

            <div v-if="q.status === 'downloading'" class="pg">
              <div class="pbar"><i :style="{ width: prog(q) + '%' }"></i></div>
              <span class="pnum">{{ Math.round(prog(q)) }}%</span>
              <span v-if="speedOf(q)" class="pmeta">{{ speedOf(q) }}</span>
              <span v-if="etaOf(q)" class="pmeta">{{ etaOf(q) }}</span>
            </div>
            <div v-else-if="q.status === 'done'" class="qdone">
              <span class="pmeta">{{ t('download.savedTo', { path: q.savePath || q.filePath || t('download.downloadDir') }) }}</span>
            </div>
            <div v-else-if="q.status === 'error'" class="qerr">{{ q.error || t('download.failed') }}</div>
          </div>

          <div class="qact">
            <template v-if="q.status === 'pending'">
              <button class="ly-icon-btn" :title="t('download.moveTop')" :aria-label="t('download.moveTop')" @click="moveQueueItem(q.taskId, 'top')"><Icon name="chevron-double-up" :size="14" /></button>
              <button class="ly-icon-btn" :title="t('download.moveUp')" :aria-label="t('download.moveUp')" @click="moveQueueItem(q.taskId, 'up')"><Icon name="chevron-up" :size="14" /></button>
              <button class="ly-icon-btn" :title="t('download.moveDown')" :aria-label="t('download.moveDown')" @click="moveQueueItem(q.taskId, 'down')"><Icon name="chevron-down" :size="14" /></button>
            </template>
            <button
              v-if="q.status === 'pending' || q.status === 'downloading'"
              class="ly-icon-btn" :title="t('local.cancel')" :aria-label="t('local.cancel')" @click="cancelDownload(q.taskId)"
            ><Icon name="x" :size="14" /></button>
            <button
              v-if="q.status === 'error'"
              class="ly-icon-btn" :title="t('download.retry')" :aria-label="t('download.retry')" @click="retryDownload(q.taskId)"
            ><Icon name="refresh" :size="14" /></button>
            <button
              v-if="q.status === 'done'"
              class="ly-icon-btn" :title="t('download.openLocation')" :aria-label="t('download.openLocation')" @click="openHistoryItem({ savePath: q.savePath || q.filePath })"
            ><Icon name="folder" :size="14" /></button>
            <button class="ly-icon-btn danger" :title="t('download.remove')" :aria-label="t('download.remove')" @click="removeQueueItem(q.taskId)">
              <Icon name="trash" :size="14" />
            </button>
          </div>
        </div>
      </div>
    </section>

    <!-- 历史 -->
    <section v-else class="body ly-card">
      <div class="htools">
        <form class="ly-search hkw" @submit.prevent="searchHistory">
          <Icon name="search" :size="16" />
          <input v-model="historyKeyword" :placeholder="t('download.historySearchPlaceholder')" :aria-label="t('download.historySearchLabel')" />
        </form>
        <select class="ly-input st" :value="downloads.history.status" :aria-label="t('download.historyStatusLabel')" @change="onHistoryStatusChange">
          <option value="all">{{ t('download.historyStatusAll') }}</option>
          <option value="done">{{ t('download.filterDone') }}</option>
          <option value="error">{{ t('download.filterError') }}</option>
        </select>
        <select class="ly-input so" :value="downloads.history.sort" :aria-label="t('download.historySortLabel')" @change="onHistorySortChange">
          <option v-for="o in HIST_SORTS" :key="o.id" :value="o.id">{{ o.label }}</option>
        </select>
      </div>

      <div class="hcontent">
        <div v-if="downloads.history.loading" class="skels">
          <div v-for="n in 8" :key="n" class="ly-skeleton" style="height: 52px"></div>
        </div>

        <div v-else-if="downloads.history.error" class="ly-empty">
          <Icon name="warning" /><b>{{ downloads.history.error }}</b>
          <button class="ly-btn ly-btn-sm" @click="loadHistory(1)">{{ t('download.retry') }}</button>
        </div>

        <div v-else-if="!downloads.history.items.length" class="ly-empty">
          <Icon name="clock" />
          <b>{{ t('download.historyEmpty') }}</b>
          <p>{{ t('download.historyEmptyHint') }}</p>
        </div>

        <div v-else class="hlist">
          <div v-for="h in downloads.history.items" :key="h.source + ':' + h.id" class="hrow">
            <div class="cov" :class="{ ph: !h.cover }">
              <img v-if="h.cover" :src="h.cover" alt="" @error="dropBrokenImg" />
              <Icon v-else name="music" :size="16" />
            </div>
            <div class="hmeta">
              <div class="ht">
                <span class="title">{{ h.title || t('pl.merge.unnamed') }}</span>
                <span class="ly-tag" :class="STATUS[h.status || '']?.cls">{{ STATUS[h.status || '']?.label || h.status }}</span>
                <span v-if="h.missing" class="ly-tag ly-tag-warn">{{ t('download.fileMissing') }}</span>
              </div>
              <div class="ha">{{ h.artist || t('download.unknownArtist') }} · {{ platformName(h.source) }}<template v-if="h.album"> · {{ h.album }}</template></div>
            </div>
            <span class="hsize ly-num">{{ h.size ? fmtSize(h.size) : '—' }}</span>
            <span class="htime">{{ h.finishedAt ? timeAgo(h.finishedAt) : '—' }}</span>
            <div class="hact">
              <button class="ly-icon-btn" :title="t('download.openLocation')" :aria-label="t('download.openLocation')" :disabled="!h.savePath" @click="openHistoryItem(h)">
                <Icon name="folder" :size="14" />
              </button>
              <button class="ly-icon-btn" :title="t('toast.redownloadBtn')" :aria-label="t('toast.redownloadBtn')" @click="redownload(h)">
                <Icon name="download" :size="14" />
              </button>
              <button class="ly-icon-btn danger" :title="t('download.deleteRecord')" :aria-label="t('download.deleteRecord')" @click="removeHistoryEntry(h)">
                <Icon name="trash" :size="14" />
              </button>
            </div>
          </div>
        </div>
      </div>

      <footer class="pager">
        <button class="ly-btn ly-btn-sm" :disabled="downloads.history.page <= 1" @click="historyPrev">{{ t('history.prevPage') }}</button>
        <span class="ly-num">{{ t('download.pager', {
          page: downloads.history.page,
          pages: histPages,
          total: downloads.history.total,
        }) }}</span>
        <button class="ly-btn ly-btn-sm" :disabled="downloads.history.page >= histPages" @click="historyNext">{{ t('history.nextPage') }}</button>
      </footer>
    </section>
  </div>
</template>

<style scoped>
.dv { flex: 1; min-height: 0; display: flex; flex-direction: column; gap: var(--gap-app); }
.head { flex-shrink: 0; display: flex; align-items: center; gap: var(--sp-4); padding: var(--sp-4) var(--sp-5); }
.htx { flex: 1; min-width: 0; }
.htx h2 { font-size: var(--fs-xl); font-weight: var(--fw-bold); }
.htx p { margin-top: 2px; font-size: var(--fs-xs); color: var(--ink-3); }
.acts { display: flex; gap: var(--sp-2); }

.body { flex: 1; min-height: 0; display: flex; flex-direction: column; padding: var(--sp-4) var(--sp-5); overflow: hidden; }
.qlist, .hlist { flex: 1; min-height: 0; overflow-y: auto; display: flex; flex-direction: column; gap: 2px; }

.qrow, .hrow {
  display: flex; align-items: center; gap: var(--sp-3);
  padding: 8px var(--sp-3); border-radius: var(--r-md);
}
.qrow:hover, .hrow:hover { background: var(--glass-3); }
.cov { width: 42px; height: 42px; flex-shrink: 0; border-radius: 10px; overflow: hidden; background: linear-gradient(135deg, var(--glass-2), var(--accent-soft)); display: flex; align-items: center; justify-content: center; color: var(--ink-3); }
.cov img { width: 100%; height: 100%; object-fit: cover; }
.cov.ph { background: linear-gradient(135deg, var(--glass-2), var(--accent-soft)); }
.qmeta, .hmeta { flex: 1; min-width: 0; }
.qt, .ht { display: flex; align-items: center; gap: var(--sp-2); min-width: 0; }
.title { font-size: var(--fs-sm); font-weight: var(--fw-med); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.qa, .ha { margin-top: 2px; font-size: var(--fs-xs); color: var(--ink-3); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.pg { display: flex; align-items: center; gap: var(--sp-2); margin-top: 6px; }
.pbar { flex: 1; max-width: 420px; height: 4px; border-radius: var(--r-full); background: var(--hairline); overflow: hidden; }
.pbar i { display: block; height: 100%; background: var(--au-grad); border-radius: var(--r-full); transition: width .25s linear; }
.pnum { width: 38px; flex-shrink: 0; font-size: var(--fs-xs); color: var(--ink-2); font-variant-numeric: tabular-nums; text-align: right; }
.pmeta { font-size: var(--fs-2xs); color: var(--ink-3); white-space: nowrap; }
.qdone .pmeta { display: block; margin-top: 5px; font-size: var(--fs-2xs); color: var(--ink-3); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.qerr { margin-top: 5px; font-size: var(--fs-xs); color: var(--danger-ink); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.qact, .hact { display: flex; gap: 0; flex-shrink: 0; }
.qact .danger:hover, .hact .danger:hover { color: var(--danger-ink); background: rgba(229, 72, 77, .1); }

.htools { display: flex; gap: var(--sp-2); padding-bottom: var(--sp-3); }
.hkw { flex: 1; min-width: 220px; }
.st { width: 130px; flex-shrink: 0; height: 36px; }
.so { width: 130px; flex-shrink: 0; height: 36px; }
.hcontent { flex: 1; min-height: 0; display: flex; flex-direction: column; overflow: hidden; }
.skels { display: flex; flex-direction: column; gap: var(--sp-2); }
.hsize { width: 72px; flex-shrink: 0; text-align: right; font-size: var(--fs-xs); color: var(--ink-2); }
.htime { width: 82px; flex-shrink: 0; text-align: right; font-size: var(--fs-2xs); color: var(--ink-3); }
.pager { flex-shrink: 0; display: flex; align-items: center; justify-content: center; gap: var(--sp-4); padding-top: var(--sp-3); border-top: 1px solid var(--hairline); font-size: var(--fs-sm); color: var(--ink-2); }

@media (max-width: 1100px) {
  .head { flex-wrap: wrap; }
  .htx { flex: 1 1 100%; }
  .acts { flex-wrap: wrap; }
}
@media (max-width: 920px) {
  .htools { flex-wrap: wrap; }
  .hkw { flex: 1 1 100%; }
  .st, .so { flex: 1 1 40%; width: auto; }
}
</style>
