<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import Icon from '../common/Icon.vue';
import { fmtDuration, fmtDurationMs, fmtSize, qualityBadge, platformName } from '../../core/format';
import { songKey } from '../../core/song';
import { t } from '../../core/i18n';
import {
  DEFAULT_OVERSCAN,
  LOCAL_ROW,
  SONG_ROW,
  SONG_ROW_COMPACT,
  computeRowScrollTop,
  computeWindow,
} from '../../core/virtualWindow';
import { resolveKeyboardAction, tabIndexFor } from '../../core/listKeyboard';
import { menuPointFromEvent, openSongMenu } from '../../core/songMenu';
import { isUndecodableExt } from '../../../../shared/audioFormats.mjs';
import type { SongLike } from '../../core/song';

/**
 * 行数据形状：在线歌曲进入本组件前已过 normalizeSong，本地条目来自曲库索引，
 * 两类字段都按可选展示，其余透传字段保持 unknown。
 */
interface SongRow {
  id?: string;
  source?: string;
  title?: string;
  artist?: string;
  album?: string;
  cover?: string;
  duration?: number;
  lossless?: boolean;
  quality?: string;
  bitrate?: number;
  filePath?: string;
  fileName?: string;
  ext?: string;
  fileSize?: number;
  durationMs?: number;
  [key: string]: unknown;
}

interface SongTableProps {
  /** 歌曲列表：接受未归一的 SongLike 或本地曲库条目，行内按已归一字段展示 */
  songs?: readonly (SongLike | SongRow)[];
  activeKey?: string;
  /** 批量选择集合；null 表示非批量模式 */
  selected?: Set<string> | null;
  batchMode?: boolean;
  /** 本地曲库模式：按 filePath 比对行，展示格式/码率/大小与本地操作 */
  local?: boolean;
  showSource?: boolean;
  emptyText?: string;
  emptyHint?: string;
  compact?: boolean;
  /** 歌单视图：右键/更多菜单里多出「从歌单移除」 */
  removable?: boolean;
  /** 歌单视图：允许行拖拽换序（emit reorder），批量选择模式下自动禁用 */
  reorderable?: boolean;
  /** 歌单视图：源歌单 id，右键菜单据此提供「移动到歌单」 */
  moveFrom?: string | null;
}

const props = withDefaults(defineProps<SongTableProps>(), {
  songs: () => [],
  activeKey: '',
  selected: null,
  batchMode: false,
  local: false,
  showSource: true,
  emptyText: '',
  emptyHint: '',
  compact: false,
  removable: false,
  reorderable: false,
  moveFrom: null,
});

const emit = defineEmits<{
  play: [index: number];
  queue: [song: SongRow];
  download: [song: SongRow];
  select: [song: SongRow];
  remove: [song: SongRow];
  reorder: [from: number, to: number];
  open: [song: SongRow];
  delete: [song: SongRow];
}>();

const rows = computed<readonly SongRow[]>(() => (props.songs || []) as readonly SongRow[]);

/** 行身份：在线按 id+source，本地按文件路径（与曲库索引的选/播比对口径一致） */
function keyOf(s: SongRow): string { return props.local ? (s.filePath || '') : songKey(s); }

/** R-08：同曲跨源条目数（dupOf 是除自己外的同曲 key 列表） */
function dupCount(s: SongRow): number {
  const d = s._dupOf;
  return Array.isArray(d) && d.length > 0 ? d.length + 1 : 0;
}
function isSel(s: SongRow): boolean { return !!(props.selected && props.selected.has(keyOf(s))); }
function isOn(s: SongRow): boolean { return !!props.activeKey && keyOf(s) === props.activeKey; }

/** 本地行：格式角标 / 解不了的格式警示 / 码率（主进程给 bps，显示按 kbps） */
function extLabel(s: SongRow): string { return String(s.ext || '').replace('.', '').toUpperCase() || '—'; }
function undecodable(s: SongRow): boolean { return isUndecodableExt(String(s.ext || '')); }
function bitrate(s: SongRow): string { return s.bitrate ? `${Math.round(s.bitrate / 1000)}k` : '—'; }

/** 空态文案：调用方没给就用自己的默认（默认文案走 i18n，不能写死在 props 默认值里） */
const emptyLabel = computed<string>(() => props.emptyText || (props.local ? t('common.emptyLocalLibrary') : t('common.emptySongs')));

/** 封面加载失败时移除自身（与原内联 handler 等价，额外容忍 target 为空） */
function dropBrokenImg(e: Event): void {
  if (e.target instanceof HTMLElement) e.target.remove();
}

/**
 * 行 key 必须稳定：窗口化渲染时窗口会整体平移，
 * key 一旦随下标变化，每滚一行整窗 DOM 都要重建，窗口化就白做了。
 * 同一首歌重复出现时按出现次序加后缀，保证 key 唯一。
 */
const rowKeys = computed<string[]>(() => {
  const seen = new Map<string, number>();
  return rows.value.map((s) => {
    const base = keyOf(s);
    const n = (seen.get(base) || 0) + 1;
    seen.set(base, n);
    return n > 1 ? `${base}#${n}` : base;
  });
});

/* ── 虚拟滚动：只渲染可视区 + 少量 overscan ───────────────── */

/** 行度量：本地表 / compact / 常规各一套实测步距（见 core/virtualWindow.ts） */
const rowMetrics = computed(() => (props.local ? LOCAL_ROW : props.compact ? SONG_ROW_COMPACT : SONG_ROW));

const scroller = ref<HTMLElement | null>(null);
const bodyEl = ref<HTMLElement | null>(null);
const scrollTop = ref(0);
const viewportHeight = ref(0);
/** 列表内容在滚动内容里的起始偏移（容器内边距 / 表头高度） */
const bodyOffset = ref(0);

const win = computed(() => computeWindow({
  scrollTop: scrollTop.value - bodyOffset.value,
  viewportHeight: viewportHeight.value,
  rowHeight: rowMetrics.value.pitch,
  total: rows.value.length,
  overscan: DEFAULT_OVERSCAN,
}));
const visible = computed(() => rows.value.slice(win.value.start, win.value.end));

function onScroll(): void {
  const el = scroller.value;
  if (!el) return;
  scrollTop.value = el.scrollTop;
}

/** 量一次可视区高度与内容起点；容器尺寸变了要重量 */
function measure(): void {
  const c = scroller.value;
  const b = bodyEl.value;
  if (!c || !b) return;
  viewportHeight.value = c.clientHeight;
  bodyOffset.value = b.getBoundingClientRect().top - c.getBoundingClientRect().top + c.scrollTop;
}

let ro: ResizeObserver | null = null;
onMounted(() => {
  measure();
  if (typeof ResizeObserver !== 'undefined') {
    ro = new ResizeObserver(() => measure());
    if (scroller.value) ro.observe(scroller.value);
  }
});
onBeforeUnmount(() => {
  ro?.disconnect();
  ro = null;
});
watch(() => rows.value.length, () => { nextTick(measure); });
watch(() => props.compact, () => { nextTick(measure); });

/* ── 键盘导航：roving tabindex ──────────────────────────── */

const activeIndex = ref(-1);

/**
 * 行菜单：通用动作交给全局 SongContextMenu，播放用本表当前列表的下标。
 * 本地条目没有在线源 id，收藏/加入歌单/下载不出现在菜单里。
 */
function openRowMenuAt(s: SongRow, index: number, x: number, y: number): void {
  if (props.local) {
    openSongMenu({
      song: s, local: true, x, y,
      onPlay: () => emit('play', index),
      extra: [
        { id: 'open', label: t('common.rowOpenFolder'), icon: 'folder', run: () => emit('open', s) },
        { id: 'delete', label: t('common.rowTrash'), icon: 'trash', danger: true, run: () => emit('delete', s) },
      ],
    });
    return;
  }
  // 批量选择中右键已选行：移动的是全部选中项；否则只移动这一首
  let moveFrom: { sourceId: string; songs: SongLike[] } | null = null;
  if (props.moveFrom) {
    const inSelection = !!(props.batchMode && props.selected && props.selected.has(keyOf(s)));
    const songs: SongLike[] = inSelection
      ? rows.value.filter((r) => props.selected?.has(keyOf(r))) as SongLike[]
      : [s];
    moveFrom = { sourceId: props.moveFrom, songs };
  }
  openSongMenu({
    song: s,
    x, y,
    onPlay: () => emit('play', index),
    moveFrom,
    extra: props.removable
      ? [{ id: 'remove', label: t('pl.row.remove'), icon: 'x', danger: true, run: () => emit('remove', s) }]
      : [],
  });
}

function openRowMenu(e: MouseEvent, s: SongRow, index: number, fromButton = false): void {
  const at = menuPointFromEvent(e, fromButton);
  openRowMenuAt(s, index, at.x, at.y);
}

/* ── 拖拽换序（歌单视图）：行是绝对定位窗口化渲染，用下标交还父级 ── */

const dragIndex = ref(-1);
const dragOver = ref(-1);
const canDrag = computed<boolean>(() => !props.local && props.reorderable && !props.batchMode);

function onDragStart(i: number, e: DragEvent): void {
  if (!canDrag.value) {
    e.preventDefault();
    return;
  }
  dragIndex.value = i;
  dragOver.value = i;
  // dataTransfer 在部分合成事件里为空，此时仅保留内部排序状态
  if (e.dataTransfer) {
    e.dataTransfer.effectAllowed = 'move';
    try { e.dataTransfer.setData('text/plain', String(i)); } catch (_e) { /* 忽略 */ }
  }
}

/** 拖到上下边缘时滚动列表，长歌单也能拖到视口外 */
function autoScrollDuringDrag(e: DragEvent): void {
  const c = scroller.value;
  if (!c) return;
  const rect = c.getBoundingClientRect();
  const edge = 44;
  const step = rowMetrics.value.pitch;
  if (e.clientY < rect.top + edge) c.scrollTop = Math.max(0, c.scrollTop - step);
  else if (e.clientY > rect.bottom - edge) c.scrollTop += step;
}

function onDragOver(i: number, e: DragEvent): void {
  if (!canDrag.value || dragIndex.value < 0) return;
  e.preventDefault();
  if (e.dataTransfer) e.dataTransfer.dropEffect = 'move';
  dragOver.value = i;
  autoScrollDuringDrag(e);
}

function onDrop(i: number): void {
  const from = dragIndex.value;
  dragIndex.value = -1;
  dragOver.value = -1;
  if (!canDrag.value || from < 0 || from === i) return;
  emit('reorder', from, i);
}

function onDragEnd(): void {
  dragIndex.value = -1;
  dragOver.value = -1;
}

function onKeydown(e: KeyboardEvent): void {
  // 行内按钮（播放/加入队列/「⋯」）自己处理 Enter/Space，别被列表的 activate 抢走
  if (e.target instanceof HTMLElement && e.target.closest('button, input, a, select, textarea')) return;
  // 键盘换序：Alt+↑/↓ 把当前行挪一格（拖拽的等价入口）
  if (canDrag.value && e.altKey && (e.key === 'ArrowUp' || e.key === 'ArrowDown')) {
    const idx = activeIndex.value;
    const to = e.key === 'ArrowUp' ? idx - 1 : idx + 1;
    if (idx < 0 || to < 0 || to >= rows.value.length) return;
    e.preventDefault();
    activeIndex.value = to;
    emit('reorder', idx, to);
    scrollIntoView(to);
    focusRow(to);
    return;
  }
  if (e.key === 'ContextMenu' || (e.shiftKey && e.key === 'F10')) {
    const idx = activeIndex.value;
    const row = idx >= 0 ? rows.value[idx] : null;
    if (!row) return;
    e.preventDefault();
    const el = bodyEl.value?.querySelector<HTMLElement>(`[data-row-index="${idx}"]`);
    const r = el?.getBoundingClientRect();
    openRowMenuAt(row, idx, r ? r.left + 48 : 0, r ? r.bottom : 0);
    return;
  }
  const action = resolveKeyboardAction(e.key, {
    index: activeIndex.value,
    count: rows.value.length,
  });
  if (!action) return;
  e.preventDefault();
  if (action.type === 'activate') {
    emit('play', action.index);
    return;
  }
  if (action.type === 'clear') {
    activeIndex.value = -1;
    return;
  }
  activeIndex.value = action.index;
  scrollIntoView(action.index);
  focusRow(action.index);
}

/** 把目标行滚进可视区（不打断已经在可视区里的行） */
function scrollIntoView(index: number): void {
  const c = scroller.value;
  if (!c) return;
  const top = computeRowScrollTop({
    index,
    rowHeight: rowMetrics.value.pitch,
    count: rows.value.length,
    scrollTop: c.scrollTop,
    viewportHeight: c.clientHeight,
    bodyOffset: bodyOffset.value,
  });
  if (top !== c.scrollTop) c.scrollTop = top;
}

/** 焦点跟着高亮走：Tab 只停一次，方向键在行间走 */
function focusRow(index: number): void {
  nextTick(() => {
    const el = bodyEl.value?.querySelector<HTMLElement>(`[data-row-index="${index}"]`);
    el?.focus();
  });
}
</script>

<template>
  <div :class="local ? 'lt' : ['song-table', { compact }]">
    <div v-if="!rows.length" class="ly-empty">
      <Icon :name="local ? 'library' : 'music'" />
      <b>{{ emptyLabel }}</b>
      <p v-if="local">{{ t('common.emptyLocalLibraryHint') }}</p>
      <p v-else>{{ emptyHint || t('common.emptySongsHint') }}</p>
    </div>

    <div
      v-else class="rows" ref="scroller"
      @scroll.passive="onScroll" @keydown="onKeydown"
    >
      <div v-if="local" class="thead">
        <span class="idx"></span>
        <span class="cover-sp"></span>
        <span class="meta">{{ t('common.colSong') }}</span>
        <span class="ext">{{ t('common.colFormat') }}</span>
        <span class="num br">{{ t('common.colBitrate') }}</span>
        <span class="num sz">{{ t('common.colSize') }}</span>
        <span class="num dur">{{ t('common.colDuration') }}</span>
        <span class="act-sp"></span>
      </div>
      <div class="vbody" ref="bodyEl" :style="{ height: win.totalHeight + 'px' }">
        <div
          v-for="(s, k) in visible"
          :key="rowKeys[win.start + k]"
          class="row"
          :class="{
            on: isOn(s), sel: isSel(s), kb: win.start + k === activeIndex,
            'drag-src': dragIndex === win.start + k,
            'drag-over': dragOver === win.start + k && dragIndex !== win.start + k,
          }"
          :style="{ top: (win.start + k) * rowMetrics.pitch + 'px', height: rowMetrics.box + 'px' }"
          :data-row-index="win.start + k"
          :tabindex="tabIndexFor(win.start + k, activeIndex, rows.length, win.start)"
          :draggable="local ? undefined : canDrag"
          @dragstart="onDragStart(win.start + k, $event)"
          @dragover="onDragOver(win.start + k, $event)"
          @drop.prevent="onDrop(win.start + k)"
          @dragend="onDragEnd"
          @dblclick="emit('play', win.start + k)"
          @contextmenu.prevent="openRowMenu($event, s, win.start + k)"
          @focus="activeIndex = win.start + k"
        >
          <span v-if="canDrag" class="grip" aria-hidden="true"><Icon name="grip" :size="12" /></span>
          <label v-if="batchMode" class="pick" @click.stop>
            <input type="checkbox" :checked="isSel(s)" @change="emit('select', s)" />
          </label>
          <span v-else class="idx">
            <template v-if="!local && isOn(s)">
              <span class="eq" aria-hidden="true"><i></i><i></i><i></i><i></i></span>
            </template>
            <template v-else>{{ String(win.start + k + 1).padStart(2, '0') }}</template>
          </span>

          <div class="cover" :class="{ nocover: !s.cover }">
            <template v-if="local">
              <img v-if="s.cover" :src="s.cover" alt="" loading="lazy" decoding="async" />
              <Icon v-else name="music" :size="15" />
            </template>
            <template v-else>
              <img v-if="s.cover" :src="s.cover" alt="" loading="lazy" decoding="async" draggable="false" @error="dropBrokenImg" />
              <Icon v-if="!s.cover" name="music" :size="15" />
              <button class="cover-play" type="button" :aria-label="t('player.playSongTitleAria', { title: s.title || t('common.colSong') })" @click.stop="emit('play', win.start + k)">
                <Icon name="play" :size="12" />
              </button>
            </template>
          </div>

          <div class="meta">
            <div class="t" :title="s.title">{{ local ? (s.title || s.fileName) : s.title }}</div>
            <div class="a" :title="`${s.artist || ''}${s.album ? ' · ' + s.album : ''}`">
              {{ s.artist || t('common.unknownArtist') }}<template v-if="s.album"> · {{ s.album }}</template>
            </div>
          </div>

          <template v-if="local">
            <span
              class="ext ly-tag"
              :class="{ 'ly-tag-accent': String(s.ext).toLowerCase() === '.flac', warn: undecodable(s) }"
              :title="undecodable(s) ? t('local.unsupportedFormat', { ext: extLabel(s) }) : ''"
            >{{ extLabel(s) }}</span>
            <span class="num br">{{ bitrate(s) }}</span>
            <span class="num sz">{{ fmtSize(s.fileSize) }}</span>
            <span class="num dur">{{ fmtDuration((s.durationMs || 0) / 1000) }}</span>
          </template>
          <template v-else>
            <span class="q ly-tag" :class="{ 'ly-tag-accent': s.lossless }">{{ qualityBadge(s) }}</span>
            <span v-if="showSource" class="src">{{ platformName(s.source) }}</span>
            <span v-if="dupCount(s)" class="ly-tag xsrc" :title="t('aggregate.dupHint', { n: dupCount(s) })">{{ t('aggregate.dupBadge', { n: dupCount(s) }) }}</span>
            <span v-if="s._variant === true" class="ly-tag xsrc" :title="t('aggregate.variantHint')">{{ t('aggregate.variantBadge') }}</span>
            <span v-if="s._hasLocal === true" class="ly-tag xsrc">{{ t('aggregate.localBadge') }}</span>
            <span class="dur">{{ fmtDurationMs(s.duration) }}</span>
          </template>

          <div class="act">
            <button class="ly-icon-btn" :title="t('pl.row.play')" :aria-label="t('pl.row.play')" @click.stop="emit('play', win.start + k)">
              <Icon name="play" :size="13" />
            </button>
            <button class="ly-icon-btn" :title="t('pl.row.enqueue')" :aria-label="t('pl.row.enqueue')" @click.stop="emit('queue', s)">
              <Icon name="plus" :size="14" />
            </button>
            <template v-if="local">
              <button class="ly-icon-btn" :title="t('common.rowOpenFolder')" :aria-label="t('common.rowOpenFolder')" @click.stop="emit('open', s)">
                <Icon name="folder" :size="14" />
              </button>
              <button class="ly-icon-btn danger" :title="t('common.rowTrash')" :aria-label="t('common.rowTrash')" @click.stop="emit('delete', s)">
                <Icon name="trash" :size="14" />
              </button>
            </template>
            <button v-else class="ly-icon-btn" :title="t('aggregate.download')" :aria-label="t('aggregate.download')" @click.stop="emit('download', s)">
              <Icon name="download" :size="14" />
            </button>
            <button class="ly-icon-btn" :title="t('menu.more')" :aria-label="t('menu.more')" @click.stop="openRowMenu($event, s, win.start + k, true)">
              <Icon name="more" :size="14" />
            </button>
          </div>
        </div>
      </div>
    </div>
  </div>
</template>

<style scoped>
/* ── 共用骨架：纵向撑满 + 滚动容器 + 绝对定位的窗口化行 ────── */
.lt, .song-table { flex: 1; min-height: 0; display: flex; flex-direction: column; }
.vbody { position: relative; flex: none; }

/* ── 在线歌曲表（song-table）──────────────────────────────── */
.song-table .rows {
  overflow-y: auto; min-height: 0;
  display: flex; flex-direction: column; gap: 2px;
  padding: 2px 4px 4px 2px;
}
.song-table .row {
  position: absolute; left: 0; right: 0;
  display: flex; align-items: center; gap: var(--sp-3);
  padding: 5px var(--sp-3) 5px 6px;
  border-radius: var(--r-md);
  transition: background var(--dur-1) var(--ease),
              transform var(--dur-1) var(--ease),
              box-shadow var(--dur-1) var(--ease);
}
/* 左侧极光强调条：仅播放中行点亮 */
.song-table .row::before {
  content: ""; position: absolute; left: -2px; top: 50%; transform: translateY(-50%);
  width: 3px; height: 24px; border-radius: var(--r-full);
  background: var(--au-grad);
  opacity: 0; transition: opacity var(--dur-1) var(--ease);
}
.song-table .row:hover { background: var(--glass-3); }
.song-table .row.sel { background: var(--accent-soft); }
/* 键盘高亮：沿用选中那套令牌，不另起视觉风格 */
.song-table .row.kb { background: var(--accent-soft); }
.song-table .row.kb .t { color: var(--au-1-ink); }
.song-table .row.on {
  background: linear-gradient(95deg, rgba(124, 92, 255, .16), rgba(0, 198, 255, .09));
  box-shadow: inset 0 0 0 1px var(--accent-line), 0 6px 18px rgba(124, 92, 255, .12);
}
.song-table .row.on::before { opacity: 1; }
.song-table .row.drag-src { opacity: .4; }
.song-table .row.drag-over { box-shadow: inset 0 2px 0 var(--au-1, #8b5cf6); }

.song-table .grip {
  display: inline-flex; align-items: center; flex-shrink: 0;
  color: var(--ink-3); opacity: .5; cursor: grab;
}
.song-table .row:hover .grip { opacity: .9; }

.song-table .idx {
  width: 30px; flex-shrink: 0; display: flex; align-items: center; justify-content: center;
  font-size: var(--fs-xs); color: var(--ink-3); font-variant-numeric: tabular-nums;
}
.song-table .row.on .idx { color: var(--au-1-ink); }
.song-table .pick { width: 30px; flex-shrink: 0; display: flex; justify-content: center; }

/* 播放中均衡器：仅当前行一根，4 条细柱，极轻量 */
.eq { display: inline-flex; align-items: flex-end; gap: 2px; height: 13px; }
.eq i {
  display: block; width: 2.5px; border-radius: 2px;
  background: var(--au-grad);
  transform-origin: bottom;
  animation: eq-bars 1.05s ease-in-out infinite;
}
.eq i:nth-child(1) { height: 55%; animation-delay: -.55s; }
.eq i:nth-child(2) { height: 100%; animation-delay: -.25s; }
.eq i:nth-child(3) { height: 70%; animation-delay: -.4s; }
.eq i:nth-child(4) { height: 45%; animation-delay: -.7s; }
@keyframes eq-bars { 0%, 100% { transform: scaleY(.35); } 50% { transform: scaleY(1); } }

.song-table .cover {
  position: relative;
  width: 42px; height: 42px; flex-shrink: 0; border-radius: 12px;
  overflow: hidden; background: linear-gradient(135deg, var(--glass-2), var(--accent-soft));
  display: flex; align-items: center; justify-content: center;
  color: var(--ink-3);
  box-shadow: 0 2px 10px rgba(20, 24, 36, .12);
  transition: transform var(--dur-1) var(--ease), box-shadow var(--dur-1) var(--ease);
}
.song-table .cover img { width: 100%; height: 100%; object-fit: cover; transition: transform var(--dur-2) var(--ease); }
.song-table .row:hover .cover { transform: scale(1.05); box-shadow: 0 8px 20px rgba(20, 24, 36, .20); }
.song-table .row:hover .cover img { transform: scale(1.1); }
.cover.nocover { background: linear-gradient(135deg, var(--glass-2), var(--accent-soft)); }
.cover-play {
  position: absolute; inset: 0; display: flex; align-items: center; justify-content: center;
  padding: 0; border: 0; background: rgba(20, 24, 36, .42); color: #fff;
  opacity: 0; cursor: pointer;
  transition: opacity var(--dur-1) var(--ease);
}
.cover-play:focus-visible { opacity: 1; outline: 2px solid #fff; outline-offset: -3px; }
.cover-play svg { width: 12px; height: 12px; transform: translateX(1px); }
.song-table .row:hover .cover-play { opacity: 1; }
.song-table .row.on .cover-play { background: rgba(124, 92, 255, .55); }

.song-table .meta { flex: 1; min-width: 0; }
.song-table .t {
  font-size: var(--fs-md); font-weight: var(--fw-bold); color: var(--ink);
  white-space: nowrap; overflow: hidden; text-overflow: ellipsis;
}
.song-table .row.on .t {
  background: linear-gradient(95deg, var(--au-1-ink) 30%, var(--au-2-ink));
  -webkit-background-clip: text; background-clip: text; color: transparent;
}
.song-table .a {
  font-size: var(--fs-xs); color: var(--ink-2); margin-top: 3px;
  white-space: nowrap; overflow: hidden; text-overflow: ellipsis;
}

.song-table .q { flex-shrink: 0; min-width: 42px; justify-content: center; }
.song-table .src {
  width: 72px; flex-shrink: 0; font-size: var(--fs-xs); color: var(--ink-2);
  white-space: nowrap; overflow: hidden; text-overflow: ellipsis;
}
.song-table .dur {
  width: 48px; flex-shrink: 0; text-align: right;
  font-size: var(--fs-xs); color: var(--ink-3); font-variant-numeric: tabular-nums;
}
.song-table .row.on .dur { color: var(--au-1-ink); font-weight: var(--fw-med); }

.song-table .act {
  display: flex; gap: 2px; flex-shrink: 0;
  opacity: 0; transition: opacity var(--dur-1) var(--ease);
}
.song-table .row:hover .act, .song-table .row.on .act, .song-table .row:focus-within .act { opacity: 1; }

/* compact 变体：mini player / 抽屉复用，保持紧凑但沿用新视觉 */
.song-table.compact .row { padding: 5px var(--sp-2); }
.song-table.compact .row::before { height: 18px; }
.song-table.compact .cover { width: 34px; height: 34px; box-shadow: 0 1px 6px rgba(20, 24, 36, .1); }
.song-table.compact .idx { width: 26px; }
.song-table.compact .eq { height: 10px; }
.song-table.compact .t { font-size: var(--fs-sm); }
.song-table.compact .a { margin-top: 1px; }
.song-table.compact .src { display: none; }

/* ── 本地曲库表（lt）：带列头，格式/码率/大小三列 ─────────── */
.lt .rows { overflow-y: auto; min-height: 0; display: flex; flex-direction: column; gap: 1px; padding-right: 2px; }
.lt .thead {
  display: flex; align-items: center; gap: var(--sp-3);
  padding: 4px var(--sp-3) 8px;
  position: sticky; top: 0; z-index: 2;
  background: var(--glass-3); backdrop-filter: blur(14px);
  border-bottom: 1px solid var(--hairline);
  font-size: var(--fs-2xs); color: var(--ink-3); letter-spacing: .06em;
}
.lt .thead .idx { width: 26px; }
.lt .thead .cover-sp { width: 38px; }
.lt .thead .ext { width: 52px; text-align: center; }
.lt .thead .br { width: 52px; }
.lt .thead .sz { width: 68px; }
.lt .thead .dur { width: 50px; }
.lt .thead .act-sp { width: 170px; }
.lt .thead .num { text-align: right; }
.lt .row {
  position: absolute; left: 0; right: 0;
  display: flex; align-items: center; gap: var(--sp-3);
  padding: 6px var(--sp-3);
  border-radius: var(--r-md);
  transition: background var(--dur-1) var(--ease);
}
.lt .row:hover { background: var(--glass-3); }
.lt .row.sel { background: var(--accent-soft); }
/* 键盘高亮：沿用选中那套令牌，不另起视觉风格 */
.lt .row.kb { background: var(--accent-soft); }
.lt .row.kb .t { color: var(--au-1-ink); }
.lt .row.on { background: linear-gradient(95deg, rgba(124, 92, 255, .14), rgba(0, 198, 255, .1)); box-shadow: inset 0 0 0 1px var(--accent-line); }

.lt .idx { width: 26px; flex-shrink: 0; text-align: right; font-size: var(--fs-xs); color: var(--ink-3); font-variant-numeric: tabular-nums; }
.lt .pick { width: 26px; flex-shrink: 0; display: flex; justify-content: center; }
.pick input { width: 14px; height: 14px; accent-color: var(--au-1-ink); cursor: pointer; }
.lt .cover { width: 38px; height: 38px; flex-shrink: 0; border-radius: 10px; overflow: hidden; background: linear-gradient(135deg, var(--glass-2), var(--accent-soft)); display: flex; align-items: center; justify-content: center; color: var(--ink-3); }
.lt .cover img { width: 100%; height: 100%; object-fit: cover; }
.lt .meta { flex: 1; min-width: 0; }
.lt .t { font-size: var(--fs-sm); font-weight: var(--fw-med); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.lt .row.on .t { color: var(--au-1-ink); }
.lt .a { font-size: var(--fs-xs); color: var(--ink-3); margin-top: 2px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.lt .ext { flex-shrink: 0; width: 52px; justify-content: center; }
.lt .ext.warn { color: var(--danger-ink); border-color: rgba(229, 72, 77, .35); }
.lt .num { flex-shrink: 0; text-align: right; font-size: var(--fs-xs); color: var(--ink-3); font-variant-numeric: tabular-nums; }
.lt .br { width: 52px; }
.lt .sz { width: 68px; }
.lt .dur { width: 50px; }
.lt .act { display: flex; flex-shrink: 0; opacity: 0; transition: opacity var(--dur-1) var(--ease); }
.lt .row:hover .act, .lt .row.on .act, .lt .row:focus-within .act { opacity: 1; }
.lt .act .danger:hover { color: var(--danger-ink); background: rgba(229, 72, 77, .1); }

@media (hover: none) { .act { opacity: 1; } }
</style>
