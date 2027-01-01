/**
 * 星尘舞台（沉浸歌词第二种模式）的纯判据与 Canvas 2D 画面。
 *
 * 一层星尘 + 一层封面取色的霓虹辉光，垫在全屏歌词与唱片元素下面。
 * 数据源优先用正在出声的播放槽抄来的频域字节（同舞台频谱那一路），
 * 抄不到时退回播放时钟的慢呼吸，保证面板在没有分析器时也活着。
 *
 * 帧长与 lyricMotion 的 STAGE_FULL_FRAME_MS / STAGE_PROJECTED_FRAME_MS 对齐；
 * 投射到桌面舞台时主窗口改便宜档（星更少、帧更疏）。
 * 暂停或 prefers-reduced-motion 时画面静止：调用方只画一帧，不起逐帧循环。
 */

import { STAGE_FULL_FRAME_MS, STAGE_PROJECTED_FRAME_MS } from './lyricMotion.js';

/** @typedef {[number, number, number]} Rgb */
/** @typedef {{ a: Rgb, b: Rgb }} StarlightPalette */

/** @typedef {object} Star
 * @property {number} x 0..1
 * @property {number} y 0..1
 * @property {number} z 0.35..1 景深（越大越亮越快）
 * @property {number} r 半径（CSS px）
 * @property {number} phase 闪烁相位
 * @property {number} speed 闪烁频率
 * @property {number} drift 横向摆动幅度
 * @property {number} pick 0..1 取哪一支调色
 * @property {number} alpha 基础透明度
 */

/** @typedef {object} Starfield
 * @property {Star[]} stars
 * @property {number} seed
 */

/** @typedef {object} StarlightPlan
 * @property {boolean} visible
 * @property {'off' | 'full' | 'cheap'} tier
 * @property {number} count
 * @property {number} frameMs
 * @property {boolean} animate
 * @property {boolean} playing
 */

export const STARLIGHT_FULL_STARS = 96;
export const STARLIGHT_CHEAP_STARS = 28;

export const DEFAULT_STARLIGHT_PALETTE = Object.freeze({
  a: /** @type {Rgb} */ ([124, 92, 255]),
  b: /** @type {Rgb} */ ([0, 198, 255]),
});

/**
 * 画面计划。enabled = 全屏页已打开且模式为星尘舞台。
 * @param {{
 *   enabled?: boolean,
 *   playing?: boolean,
 *   projecting?: boolean,
 *   reducedMotion?: boolean,
 * } | null | undefined} opts
 * @returns {StarlightPlan}
 */
export function starlightPlan(opts) {
  const o = opts || {};
  if (!o.enabled) {
    return { visible: false, tier: 'off', count: 0, frameMs: 0, animate: false, playing: false };
  }
  const projecting = !!o.projecting;
  return {
    visible: true,
    tier: projecting ? 'cheap' : 'full',
    count: projecting ? STARLIGHT_CHEAP_STARS : STARLIGHT_FULL_STARS,
    frameMs: projecting ? STAGE_PROJECTED_FRAME_MS : STAGE_FULL_FRAME_MS,
    // 暂停与减弱动效都落到静止一帧：星还在，但不动。
    animate: !!o.playing && !o.reducedMotion,
    playing: !!o.playing,
  };
}

/**
 * 确定性星场：同一 seed 每次得到同一片星空。
 * @param {number} count
 * @param {number} [seed]
 * @returns {Starfield}
 */
export function createStarfield(count, seed) {
  const n = Math.max(0, Math.floor(Number(count) || 0));
  let state = Number(seed) >>> 0;
  if (!state) state = 1;
  const rnd = () => {
    state = (Math.imul(1664525, state) + 1013904223) >>> 0;
    return state / 4294967296;
  };
  /** @type {Star[]} */
  const stars = [];
  for (let i = 0; i < n; i++) {
    const z = 0.35 + rnd() * 0.65;
    stars.push({
      x: rnd(),
      y: rnd(),
      z,
      r: 0.45 + z * z * 1.55,
      phase: rnd() * Math.PI * 2,
      speed: 0.6 + rnd() * 1.6,
      drift: (rnd() - 0.5) * 0.5,
      pick: rnd(),
      alpha: 0.28 + z * 0.5,
    });
  }
  return { stars, seed: (Number(seed) >>> 0) || 1 };
}

/**
 * 星尘缓慢上浮并向两侧摆开；能量高时节奏加快。
 * animate 为 false 时原样返回（暂停 / 减弱动效）。
 * @param {Starfield | null | undefined} field
 * @param {number} nowMs
 * @param {number} dtMs
 * @param {number} energy 0..1
 * @param {boolean} [animate]
 * @returns {Starfield | null | undefined}
 */
export function stepStarfield(field, nowMs, dtMs, energy, animate) {
  if (!field || !Array.isArray(field.stars)) return field;
  if (animate === false) return field;
  const dt = Math.max(0, Math.min(Number(dtMs) || 0, 400)) / 1000;
  if (!(dt > 0)) return field;
  const e = clamp01(energy);
  const pace = 0.55 + e * 1.15;
  const t = Number(nowMs) || 0;
  for (let i = 0; i < field.stars.length; i++) {
    const star = field.stars[i];
    if (!star) continue;
    star.y -= (0.006 + star.z * 0.022) * pace * dt;
    star.x += Math.sin(t * 0.0004 + star.phase) * star.drift * dt * 0.02;
    if (star.y < -0.02) {
      star.y += 1.04;
      star.x = ((star.x * 1.37 + 0.13) % 1 + 1) % 1;
    }
    if (star.x < -0.04) star.x += 1.08;
    else if (star.x > 1.04) star.x -= 1.08;
  }
  return field;
}

/**
 * 频段平均能量 0..1。
 * @param {ArrayLike<number> | null | undefined} bands
 * @returns {number}
 */
export function energyFromBands(bands) {
  if (!bands || typeof bands.length !== 'number' || bands.length <= 0) return 0;
  let sum = 0;
  for (let i = 0; i < bands.length; i++) sum += clamp01(bands[i]);
  return clamp01(sum / bands.length);
}

/**
 * 没有频谱可用时的慢呼吸，和封面微尘同一支节拍。
 * @param {{ playing?: boolean, seconds?: number, accent?: number } | null | undefined} input
 * @returns {number}
 */
export function fallbackEnergy(input) {
  const src = input || {};
  if (!src.playing) return 0;
  const seconds = Number(src.seconds);
  const t = Number.isFinite(seconds) ? seconds : 0;
  const pulse = 0.5 + 0.5 * Math.sin((t * Math.PI * 2) / 2.8);
  return clamp01(0.16 + pulse * 0.3 + clamp01(Number(src.accent)) * 0.2);
}

/**
 * @param {unknown} value
 * @returns {number}
 */
function clamp01(value) {
  const n = Number(value);
  if (!Number.isFinite(n) || n <= 0) return 0;
  if (n >= 1) return 1;
  return n;
}

/**
 * @param {number} r @param {number} g @param {number} b
 * @returns {[number, number, number]}
 */
function rgbToHsv(r, g, b) {
  const rn = r / 255;
  const gn = g / 255;
  const bn = b / 255;
  const max = Math.max(rn, gn, bn);
  const min = Math.min(rn, gn, bn);
  const d = max - min;
  let h = 0;
  if (d > 0) {
    if (max === rn) h = ((gn - bn) / d) % 6;
    else if (max === gn) h = (bn - rn) / d + 2;
    else h = (rn - gn) / d + 4;
    h = (h * 60 + 360) % 360;
  }
  return [h, max === 0 ? 0 : d / max, max];
}

/**
 * @param {number} h @param {number} s @param {number} v
 * @returns {[number, number, number]}
 */
function hsvToRgb(h, s, v) {
  const c = v * s;
  const hp = ((h % 360) + 360) % 360 / 60;
  const x = c * (1 - Math.abs((hp % 2) - 1));
  let r = 0;
  let g = 0;
  let b = 0;
  if (hp < 1) { r = c; g = x; }
  else if (hp < 2) { r = x; g = c; }
  else if (hp < 3) { g = c; b = x; }
  else if (hp < 4) { g = x; b = c; }
  else if (hp < 5) { r = x; b = c; }
  else { r = c; b = x; }
  const m = v - c;
  return [
    Math.round((r + m) * 255),
    Math.round((g + m) * 255),
    Math.round((b + m) * 255),
  ];
}

/**
 * 把封面像素里的主色提成霓虹调色：抬饱和、抬明度，颜色暗一点也不至于看不见。
 * 封面太小、纯黑白或读取失败时回落品牌极光紫/电光蓝。
 * @param {ArrayLike<number> | null | undefined} rgba
 * @returns {StarlightPalette}
 */
export function paletteFromPixels(rgba) {
  /** @type {StarlightPalette} */
  const fallback = {
    a: [...DEFAULT_STARLIGHT_PALETTE.a],
    b: [...DEFAULT_STARLIGHT_PALETTE.b],
  };
  if (!rgba || typeof rgba.length !== 'number' || rgba.length < 4) return fallback;
  const BUCKETS = 12;
  /** @type {number[]} */ const weight = new Array(BUCKETS).fill(0);
  /** @type {number[]} */ const accR = new Array(BUCKETS).fill(0);
  /** @type {number[]} */ const accG = new Array(BUCKETS).fill(0);
  /** @type {number[]} */ const accB = new Array(BUCKETS).fill(0);
  for (let i = 0; i + 3 < rgba.length; i += 4) {
    const r = Number(rgba[i]);
    const g = Number(rgba[i + 1]);
    const b = Number(rgba[i + 2]);
    const a = Number(rgba[i + 3]);
    if (!(a >= 128)) continue;
    const max = Math.max(r, g, b);
    const min = Math.min(r, g, b);
    if (max < 30 || min > 238) continue;
    const sat = max - min;
    if (sat < 16) continue;
    const [h] = rgbToHsv(r, g, b);
    const idx = Math.min(BUCKETS - 1, Math.floor((h / 360) * BUCKETS));
    weight[idx] += sat;
    accR[idx] += r * sat;
    accG[idx] += g * sat;
    accB[idx] += b * sat;
  }
  /** @type {{ idx: number, w: number }[]} */
  const ranked = [];
  for (let i = 0; i < BUCKETS; i++) if (weight[i] > 0) ranked.push({ idx: i, w: weight[i] });
  if (!ranked.length) return fallback;
  ranked.sort((x, y) => y.w - x.w);
  const top = ranked[0];
  /** @param {number} idx @returns {Rgb} */
  const neon = (idx) => {
    const r = accR[idx] / weight[idx];
    const g = accG[idx] / weight[idx];
    const b = accB[idx] / weight[idx];
    const [h, s, v] = rgbToHsv(r, g, b);
    return hsvToRgb(h, Math.min(1, Math.max(0.72, s)), Math.max(0.78, Math.min(1, v + 0.12)));
  };
  const a = neon(top.idx);
  // 第二支色：离主色色相至少隔 2 档；没有就与主色错开 48° 生成同族副色。
  const far = ranked.find((it) => {
    const d = Math.abs(it.idx - top.idx);
    return Math.min(d, BUCKETS - d) >= 2;
  });
  let b;
  if (far) b = neon(far.idx);
  else {
    const [h, s, v] = rgbToHsv(a[0], a[1], a[2]);
    b = hsvToRgb(h + 48, s, v);
  }
  return { a, b };
}

/**
 * @param {StarlightPalette | null | undefined} palette
 * @returns {StarlightPalette}
 */
export function normalizePalette(palette) {
  const fallback = /** @type {StarlightPalette} */ ({
    a: [...DEFAULT_STARLIGHT_PALETTE.a],
    b: [...DEFAULT_STARLIGHT_PALETTE.b],
  });
  if (!palette || !Array.isArray(palette.a) || !Array.isArray(palette.b)) return fallback;
  /** @param {unknown} c @returns {Rgb} */
  const sane = (c) => {
    if (!Array.isArray(c) || c.length < 3) return /** @type {Rgb} */ ([...fallback.a]);
    const values = [Number(c[0]), Number(c[1]), Number(c[2])];
    if (!values.every((v) => Number.isFinite(v))) return /** @type {Rgb} */ ([...fallback.a]);
    return /** @type {Rgb} */ (values.map((v) => Math.max(0, Math.min(255, Math.round(v)))));
  };
  return { a: sane(palette.a), b: sane(palette.b) };
}

/**
 * CSS 颜色串，给唱片光晕与歌词外发光用。
 * @param {Rgb} rgb @param {number} [alpha]
 * @returns {string}
 */
export function cssRgb(rgb, alpha) {
  const a = alpha === undefined ? 1 : clamp01(alpha);
  return `rgba(${Math.round(rgb[0])}, ${Math.round(rgb[1])}, ${Math.round(rgb[2])}, ${a.toFixed(3)})`;
}

/**
 * @param {Rgb} rgb @param {number} k
 * @returns {Rgb}
 */
function shade(rgb, k) {
  return [Math.round(rgb[0] * k), Math.round(rgb[1] * k), Math.round(rgb[2] * k)];
}

/**
 * 一帧：清屏 → 两层径向霓虹辉光 → 星尘（深色叠 lighter，浅色柔化压暗）。
 * @param {CanvasRenderingContext2D} ctx
 * @param {Starfield | null | undefined} field
 * @param {number} width
 * @param {number} height
 * @param {{
 *   nowMs?: number,
 *   energy?: number,
 *   palette?: StarlightPalette | null,
 *   dark?: boolean,
 *   animate?: boolean,
 * }} [opts]
 * @returns {number} 这一帧画了几颗星
 */
export function paintStarfield(ctx, field, width, height, opts) {
  const w = Number(width) || 0;
  const h = Number(height) || 0;
  ctx.clearRect(0, 0, w, h);
  if (w <= 0 || h <= 0) return 0;
  const o = opts || {};
  const palette = normalizePalette(o.palette);
  const dark = o.dark !== false;
  const energy = clamp01(o.energy);
  const now = Number(o.nowMs) || 0;
  const animate = o.animate !== false;
  const aColor = dark ? palette.a : shade(palette.a, 0.72);
  const bColor = dark ? palette.b : shade(palette.b, 0.72);
  const alphaScale = dark ? 1 : 0.55;
  const glow = Math.max(w, h);

  ctx.save();
  const nebula = ctx.createRadialGradient(w * 0.5, h * 0.54, 0, w * 0.5, h * 0.54, glow * 0.62);
  nebula.addColorStop(0, cssRgb(aColor, (0.12 + energy * 0.16) * alphaScale));
  nebula.addColorStop(0.55, cssRgb(bColor, (0.045 + energy * 0.06) * alphaScale));
  nebula.addColorStop(1, cssRgb(bColor, 0));
  ctx.fillStyle = nebula;
  ctx.fillRect(0, 0, w, h);
  ctx.restore();

  if (!field || !Array.isArray(field.stars) || !field.stars.length) return 0;

  ctx.save();
  if (dark) ctx.globalCompositeOperation = 'lighter';
  let painted = 0;
  for (let i = 0; i < field.stars.length; i++) {
    const star = field.stars[i];
    if (!star) continue;
    const twinkle = animate
      ? 0.55 + 0.45 * Math.sin((now * 0.001) * star.speed + star.phase)
      : 0.82;
    const alpha = Math.min(0.95, star.alpha * (0.45 + energy * 0.75) * twinkle * alphaScale);
    if (alpha <= 0.01) continue;
    const rgb = star.pick < 0.5 ? aColor : bColor;
    const px = star.x * w;
    const py = star.y * h;
    const radius = star.r * (1 + energy * star.z * 0.9);
    ctx.globalAlpha = alpha;
    ctx.fillStyle = cssRgb(rgb, 1);
    ctx.beginPath();
    ctx.arc(px, py, radius, 0, Math.PI * 2);
    ctx.fill();
    if (star.r > 1.45 && energy > 0.28) {
      const flare = radius * (3.2 + energy * 3.4);
      ctx.globalAlpha = alpha * 0.45;
      ctx.fillRect(px - flare, py - 0.5, flare * 2, 1);
      ctx.fillRect(px - 0.5, py - flare, 1, flare * 2);
    }
    painted += 1;
  }
  ctx.globalAlpha = 1;
  ctx.restore();
  return painted;
}
