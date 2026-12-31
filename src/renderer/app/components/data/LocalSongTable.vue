<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import Icon from '../common/Icon.vue';
import { fmtDuration, fmtSize } from '../../core/format';
import { t } from '../../core/i18n';
import { DEFAULT_OVERSCAN, LOCAL_ROW, computeRowScrollTop, computeWindow } from '../../core/virtualWindow';
import { resolveKeyboardAction, tabIndexFor } from '../../core/listKeyboard';
import { menuPointFromEvent, openSongMenu } from '../../core/songMenu';
import { isUndecodableExt } from '../../../../shared/audioFormats.mjs';
import type { LocalSong } from '../../stores/types';

/** 表格行：本地索引条目，主进程还会附带用于展示的 fileName */
interface LocalSongRow extends LocalSong {
  fileName?: string;
}

interface LocalSongTableProps {
  songs?: LocalSongRow[];
  /** 当前播放项：按 filePath 比对 */
  activeKey?: string;
  /** 批量选择集合；null 表示非批量模式 */
  selected?: Set<string> | null;
  batchMode?: boolean;
}

const props = withDefaults(defineProps<LocalSongTableProps>(), {
  songs: () => [],
  activeKey: '',
  selected: null,
  batchMode: false,
});

const emit = defineEmits<{
  play: [index: number];
  queue: [song: LocalSongRow];
  open: [song: LocalSongRow];
  delete: [song: LocalSongRow];
  select: [song: LocalSongRow];
}>();

const rows = computed<LocalSongRow[]>(() => props.songs || []);

function keyOf(s: LocalSongRow): string { return s.filePath || ''; }
function isSel(s: LocalSongRow): boolean { return !!(props.selected && props.selected.has(keyOf(s))); }
function isOn(s: LocalSongRow): boolean { return !!props.activeKey && keyOf(s) === props.activeKey; }
function extLabel(s: LocalSongRow): string { return String(s.ext || '').replace('.', '').toUpperCase() || '—'; }
/** 内核解不了的格式：格式角标加警示色，悬停给出明确原因 */
function undecodable(s: LocalSongRow): boolean { return isUndecodableExt(String(s.ext || '')); }
function bitrate(s: LocalSongRow): string { return s.bitrate ? `${Math.round(s.bitrate / 1000)}k` : '—'; }

/**
 * 行 key 必须稳定：窗口化渲染时窗口会整体平移，
 * key 一旦随下标变化，每滚一行整窗 DOM 都要重建，窗口化就白做了。
 * 同一个 filePath 重复出现时按出现次序加后缀，保证 key 唯一。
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

const scroller = ref<HTMLElement | null>(null);
const bodyEl = ref<HTMLElement | null>(null);
const scrollTop = ref(0);
const viewportHeight = ref(0);
/** 列表内容在滚动内容里的起始偏移（表头高度 + 行间距） */
const bodyOffset = ref(0);

const win = computed(() => computeWindow({
  scrollTop: scrollTop.value - bodyOffset.value,
  viewportHeight: viewportHeight.value,
  rowHeight: LOCAL_ROW.pitch,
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

/* ── 键盘导航：roving tabindex ──────────────────────────── */

const activeIndex = ref(-1);

/** 行菜单：本地条目没有在线源 id，收藏/加入歌单/下载不出现在菜单里 */
function openRowMenuAt(s: LocalSongRow, index: number, x: number, y: number): void {
  openSongMenu({
    song: s, local: true, x, y,
    onPlay: () => emit('play', index),
    extra: [
      { id: 'open', label: t('common.rowOpenFolder'), icon: 'folder', run: () => emit('open', s) },
      { id: 'delete', label: t('common.rowTrash'), icon: 'trash', danger: true, run: () => emit('delete', s) },
    ],
  });
}

function openRowMenu(e: MouseEvent, s: LocalSongRow, index: number, fromButton = false): void {
  const at = menuPointFromEvent(e, fromButton);
  openRowMenuAt(s, index, at.x, at.y);
}

function onKeydown(e: KeyboardEvent): void {
  // 行内按钮（播放/加入队列/「⋯」）自己处理 Enter/Space，别被列表的 activate 抢走
  if (e.target instanceof HTMLElement && e.target.closest('button, input, a, select, textarea')) return;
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
    rowHeight: LOCAL_ROW.pitch,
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
  <div class="lt">
    <div v-if="!rows.length" class="ly-empty">
      <Icon name="library" />
      <b>{{ t('common.emptyLocalLibrary') }}</b>
      <p>{{ t('common.emptyLocalLibraryHint') }}</p>
    </div>

    <div
      v-else class="rows" ref="scroller"
      @scroll.passive="onScroll" @keydown="onKeydown"
    >
      <div class="thead">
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
          :class="{ on: isOn(s), sel: isSel(s), kb: win.start + k === activeIndex }"
          :style="{ top: (win.start + k) * LOCAL_ROW.pitch + 'px', height: LOCAL_ROW.box + 'px' }"
          :data-row-index="win.start + k"
          :tabindex="tabIndexFor(win.start + k, activeIndex, rows.length, win.start)"
          @dblclick="emit('play', win.start + k)"
          @contextmenu.prevent="openRowMenu($event, s, win.start + k)"
          @focus="activeIndex = win.start + k"
        >
          <label v-if="batchMode" class="pick" @click.stop>
            <input type="checkbox" :checked="isSel(s)" @change="emit('select', s)" />
          </label>
          <span v-else class="idx">{{ String(win.start + k + 1).padStart(2, '0') }}</span>

          <div class="cover" :class="{ nocover: !s.cover }">
            <img v-if="s.cover" :src="s.cover" alt="" loading="lazy" decoding="async" />
            <Icon v-else name="music" :size="15" />
          </div>

          <div class="meta">
            <div class="t" :title="s.title">{{ s.title || s.fileName }}</div>
            <div class="a" :title="`${s.artist || ''}${s.album ? ' · ' + s.album : ''}`">
              {{ s.artist || t('common.unknownArtist') }}<template v-if="s.album"> · {{ s.album }}</template>
            </div>
          </div>

          <span
            class="ext ly-tag"
            :class="{ 'ly-tag-accent': String(s.ext).toLowerCase() === '.flac', warn: undecodable(s) }"
            :title="undecodable(s) ? t('local.unsupportedFormat', { ext: extLabel(s) }) : ''"
          >{{ extLabel(s) }}</span>
          <span class="num br">{{ bitrate(s) }}</span>
          <span class="num sz">{{ fmtSize(s.fileSize) }}</span>
          <span class="num dur">{{ fmtDuration((s.durationMs || 0) / 1000) }}</span>

          <div class="act">
            <button class="ly-icon-btn" :title="t('pl.row.play')" :aria-label="t('pl.row.play')" @click.stop="emit('play', win.start + k)">
              <Icon name="play" :size="13" />
            </button>
            <button class="ly-icon-btn" :title="t('pl.row.enqueue')" :aria-label="t('pl.row.enqueue')" @click.stop="emit('queue', s)">
              <Icon name="plus" :size="14" />
            </button>
            <button class="ly-icon-btn" :title="t('common.rowOpenFolder')" :aria-label="t('common.rowOpenFolder')" @click.stop="emit('open', s)">
              <Icon name="folder" :size="14" />
            </button>
            <button class="ly-icon-btn danger" :title="t('common.rowTrash')" :aria-label="t('common.rowTrash')" @click.stop="emit('delete', s)">
              <Icon name="trash" :size="14" />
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
.lt { flex: 1; min-height: 0; display: flex; flex-direction: column; }
.rows { overflow-y: auto; min-height: 0; display: flex; flex-direction: column; gap: 1px; padding-right: 2px; }
/* 虚拟滚动容器：高度 = 总行数 × 步距，行绝对定位在里面 */
.vbody { position: relative; flex: none; }
.thead {
  display: flex; align-items: center; gap: var(--sp-3);
  padding: 4px var(--sp-3) 8px;
  position: sticky; top: 0; z-index: 2;
  background: var(--glass-3); backdrop-filter: blur(14px);
  border-bottom: 1px solid var(--hairline);
  font-size: var(--fs-2xs); color: var(--ink-3); letter-spacing: .06em;
}
.thead .idx { width: 26px; }
.thead .cover-sp { width: 38px; }
.thead .ext { width: 52px; text-align: center; }
.thead .br { width: 52px; }
.thead .sz { width: 68px; }
.thead .dur { width: 50px; }
.thead .act-sp { width: 170px; }
.thead .num { text-align: right; }
.row {
  position: absolute; left: 0; right: 0;
  display: flex; align-items: center; gap: var(--sp-3);
  padding: 6px var(--sp-3);
  border-radius: var(--r-md);
  transition: background var(--dur-1) var(--ease);
}
.row:hover { background: var(--glass-3); }
.row.sel { background: var(--accent-soft); }
/* 键盘高亮：沿用选中那套令牌，不另起视觉风格 */
.row.kb { background: var(--accent-soft); }
.row.kb .t { color: var(--au-1-ink); }
.row.on { background: linear-gradient(95deg, rgba(124, 92, 255, .14), rgba(0, 198, 255, .1)); box-shadow: inset 0 0 0 1px var(--accent-line); }

.idx { width: 26px; flex-shrink: 0; text-align: right; font-size: var(--fs-xs); color: var(--ink-3); font-variant-numeric: tabular-nums; }
.pick { width: 26px; flex-shrink: 0; display: flex; justify-content: center; }
.pick input { width: 14px; height: 14px; accent-color: var(--au-1-ink); cursor: pointer; }
.cover { width: 38px; height: 38px; flex-shrink: 0; border-radius: 10px; overflow: hidden; background: linear-gradient(135deg, var(--glass-2), var(--accent-soft)); display: flex; align-items: center; justify-content: center; color: var(--ink-3); }
.cover img { width: 100%; height: 100%; object-fit: cover; }
.cover.nocover { background: linear-gradient(135deg, var(--glass-2), var(--accent-soft)); }
.meta { flex: 1; min-width: 0; }
.t { font-size: var(--fs-sm); font-weight: var(--fw-med); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.row.on .t { color: var(--au-1-ink); }
.a { font-size: var(--fs-xs); color: var(--ink-3); margin-top: 2px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.ext { flex-shrink: 0; width: 52px; justify-content: center; }
.ext.warn { color: var(--danger-ink); border-color: rgba(229, 72, 77, .35); }
.num { flex-shrink: 0; text-align: right; font-size: var(--fs-xs); color: var(--ink-3); font-variant-numeric: tabular-nums; }
.br { width: 52px; }
.sz { width: 68px; }
.dur { width: 50px; }
.act { display: flex; flex-shrink: 0; opacity: 0; transition: opacity var(--dur-1) var(--ease); }
.row:hover .act, .row.on .act, .row:focus-within .act { opacity: 1; }
@media (hover: none) { .act { opacity: 1; } }
.act .danger:hover { color: var(--danger-ink); background: rgba(229, 72, 77, .1); }
</style>
