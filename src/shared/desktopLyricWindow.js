'use strict';
/**
 * 桌面歌词窗的窗口尺寸：宽度固定，高度随版式（单行 / 双行 / 滚动）自适应。
 *
 * 主进程用这份规格调用 setSize，窗口高度就是正文的命中区域：
 * 单行不需要留三行高度，滚动版式多留一行。舞台投桌面另有整屏规格，不读这里。
 */

const DESKTOP_LYRIC_WIDTH = 760;
/** @type {Readonly<Record<string, number>>} */
const DESKTOP_LYRIC_HEIGHTS = Object.freeze({ single: 88, double: 116, scroll: 144 });
const DESKTOP_LYRIC_LAYOUTS = Object.freeze(['single', 'double', 'scroll']);
const DESKTOP_LYRIC_LAYOUT_DEFAULT = 'scroll';

/** @param {unknown} layout @returns {boolean} */
function isDesktopLyricLayout(layout) {
  return typeof layout === 'string' && DESKTOP_LYRIC_LAYOUTS.includes(layout);
}

/** @param {unknown} layout @returns {number} */
function desktopLyricHeight(layout) {
  const key = isDesktopLyricLayout(layout) ? String(layout) : DESKTOP_LYRIC_LAYOUT_DEFAULT;
  return DESKTOP_LYRIC_HEIGHTS[key] || DESKTOP_LYRIC_HEIGHTS[DESKTOP_LYRIC_LAYOUT_DEFAULT];
}

/** @param {unknown} layout @returns {{ width: number, height: number }} */
function desktopLyricSize(layout) {
  return { width: DESKTOP_LYRIC_WIDTH, height: desktopLyricHeight(layout) };
}

module.exports = {
  DESKTOP_LYRIC_WIDTH,
  DESKTOP_LYRIC_HEIGHTS,
  DESKTOP_LYRIC_LAYOUTS,
  DESKTOP_LYRIC_LAYOUT_DEFAULT,
  isDesktopLyricLayout,
  desktopLyricHeight,
  desktopLyricSize,
};
