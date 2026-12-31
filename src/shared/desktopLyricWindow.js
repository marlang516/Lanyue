'use strict';
/**
 * 桌面歌词窗的窗口尺寸：宽度固定，高度随版式（单行 / 双行 / 滚动）自适应。
 *
 * 主进程用这份规格调用 setSize，窗口高度就是正文的命中区域：
 * 单行不需要留三行高度，滚动版式多留一行。舞台投桌面另有整屏规格，不读这里。
 */

const DESKTOP_LYRIC_WIDTH = 760;
const DESKTOP_LYRIC_HEIGHTS = Object.freeze({ single: 88, double: 116, scroll: 144 });
const DESKTOP_LYRIC_LAYOUTS = Object.freeze(['single', 'double', 'scroll']);
const DESKTOP_LYRIC_LAYOUT_DEFAULT = 'scroll';

function isDesktopLyricLayout(layout) {
  return typeof layout === 'string' && DESKTOP_LYRIC_LAYOUTS.includes(layout);
}

function desktopLyricHeight(layout) {
  return DESKTOP_LYRIC_HEIGHTS[isDesktopLyricLayout(layout) ? layout : DESKTOP_LYRIC_LAYOUT_DEFAULT];
}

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
