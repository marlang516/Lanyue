<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref, watch } from 'vue';
import { copySoundingFrequency, player } from '../../stores/player';
import { lyrics } from '../../stores/lyrics';
import { activeLineIndex, lyricDisplaySeconds } from '../../core/lyricMotion.js';
import { clearBacking, backingContext } from '../../core/canvas2d.js';
import { createFrameLoop } from '../../core/frameLoop.js';
import { followBands, shapeBands } from '../../core/spectrumAtmosphere.js';
import {
  DEFAULT_STARLIGHT_PALETTE,
  createStarfield,
  cssRgb,
  energyFromBands,
  fallbackEnergy,
  normalizePalette,
  paintStarfield,
  paletteFromPixels,
  starlightPlan,
  stepStarfield,
} from '../../core/starlightStage.js';

/**
 * 星尘舞台：全屏沉浸歌词第二种模式的背景层。
 * 只负责画布与颜色取样的生命周期；舞台布局、唱片与歌词在 NowPlayingView。
 */
const props = defineProps<{
  active: boolean;
  dark: boolean;
}>();

const emit = defineEmits<{
  palette: [value: { a: string; b: string }];
}>();

const canvas = ref<HTMLCanvasElement | null>(null);
const motionMq = window.matchMedia('(prefers-reduced-motion: reduce)');
const reduced = ref(motionMq.matches);

let field = createStarfield(0, 11);
let palette = normalizePalette(DEFAULT_STARLIGHT_PALETTE);
let bands: number[] = [];
let energy = 0;
let accent = 0;
let lastLine = -2;
let last = -1;
let alive = true;
let coverGen = 0;
let ro: ResizeObserver | null = null;

function onMotion(e: MediaQueryListEvent): void {
  reduced.value = e.matches;
}

function planNow() {
  return starlightPlan({
    enabled: props.active,
    playing: !!player.playing,
    projecting: !!player.desktopStage,
    reducedMotion: reduced.value,
  });
}

function emitPalette(): void {
  emit('palette', { a: cssRgb(palette.a), b: cssRgb(palette.b) });
}

function setPalette(next: ReturnType<typeof normalizePalette>): void {
  palette = normalizePalette(next);
  emitPalette();
  repaint();
}

/** 慢呼吸：没有频谱数据时也要随歌曲有起伏。 */
function pulseEnergy(): number {
  const seconds = Number(player.progress) || 0;
  const idx = lyrics.items.length
    ? activeLineIndex(lyrics.items, lyricDisplaySeconds(seconds, lyrics.offsetMs))
    : -1;
  if (idx !== lastLine) {
    lastLine = idx;
    accent = player.playing ? 1 : 0;
  } else {
    accent *= 0.92;
  }
  return fallbackEnergy({ playing: !!player.playing, seconds, accent });
}

function meter(plan: ReturnType<typeof starlightPlan>): void {
  if (!plan.playing) {
    energy = 0;
    return;
  }
  const raw = copySoundingFrequency();
  if (raw) {
    const next = shapeBands(raw, 16);
    bands = plan.animate ? followBands(bands, next, 0.35) : next;
    const measured = energyFromBands(bands);
    energy = measured > 0.002 ? measured : pulseEnergy();
  } else {
    energy = pulseEnergy();
  }
}

function draw(now: number): void {
  const el = canvas.value;
  if (!el) return;
  const cssW = el.clientWidth;
  const cssH = el.clientHeight;
  const ctx = backingContext(el, cssW, cssH, STARLIGHT_MAX_DPR);
  if (!ctx) return;
  const plan = planNow();
  paintStarfield(ctx, field, cssW, cssH, {
    nowMs: now,
    energy,
    palette,
    dark: props.dark,
    animate: plan.animate,
  });
}

function clearCanvas(): void {
  clearBacking(canvas.value);
}

/** 星尘的 dpr 封顶比微尘/频谱低一档：满屏上百颗星的辉光已经够密。 */
const STARLIGHT_MAX_DPR = 1.5;

const loop = createFrameLoop(null, (now) => {
  if (!alive) return null;
  const plan = planNow();
  if (!plan.visible) return null;
  if (field.stars.length !== plan.count) field = createStarfield(plan.count, 11);
  if (!plan.animate) {
    // 暂停 / 减弱动效：只落一帧静止画面，不占逐帧循环。
    energy = 0;
    draw(now);
    return;
  }
  const dt = last < 0 ? plan.frameMs : now - last;
  last = now;
  meter(plan);
  stepStarfield(field, now, dt, energy, true);
  draw(now);
  return plan.tier === 'cheap' ? plan.frameMs || 200 : 0;
});

function startLoop(): void {
  if (!alive || loop.running()) return;
  if (document.visibilityState === 'hidden') return;
  if (!planNow().visible) return;
  loop.start();
}

/** 状态变了：该动的起循环，该静的补一帧静止画面，关掉则清空。 */
function repaint(): void {
  if (!alive) return;
  const plan = planNow();
  if (!plan.visible) {
    loop.stop();
    clearCanvas();
    return;
  }
  if (field.stars.length !== plan.count) field = createStarfield(plan.count, 11);
  last = -1;
  if (plan.animate) startLoop();
  else {
    loop.stop();
    energy = 0;
    draw(performance.now());
  }
}

function onVisibility(): void {
  if (document.visibilityState === 'hidden') {
    loop.stop();
    return;
  }
  repaint();
}

function sampleCover(src: string): void {
  const gen = ++coverGen;
  const fallback = normalizePalette(DEFAULT_STARLIGHT_PALETTE);
  if (!src) {
    setPalette(fallback);
    return;
  }
  const img = new Image();
  img.crossOrigin = 'anonymous';
  img.onload = () => {
    if (!alive || gen !== coverGen) return;
    try {
      const node = document.createElement('canvas');
      const side = 12;
      node.width = side;
      node.height = side;
      const ctx = node.getContext('2d');
      if (!ctx) return;
      ctx.drawImage(img, 0, 0, side, side);
      const sampled = paletteFromPixels(ctx.getImageData(0, 0, side, side).data);
      if (!alive || gen !== coverGen) return;
      setPalette(sampled);
    } catch {
      if (alive && gen === coverGen) setPalette(fallback);
    }
  };
  img.onerror = () => {
    if (alive && gen === coverGen) setPalette(fallback);
  };
  img.src = src;
}

watch(() => player.current?.cover || '', (src) => { sampleCover(src); }, { immediate: true });

watch(
  [() => props.active, () => props.dark, () => player.playing, () => player.desktopStage, reduced],
  () => { repaint(); },
);

onMounted(() => {
  motionMq.addEventListener('change', onMotion);
  document.addEventListener('visibilitychange', onVisibility);
  const el = canvas.value;
  if (el && typeof ResizeObserver !== 'undefined') {
    ro = new ResizeObserver(() => repaint());
    ro.observe(el);
  }
  emitPalette();
  repaint();
});

onBeforeUnmount(() => {
  alive = false;
  coverGen += 1;
  loop.dispose();
  document.removeEventListener('visibilitychange', onVisibility);
  motionMq.removeEventListener('change', onMotion);
  if (ro) ro.disconnect();
  ro = null;
});
</script>

<template>
  <canvas ref="canvas" class="starlight-canvas" aria-hidden="true" />
</template>

<style scoped>
.starlight-canvas {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
  z-index: 0;
  pointer-events: none;
}
</style>
