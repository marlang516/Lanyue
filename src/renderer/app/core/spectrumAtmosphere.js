/**
 * 舞台频谱氛围。叠在已经有的封面和微尘上面，不是另一套画面。
 *
 * 柱很矮、颜色跟微尘同一支暖白，只落在画面下沿。歌词所在的中段不铺。
 * 字节由调用方从正在出声的播放槽抄来。这里不建音频图，也不采集环回。
 *
 * 偏好键 spectrumAtmosphere。默认关。没在播的时候一笔都不画。
 * 减弱动效只取消柱间缓动，开关开着且正在出声时仍然落笔。
 * 帧长与 lyricMotion 的 STAGE_FULL_FRAME_MS / STAGE_PROJECTED_FRAME_MS 对齐。
 */

import { clamp01 } from './num.js';
import {
  asOverlaySurface,
  createFrameLoop,
  hiddenOverlayPlan,
  resolveFrameHost,
  shouldPaintCheapFrame,
} from './frameLoop.js';
import { backingContext, clearBacking } from './canvas2d.js';

/** @type {string} */
export const SPECTRUM_ATMOSPHERE_PREF_KEY = 'spectrumAtmosphere';

/** 单笔透明度上限。再响也不盖住歌词。 */
export const SPECTRUM_ALPHA_CAP = 0.16;

/** 桌面窗抽样间隔。比满帧疏，避免把整份歌词同步打成高频。 */
export const DESKTOP_SPECTRUM_SAMPLE_MS = 80;

/** 跟 STAGE_FULL_FRAME_MS 同一拍。 */
const FULL_FRAME_MS = 16;

/** 跟 STAGE_PROJECTED_FRAME_MS 同一拍。投射时主窗口隔这么久才动一次。 */
const CHEAP_FRAME_MS = 200;

const FULL_BARS = 16;
const CHEAP_BARS = 8;

const CREAM = 'rgb(255, 248, 236)';

/**
 * @typedef {'off' | 'full' | 'cheap'} SpectrumTier
 * @typedef {'main' | 'fullscreen' | 'desktop'} SpectrumSurface
 */

/**
 * @typedef {object} SpectrumPlan
 * @property {boolean} visible
 * @property {SpectrumTier} tier
 * @property {number} count
 * @property {number} frameMs
 * @property {boolean} blocksPointer
 * @property {boolean} obstructsLyrics
 * @property {boolean} animate
 * @property {SpectrumSurface} surface
 */

/**
 * 只有「开关开着，并且这首正在出声」才画。
 * 桌面那一份还要舞台投射开着。投射时主窗口改便宜档。
 * 减弱动效不把这一层藏起来：柱直接落到新的一帧，不再做缓动。
 * @param {{
 *   enabled?: boolean,
 *   playing?: boolean,
 *   projecting?: boolean,
 *   surface?: SpectrumSurface,
 *   reducedMotion?: boolean,
 * } | null | undefined} opts
 * @returns {SpectrumPlan}
 */
export function spectrumAtmospherePlan(opts) {
  const o = opts || {};
  const surface = asOverlaySurface(o.surface);
  if (!o.enabled || !o.playing) return hiddenOverlayPlan(surface);
  if (surface === 'desktop' && !o.projecting) return hiddenOverlayPlan(surface);
  const cheap = surface !== 'desktop' && !!o.projecting;
  return {
    visible: true,
    tier: cheap ? 'cheap' : 'full',
    count: cheap ? CHEAP_BARS : FULL_BARS,
    frameMs: cheap ? CHEAP_FRAME_MS : FULL_FRAME_MS,
    blocksPointer: false,
    obstructsLyrics: false,
    animate: !o.reducedMotion,
    surface,
  };
}

/**
 * 把一帧频域字节收成 count 根 0..1 的柱。满幅也留一截空白，避免画满。
 * @param {ArrayLike<number> | null | undefined} bytes
 * @param {number} count
 * @returns {number[]}
 */
export function shapeBands(bytes, count) {
  const bars = count > 0 ? Math.floor(count) : 0;
  const out = new Array(bars).fill(0);
  if (!bytes || typeof bytes.length !== 'number' || bytes.length <= 0 || !bars) return out;
  const n = bytes.length;
  for (let i = 0; i < bars; i++) {
    const start = Math.floor((i * n) / bars);
    const end = Math.max(start + 1, Math.floor(((i + 1) * n) / bars));
    let sum = 0;
    for (let j = start; j < end; j++) sum += Number(bytes[j]) || 0;
    const mean = sum / (end - start) / 255;
    out[i] = Math.min(0.72, mean * 0.85);
  }
  return out;
}

/**
 * 几路同时出声时按增益混合。权重不是正数的一路丢掉。
 * @param {Array<{ bytes?: ArrayLike<number>, weight?: number }> | null | undefined} chunks
 * @param {Uint8Array} into
 * @returns {boolean}
 */
export function mixFrequencyChunks(chunks, into) {
  if (!into || typeof into.length !== 'number' || into.length <= 0) return false;
  into.fill(0);
  if (!Array.isArray(chunks) || chunks.length === 0) return false;
  const acc = new Float64Array(into.length);
  let weightSum = 0;
  for (let c = 0; c < chunks.length; c++) {
    const chunk = chunks[c];
    const weight = Number(chunk && chunk.weight);
    const bytes = chunk && chunk.bytes;
    if (!(weight > 0) || !bytes || typeof bytes.length !== 'number') continue;
    const n = Math.min(into.length, bytes.length);
    for (let i = 0; i < n; i++) acc[i] += (Number(bytes[i]) || 0) * weight;
    weightSum += weight;
  }
  if (!(weightSum > 0)) return false;
  for (let i = 0; i < into.length; i++) {
    into[i] = Math.max(0, Math.min(255, Math.round(acc[i] / weightSum)));
  }
  return true;
}

/**
 * 显示中的柱向新的一帧靠一点，桌面抽样不那么一跳一跳。
 * @param {ArrayLike<number> | null | undefined} shown
 * @param {ArrayLike<number> | null | undefined} target
 * @param {number} step
 * @returns {number[]}
 */
export function followBands(shown, target, step) {
  const from = shown && typeof shown.length === 'number' ? shown : [];
  const to = target && typeof target.length === 'number' ? target : [];
  const n = Math.max(from.length, to.length);
  const k = clamp01(step);
  const out = new Array(n);
  for (let i = 0; i < n; i++) {
    const a = clamp01(from[i]);
    const b = clamp01(to[i]);
    out[i] = a + (b - a) * k;
  }
  return out;
}

/**
 * @param {ArrayLike<number> | null | undefined} bands
 * @returns {number}
 */
function atmosphereEnergy(bands) {
  if (!bands || typeof bands.length !== 'number' || bands.length <= 0) return 0;
  let sum = 0;
  for (let i = 0; i < bands.length; i++) sum += clamp01(bands[i]);
  return sum / bands.length;
}

/**
 * 暖白，只画在下沿。返回这一帧画了几笔。
 * @param {CanvasRenderingContext2D} ctx
 * @param {ArrayLike<number> | null | undefined} bands
 * @param {number} width
 * @param {number} height
 * @returns {number}
 */
export function paintSpectrumAtmosphere(ctx, bands, width, height) {
  const w = Number(width) || 0;
  const h = Number(height) || 0;
  ctx.clearRect(0, 0, w, h);
  if (!bands || typeof bands.length !== 'number' || !bands.length || w <= 0 || h <= 0) return 0;
  let painted = 0;
  const energy = atmosphereEnergy(bands);
  if (energy > 0.01) {
    const bandH = h * (0.08 + energy * 0.12);
    ctx.globalAlpha = Math.min(SPECTRUM_ALPHA_CAP, 0.03 + energy * 0.05);
    ctx.fillStyle = CREAM;
    ctx.fillRect(0, h - bandH, w, bandH);
    painted += 1;
  }
  const gap = w / bands.length;
  for (let i = 0; i < bands.length; i++) {
    const level = clamp01(bands[i]);
    if (level <= 0.01) continue;
    const bh = level * h * 0.22;
    if (bh < 0.5) continue;
    ctx.globalAlpha = Math.min(SPECTRUM_ALPHA_CAP, 0.045 + level * 0.09);
    ctx.fillStyle = CREAM;
    const bw = Math.max(1, gap * 0.62);
    ctx.fillRect(i * gap + (gap - bw) / 2, h - bh, bw, bh);
    painted += 1;
  }
  ctx.globalAlpha = 1;
  return painted;
}

/**
 * 便宜档隔开 frameMs。满帧档每一拍都可以画。
 * @param {number} lastPaintMs
 * @param {number} nowMs
 * @param {SpectrumPlan | null | undefined} plan
 * @returns {boolean}
 */
export function shouldPaintSpectrum(lastPaintMs, nowMs, plan) {
  return shouldPaintCheapFrame(lastPaintMs, nowMs, plan, CHEAP_FRAME_MS);
}

/**
 * @typedef {object} SpectrumFrame
 * @property {boolean} enabled
 * @property {boolean} projecting
 * @property {boolean} playing
 * @property {number[]} bands
 * @property {SpectrumPlan} plan
 */

/**
 * 桌面窗收一帧。缺的字段沿用上一帧，歌词不在这里。
 * 只带 spectrum 的抽样因此不会把播放态或投射态清掉。
 * @param {{ enabled?: boolean, projecting?: boolean, playing?: boolean, bands?: number[] } | null | undefined} state
 * @param {{ spectrumAtmosphere?: boolean, stage?: boolean, playing?: boolean, spectrum?: number[] } | null | undefined} data
 * @returns {SpectrumFrame}
 */
export function foldSpectrumFrame(state, data) {
  const prev = state || {};
  const packet = data || {};
  const next = {
    enabled: !!prev.enabled,
    projecting: !!prev.projecting,
    playing: !!prev.playing,
    bands: Array.isArray(prev.bands) ? prev.bands.map((v) => clamp01(v)) : [],
  };
  if (typeof packet.spectrumAtmosphere === 'boolean') next.enabled = packet.spectrumAtmosphere;
  if (typeof packet.stage === 'boolean') next.projecting = packet.stage;
  if (typeof packet.playing === 'boolean') next.playing = packet.playing;
  if (Array.isArray(packet.spectrum)) next.bands = packet.spectrum.map((v) => clamp01(v));
  return {
    ...next,
    plan: spectrumAtmospherePlan({
      enabled: next.enabled,
      playing: next.playing,
      projecting: next.projecting,
      surface: 'desktop',
    }),
  };
}

/**
 * 版面尺寸。元素自己还是 0（刚取消 hidden、或还没排进舞台）时用父级。
 * 父级就是封面舞台 / 全屏页 / 桌面铺底，频谱本来就铺满它。
 * @param {HTMLCanvasElement | null | undefined} canvas
 * @returns {{ w: number, h: number } | null}
 */
function spectrumCssBox(canvas) {
  if (!canvas) return null;
  /**
   * @param {number} w
   * @param {number} h
   * @returns {{ w: number, h: number } | null}
   */
  const box = (w, h) => {
    const width = Math.floor(Number(w) || 0);
    const height = Math.floor(Number(h) || 0);
    if (width >= 2 && height >= 2) return { w: width, h: height };
    return null;
  };
  const direct = box(canvas.clientWidth, canvas.clientHeight);
  if (direct) return direct;
  if (typeof canvas.getBoundingClientRect === 'function') {
    const rect = canvas.getBoundingClientRect();
    const fromRect = box(rect && rect.width, rect && rect.height);
    if (fromRect) return fromRect;
  }
  const parent = canvas.parentElement;
  if (parent) return box(parent.clientWidth, parent.clientHeight);
  return null;
}

/**
 * 把缓冲区改成版面大小再画。默认 300×150 不算画过。
 * 没有可画的盒子时返回 -1，调用方过一会儿再试。
 * 静音画 0 笔，但缓冲区已经是版面大小。
 * @param {HTMLCanvasElement | null | undefined} canvas
 * @param {ArrayLike<number> | null | undefined} bands
 * @returns {number}
 */
export function paintSpectrumCanvas(canvas, bands) {
  if (!canvas || typeof canvas.getContext !== 'function') return -1;
  const box = spectrumCssBox(canvas);
  if (!box) return -1;
  const ctx = backingContext(canvas, box.w, box.h);
  if (!ctx) return -1;
  return paintSpectrumAtmosphere(ctx, bands, box.w, box.h);
}

/**
 * 下一帧。优先对齐屏幕，但动画帧若不回调（窗口被当成隐藏、
 * 或桌面投射那一扇不拿焦点），定时器仍然把这一笔交出去。
 * 这样缓冲区不会停在画布的默认 300×150。
 * @param {SpectrumPlan | null | undefined} plan
 * @param {(now: number) => void} onFrame
 * @param {{
 *   requestFrame?: (cb: (now: number) => void) => number,
 *   cancelFrame?: (id: number) => void,
 *   timeout?: (cb: () => void, ms: number) => number,
 *   clearTimer?: (id: number) => void,
 *   now?: () => number,
 *   hidden?: () => boolean,
 * } | null | undefined} [host]
 * @returns {{ cancel: () => void }}
 */
export function scheduleSpectrumFrame(plan, onFrame, host) {
  const h = host || {};
  const { requestFrame, cancelFrame, later, clearLater } = resolveFrameHost(h);
  const nowFn = h.now
    || (() => (typeof performance !== 'undefined' ? performance.now() : Date.now()));
  const hidden = typeof h.hidden === 'function'
    ? !!h.hidden()
    : (typeof document !== 'undefined' && document.visibilityState === 'hidden');
  let raf = 0;
  let timer = 0;
  let settled = false;

  /**
   * @param {number} now
   */
  function finish(now) {
    if (settled) return;
    settled = true;
    const frameId = raf;
    const timerId = timer;
    raf = 0;
    timer = 0;
    if (frameId) cancelFrame(frameId);
    if (timerId) clearLater(timerId);
    onFrame(Number.isFinite(now) ? now : nowFn());
  }

  const api = {
    cancel() {
      settled = true;
      if (raf) cancelFrame(raf);
      if (timer) clearLater(timer);
      raf = 0;
      timer = 0;
    },
  };

  const cheap = !!(plan && plan.tier === 'cheap');
  if (hidden || cheap) {
    const ms = cheap ? Math.max(16, Number(plan && plan.frameMs) || 200) : 200;
    timer = later(() => finish(nowFn()), ms);
    return api;
  }
  raf = requestFrame((now) => finish(now));
  timer = later(() => finish(nowFn()), 48);
  return api;
}

/**
 * 桌面窗自己的循环。柱来自上一帧抽样，不在这扇窗里读音频。
 * @param {HTMLCanvasElement | null | undefined} canvas
 * @param {{
 *   requestFrame?: (cb: (now: number) => void) => number,
 *   cancelFrame?: (id: number) => void,
 *   timeout?: (cb: () => void, ms: number) => number,
 *   clearTimer?: (id: number) => void,
 * } | null | undefined} [host]
 * @returns {{ apply: (data: { spectrumAtmosphere?: boolean, stage?: boolean, playing?: boolean, spectrum?: number[] } | null | undefined) => SpectrumPlan, destroy: () => void }}
 */
export function mountDesktopSpectrum(canvas, host) {
  let frameState = foldSpectrumFrame(null, null);
  /** @type {number[]} */
  let shown = [];
  let last = -1;

  const loop = createFrameLoop(host, (now) => {
    if (!frameState.plan.visible) return null;
    if (shouldPaintSpectrum(last, now, frameState.plan)) {
      last = now;
      shown = followBands(shown, frameState.bands, frameState.plan.animate ? 0.42 : 1);
      paintSpectrumCanvas(canvas, shown);
    }
    return frameState.plan.tier === 'cheap' ? frameState.plan.frameMs : 0;
  });

  /**
   * @param {{ spectrumAtmosphere?: boolean, stage?: boolean, playing?: boolean, spectrum?: number[] } | null | undefined} data
   * @returns {SpectrumPlan}
   */
  function apply(data) {
    frameState = foldSpectrumFrame(frameState, data);
    const plan = frameState.plan;
    if (canvas) {
      canvas.hidden = !plan.visible;
      canvas.setAttribute('data-spectrum-atmosphere', plan.visible ? plan.tier : 'off');
    }
    if (!plan.visible) {
      loop.stop();
      shown = [];
      clearBacking(canvas);
      return plan;
    }
    // 抽样到了就画。动画帧只负责两笔之间的平滑；帧不来也不能停在 300×150。
    shown = followBands(shown, frameState.bands, plan.animate ? 0.42 : 1);
    paintSpectrumCanvas(canvas, shown);
    loop.start();
    return plan;
  }

  return { apply, destroy: () => loop.dispose() };
}
