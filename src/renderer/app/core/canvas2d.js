/**
 * 沉浸视觉几层共用的 2D 画布壳：按版面改缓冲区大小、按 dpr 设好变换、清空。
 *
 * 封面微尘、舞台频谱、星尘舞台的版面都是铺满整块，差别只在 dpr 封顶
 * （微尘/频谱 2，星尘 1.5）与盒子怎么量（频谱会退回父级），量盒子仍归调用方。
 */

/** dpr 封顶。超过之后只是白烧像素。 */
export const MAX_CANVAS_DPR = 2;

/**
 * 版面太小时不画：缓冲区还是默认的 300×150，画上去只会拉花。
 * @param {number} cssW
 * @param {number} cssH
 * @returns {boolean}
 */
function hasDrawableBox(cssW, cssH) {
  return cssW >= 2 && cssH >= 2;
}

/**
 * 把缓冲区调到版面大小（乘 dpr，封顶 maxDpr），返回已经 setTransform 好的 2d 上下文。
 * 盒子不到 2×2、画布拿不到上下文时返回 null。
 * @param {HTMLCanvasElement | null | undefined} canvas
 * @param {number} cssW
 * @param {number} cssH
 * @param {number} [maxDpr]
 * @returns {CanvasRenderingContext2D | null}
 */
export function backingContext(canvas, cssW, cssH, maxDpr) {
  if (!canvas || typeof canvas.getContext !== 'function') return null;
  if (!hasDrawableBox(cssW, cssH)) return null;
  const cap = Number(maxDpr) > 0 ? Number(maxDpr) : MAX_CANVAS_DPR;
  const dpr = Math.min(cap, (typeof window !== 'undefined' && window.devicePixelRatio) || 1);
  const w = Math.floor(cssW * dpr);
  const h = Math.floor(cssH * dpr);
  if (canvas.width !== w) canvas.width = w;
  if (canvas.height !== h) canvas.height = h;
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  return ctx;
}

/**
 * 整块清空（还原成 1:1 变换再清，缓冲区多大清多大）。
 * @param {HTMLCanvasElement | null | undefined} canvas
 */
export function clearBacking(canvas) {
  if (!canvas || typeof canvas.getContext !== 'function') return;
  const ctx = canvas.getContext('2d');
  if (!ctx) return;
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.clearRect(0, 0, canvas.width || 0, canvas.height || 0);
}
