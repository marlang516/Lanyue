<script setup lang="ts">
import { getCurrentInstance, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import { copySoundingFrequency, player } from '../../stores/player';
import {
  followBands,
  paintSpectrumCanvas,
  scheduleSpectrumFrame,
  shapeBands,
  shouldPaintSpectrum,
  spectrumAtmospherePlan,
} from '../../core/spectrumAtmosphere.js';

const props = defineProps<{
  surface: 'main' | 'fullscreen';
}>();

const canvas = ref<HTMLCanvasElement | null>(null);
const motionMq = window.matchMedia('(prefers-reduced-motion: reduce)');
const reduced = ref(motionMq.matches);

let shown: number[] = [];
let last = -1;
let alive = true;
let cleared = true;
let painting = false;
let el: HTMLCanvasElement | null = null;
let tick: { cancel: () => void } | null = null;
let ro: ResizeObserver | null = null;

function onMotion(e: MediaQueryListEvent): void {
  reduced.value = e.matches;
}

function planNow() {
  return spectrumAtmospherePlan({
    enabled: player.spectrumAtmosphere,
    playing: !!player.playing,
    projecting: player.desktopStage,
    surface: props.surface,
    reducedMotion: reduced.value,
  });
}

/** 模板 ref 没绑上时用组件根节点。这一层的根就是那块画布。 */
function captureEl(): HTMLCanvasElement | null {
  if (canvas.value) el = canvas.value;
  if (!el) {
    const root = getCurrentInstance()?.vnode?.el;
    if (root instanceof HTMLCanvasElement) el = root;
  }
  return el;
}

function paintFrame(bands: number[]): void {
  const node = captureEl();
  if (!node) return;
  if (paintSpectrumCanvas(node, bands) < 0) return;
  node.hidden = false;
  node.setAttribute('data-spectrum-atmosphere', planNow().tier);
  cleared = false;
}

function clearCanvas(): void {
  const node = captureEl();
  if (!node) return;
  const ctx = node.getContext('2d');
  if (ctx) {
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, node.width || 0, node.height || 0);
  }
  node.hidden = true;
  node.setAttribute('data-spectrum-atmosphere', 'off');
  cleared = true;
}

/**
 * 没在出声、开关关掉时停帧。
 * 窗口被当成隐藏时不在这里停：scheduleSpectrumFrame 改走定时器，
 * 否则缓冲区会停在默认 300×150，奶油色一笔都没有。
 */
function stopLoop(): void {
  if (tick) tick.cancel();
  tick = null;
}

function startLoop(): void {
  if (!alive || tick) return;
  const plan = planNow();
  if (!plan.visible) return;
  tick = scheduleSpectrumFrame(plan, (now) => {
    tick = null;
    loop(now);
  });
}

function loop(now: number): void {
  if (!alive || painting) return;
  painting = true;
  try {
    const plan = planNow();
    if (!plan.visible) {
      if (!cleared) {
        shown = [];
        clearCanvas();
        last = -1;
      }
      stopLoop();
      return;
    }
    if (plan.count > 0 && shown.length !== plan.count) shown = new Array(plan.count).fill(0);
    if (shouldPaintSpectrum(last, now, plan)) {
      last = now;
      const raw = copySoundingFrequency();
      if (raw) {
        shown = followBands(shown, shapeBands(raw, plan.count), plan.animate ? 0.45 : 1);
      }
      // 减弱动效时 animate 为 false，仍然要落笔，否则开关像坏的。
      paintFrame(shown);
    }
    startLoop();
  } finally {
    painting = false;
  }
}

onMounted(() => {
  captureEl();
  motionMq.addEventListener('change', onMotion);
  const node = el;
  if (node && typeof ResizeObserver !== 'undefined') {
    ro = new ResizeObserver(() => {
      if (!alive || tick || painting) return;
      if (planNow().visible) loop(performance.now());
    });
    ro.observe(node);
  }
  loop(performance.now());
});

/** 开关、出声、投射、减弱动效变了就重算一次计划：该画就接着画，不该画就停 */
watch(
  [() => player.spectrumAtmosphere, () => player.playing, () => player.desktopStage, reduced, () => props.surface],
  () => {
    if (planNow().visible) startLoop();
    else {
      stopLoop();
      shown = [];
      clearCanvas();
      last = -1;
    }
  },
);

onBeforeUnmount(() => {
  alive = false;
  stopLoop();
  if (ro) ro.disconnect();
  ro = null;
  motionMq.removeEventListener('change', onMotion);
});
</script>

<template>
  <canvas
    ref="canvas"
    class="spectrum-atmosphere"
    data-spectrum-atmosphere=""
    aria-hidden="true"
  />
</template>

<style scoped>
.spectrum-atmosphere {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
  z-index: 0;
  pointer-events: none;
}
</style>
