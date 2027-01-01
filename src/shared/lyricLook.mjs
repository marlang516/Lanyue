/**
 * 歌词外观（字号 / 字体 / 桌面歌词版式）的共享纯判据。
 *
 * 设置页、全屏歌词页、桌面歌词窗与 outputSync 共用这一份：
 * 越界字号钳到范围内并吸附到 5% 档，未知字体/版式回落到默认值，
 * 不把脏值送进样式表。
 */

export const LYRIC_FONT_SIZE_MIN = 75;
export const LYRIC_FONT_SIZE_MAX = 160;
export const LYRIC_FONT_SIZE_STEP = 5;
export const LYRIC_FONT_SIZE_DEFAULT = 100;

export const LYRIC_FONT_FAMILIES = Object.freeze(['default', 'sans', 'serif', 'kai', 'round']);
export const LYRIC_FONT_FAMILY_DEFAULT = 'default';

export const DESKTOP_LYRIC_LAYOUTS = Object.freeze(['single', 'double', 'scroll']);
export const DESKTOP_LYRIC_LAYOUT_DEFAULT = 'scroll';

/** 全屏沉浸歌词的两种模式：纯歌词 / 星尘舞台。 */
export const IMMERSIVE_LYRIC_MODES = Object.freeze(['lyrics', 'starlight']);
export const IMMERSIVE_LYRIC_MODE_DEFAULT = 'lyrics';

/** 桌面歌词主行基准像素：最终 px = 基准 × 字号百分比。 */
export const DESKTOP_LYRIC_BASE_PX = 28;
export const DESKTOP_LYRIC_FONT_MIN_PX = 16;
export const DESKTOP_LYRIC_FONT_MAX_PX = 52;

/** 字体族 → CSS font-family 栈（只用系统字体，不引入外部依赖）。 */
/** @type {Readonly<Record<string, string>>} */
export const LYRIC_FONT_STACKS = Object.freeze({
  default: "'Segoe UI', 'PingFang SC', 'Microsoft YaHei', sans-serif",
  sans: "'Microsoft YaHei UI', 'PingFang SC', 'HarmonyOS Sans SC', system-ui, sans-serif",
  serif: "'Source Han Serif SC', 'Noto Serif CJK SC', 'Songti SC', 'SimSun', Georgia, serif",
  kai: "'LXGW WenKai', 'KaiTi', 'STKaiti', 'Kaiti SC', serif",
  round: "'YouYuan', 'Yuanti SC', 'Microsoft YaHei UI', 'PingFang SC', sans-serif",
});

/** @param {unknown} value @returns {number} */
export function normalizeLyricFontSize(value) {
  const n = Number(value);
  if (!Number.isFinite(n)) return LYRIC_FONT_SIZE_DEFAULT;
  const snapped = Math.round(n / LYRIC_FONT_SIZE_STEP) * LYRIC_FONT_SIZE_STEP;
  return Math.min(LYRIC_FONT_SIZE_MAX, Math.max(LYRIC_FONT_SIZE_MIN, snapped));
}

/** @param {unknown} value @returns {string} */
export function normalizeLyricFontFamily(value) {
  return typeof value === 'string' && LYRIC_FONT_FAMILIES.includes(value)
    ? value
    : LYRIC_FONT_FAMILY_DEFAULT;
}

/** @param {unknown} value @returns {string} */
export function normalizeDesktopLyricLayout(value) {
  return typeof value === 'string' && DESKTOP_LYRIC_LAYOUTS.includes(value)
    ? value
    : DESKTOP_LYRIC_LAYOUT_DEFAULT;
}

/** @param {unknown} value @returns {string} */
export function normalizeImmersiveLyricMode(value) {
  return typeof value === 'string' && IMMERSIVE_LYRIC_MODES.includes(value)
    ? value
    : IMMERSIVE_LYRIC_MODE_DEFAULT;
}

/** @param {unknown} family @returns {string} */
export function lyricFontStack(family) {
  const id = normalizeLyricFontFamily(family);
  return LYRIC_FONT_STACKS[id] || LYRIC_FONT_STACKS[LYRIC_FONT_FAMILY_DEFAULT];
}

/**
 * 字号百分比 → 桌面歌词主行像素（钳在控制条 A-/A+ 的范围内）。
 * @param {unknown} fontSize @returns {number}
 */
export function desktopLyricFontPx(fontSize) {
  const px = Math.round((DESKTOP_LYRIC_BASE_PX * normalizeLyricFontSize(fontSize)) / 100);
  return Math.min(DESKTOP_LYRIC_FONT_MAX_PX, Math.max(DESKTOP_LYRIC_FONT_MIN_PX, px));
}

/**
 * 桌面歌词 A-/A+ 一次挪一档（5%）。
 * @param {unknown} current @param {unknown} direction @returns {number}
 */
export function stepLyricFontSize(current, direction) {
  const delta = direction === 'down' ? -LYRIC_FONT_SIZE_STEP : LYRIC_FONT_SIZE_STEP;
  return normalizeLyricFontSize(normalizeLyricFontSize(current) + delta);
}
