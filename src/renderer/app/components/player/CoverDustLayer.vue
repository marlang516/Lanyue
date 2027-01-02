<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref, watch } from 'vue';
import { player } from '../../stores/player';
import { lyrics } from '../../stores/lyrics';
import { activeLineIndex, lyricDisplaySeconds } from '../../core/lyricMotion.js';
import { backingContext } from '../../core/canvas2d.js';
import { createFrameLoop } from '../../core/frameLoop.js';
import {
  coverDustPlan,
  coverRhythm,
  createCoverDust,
  paintCoverDust,
  shouldPaintCoverDust,
  stepCoverDust,
} from '../../core/coverParticles.js';

const props = defineProps<{
  surface: 'main' | 'fullscreen';
}>();

const canvas = ref<HTMLCanvasElement | null>(null);
const motionMq = window.matchMedia('(prefers-reduced-motion: reduce)');
const reduced = ref(motionMq.matches);

let field = createCoverDust(0, props.surface === 'fullscreen' ? 5 : 3);
let last = -1;
let accent = 0;
let lastLine = -2;

function onMotion(e: MediaQueryListEvent): void {
  reduced.value = e.matches;
}

function planNow() {
  return coverDustPlan({
    enabled: player.coverParticles,
    projecting: player.desktopStage,
    surface: props.surface,
    reducedMotion: reduced.value,
  });
}

function rhythmNow(): number {
  const seconds = Number(player.progress) || 0;
  const idx = lyrics.items.length
    ? activeLineIndex(lyrics.items, lyricDisplaySeconds(seconds, lyrics.offsetMs))
    : -1;
  if (idx !== lastLine) {
    lastLine = idx;
    accent = player.playing ? 1 : 0;
  } else {
    accent *= 0.9;
  }
  return coverRhythm({
    playing: !!player.playing,
    seconds,
    accent,
  });
}

function draw(rhythm: number): void {
  const el = canvas.value;
  if (!el) return;
  const cssW = el.clientWidth;
  const cssH = el.clientHeight;
  const ctx = backingContext(el, cssW, cssH);
  if (!ctx) return;
  paintCoverDust(ctx, field, cssW, cssH, rhythm);
}

/**
 * 逐帧循环只在「真的要画」的时候占着：
 *   · 计划不可见（开关关掉/投射没开）—— 画了没人看
 *   · 窗口不可见 —— 后台窗口不该烧 CPU
 * 其余情况一律停帧，靠 watch 把状态变化接回来。
 */
const loop = createFrameLoop(null, (now) => {
  const plan = planNow();
  if (!plan.visible) return null;
  if (field.motes.length !== plan.count) {
    field = createCoverDust(plan.count, props.surface === 'fullscreen' ? 5 : 3);
  }
  if (shouldPaintCoverDust(last, now, plan)) {
    const dt = last < 0 ? plan.frameMs : now - last;
    last = now;
    const rhythm = rhythmNow();
    stepCoverDust(field, now, rhythm, dt, plan.animate);
    draw(rhythm);
  }
  return plan.tier === 'cheap' ? plan.frameMs || 200 : 0;
});

function startLoop(): void {
  if (loop.running()) return;
  if (document.visibilityState === 'hidden') return;
  if (!planNow().visible) return;
  loop.start();
}

function onVisibility(): void {
  if (document.visibilityState === 'hidden') {
    loop.stop();
    return;
  }
  startLoop();
}

onMounted(() => {
  motionMq.addEventListener('change', onMotion);
  document.addEventListener('visibilitychange', onVisibility);
  startLoop();
});

/** 开关、投射、减弱动效变了就重算一次计划：该画就接着画，不该画就停 */
watch(
  [() => player.coverParticles, () => player.desktopStage, reduced, () => props.surface],
  () => {
    if (planNow().visible) startLoop();
    else loop.stop();
  },
);

onBeforeUnmount(() => {
  loop.dispose();
  document.removeEventListener('visibilitychange', onVisibility);
  motionMq.removeEventListener('change', onMotion);
});
</script>

<template>
  <canvas
    ref="canvas"
    class="cover-dust"
    data-cover-dust=""
    aria-hidden="true"
  />
</template>

<style scoped>
.cover-dust {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
  z-index: 0;
  pointer-events: none;
}
</style>
