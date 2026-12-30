<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import Icon from '../common/Icon.vue';
import { fmtSize } from '../../core/format';
import { t } from '../../core/i18n';
import { computeGridWindow } from '../../core/libraryGroups';
import type { LocalGroup, LibraryGroupKind } from '../../core/libraryGroups';

interface LibraryGridProps {
  groups?: LocalGroup[];
  kind?: LibraryGroupKind;
}

const props = withDefaults(defineProps<LibraryGridProps>(), {
  groups: () => [],
  kind: 'albums',
});

const emit = defineEmits<{ open: [group: LocalGroup] }>();

/** 卡片最小宽度 / 间距 / 文字区高度（与 <style> 里的布局同口径） */
const MIN_CARD = 148;
const GAP = 14;
const INFO_H = 48;

const ICON: Record<LibraryGroupKind, string> = {
  albums: 'disc',
  artists: 'mic',
  folders: 'folder',
};

const icon = computed(() => ICON[props.kind] || 'disc');

function nameText(g: LocalGroup): string {
  if (g.title) return g.title;
  return props.kind === 'artists' ? t('common.unknownArtist') : t('local.unknownAlbum');
}

function subText(g: LocalGroup): string {
  const count = t('local.trackCount', { n: g.count });
  if (props.kind === 'albums') {
    const artist = g.subtitle || t('common.unknownArtist');
    return `${artist} · ${count}`;
  }
  if (props.kind === 'folders') return `${count} · ${fmtSize(g.size)}`;
  return count;
}

/* ── 虚拟网格：只渲染可视区 + 少量 overscan 的卡片 ─────────── */

const scroller = ref<HTMLElement | null>(null);
const width = ref(0);
const viewportHeight = ref(0);
const scrollTop = ref(0);

const columns = computed(() => Math.max(1, Math.floor((width.value + GAP) / (MIN_CARD + GAP))));
const cardWidth = computed(() => {
  if (width.value <= 0) return MIN_CARD;
  return Math.max(MIN_CARD, (width.value - (columns.value - 1) * GAP) / columns.value);
});
const rowHeight = computed(() => cardWidth.value + INFO_H + GAP);

const win = computed(() => computeGridWindow({
  scrollTop: scrollTop.value,
  viewportHeight: viewportHeight.value,
  rowHeight: rowHeight.value,
  columns: columns.value,
  total: props.groups.length,
  overscan: 2,
}));

const visible = computed(() => props.groups.slice(win.value.start, win.value.end));

function cardStyle(index: number): Record<string, string> {
  const row = Math.floor(index / columns.value);
  const col = index % columns.value;
  return {
    top: `${row * rowHeight.value}px`,
    left: `${col * (cardWidth.value + GAP)}px`,
    width: `${cardWidth.value}px`,
  };
}

function onScroll(): void {
  const el = scroller.value;
  if (el) scrollTop.value = el.scrollTop;
}

function measure(): void {
  const el = scroller.value;
  if (!el) return;
  width.value = el.clientWidth;
  viewportHeight.value = el.clientHeight;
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

// 空态 ↔ 有内容的切换会让滚动容器整个换掉，新容器要补观测
watch(scroller, (el, prev) => {
  if (prev) ro?.unobserve(prev);
  if (el) {
    measure();
    ro?.observe(el);
  }
});

watch(() => [props.groups, props.kind], () => {
  scrollTop.value = 0;
  nextTick(() => {
    if (scroller.value) scroller.value.scrollTop = 0;
    measure();
  });
});

function dropBrokenImg(e: Event): void {
  if (e.target instanceof HTMLElement) e.target.remove();
}
</script>

<template>
  <div class="lg">
    <div v-if="!groups.length" class="ly-empty">
      <Icon :name="icon" />
      <b>{{ t('common.emptyLocalLibrary') }}</b>
      <p>{{ t('common.emptyLocalLibraryHint') }}</p>
    </div>

    <div v-else ref="scroller" class="gscroll" @scroll.passive="onScroll">
      <div class="gbody" :style="{ height: win.totalHeight + 'px' }">
        <button
          v-for="(g, k) in visible"
          :key="g.key"
          type="button"
          class="gcard"
          :style="cardStyle(win.start + k)"
          :title="nameText(g)"
          :aria-label="nameText(g)"
          @click="emit('open', g)"
        >
          <div class="cov" :class="{ nocover: !g.cover }">
            <img v-if="g.cover" :src="g.cover" alt="" loading="lazy" decoding="async" @error="dropBrokenImg" />
            <Icon v-else :name="icon" :size="28" />
            <span class="cnt">{{ g.count }}</span>
          </div>
          <div class="name">{{ nameText(g) }}</div>
          <div class="sub">{{ subText(g) }}</div>
        </button>
      </div>
    </div>
  </div>
</template>

<style scoped>
.lg { flex: 1; min-height: 0; display: flex; flex-direction: column; }
.gscroll { flex: 1; min-height: 0; overflow-y: auto; padding-right: 4px; }
.gbody { position: relative; }
.gcard {
  position: absolute;
  display: flex; flex-direction: column; gap: 6px;
  padding: 0; border: 0; background: transparent;
  text-align: left; cursor: pointer; min-width: 0;
}
.cov {
  position: relative; width: 100%; aspect-ratio: 1 / 1;
  border-radius: var(--r-md); overflow: hidden;
  background: var(--glass-3);
  box-shadow: var(--shadow-card);
  transition: transform var(--dur-2) var(--ease-emph), box-shadow var(--dur-2) var(--ease);
}
.gcard:hover .cov { transform: translateY(-3px); box-shadow: var(--shadow-pop); }
.cov img { width: 100%; height: 100%; object-fit: cover; }
.nocover {
  display: flex; align-items: center; justify-content: center;
  color: var(--ink-3);
  background: linear-gradient(135deg, var(--glass-2), var(--accent-soft));
}
.cnt {
  position: absolute; left: 8px; top: 8px;
  padding: 2px 7px; border-radius: var(--r-full);
  background: rgba(10, 14, 24, .5); color: #fff;
  font-size: var(--fs-2xs); font-weight: var(--fw-bold);
  backdrop-filter: blur(6px);
}
.name {
  font-size: var(--fs-sm); font-weight: var(--fw-med); line-height: 20px;
  height: 20px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis;
}
.sub {
  font-size: var(--fs-2xs); color: var(--ink-3); line-height: 16px;
  height: 16px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis;
}
</style>
