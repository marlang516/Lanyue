/**
 * core/virtualWindow.ts —— 长列表窗口化计算（纯函数）
 *
 * 本地曲库动辄几千首，全量 v-for 会把 DOM 撑到几千行，滚动直接掉帧。
 * 这里把「该渲染哪一段」拆成纯函数：滚动与容器尺寸只改输入，输出是一段
 * 窗口（start/end），组件照着窗口渲染可视区 + 少量 overscan 的行，
 * 上下两个占位（spacer）撑出总高度。
 *
 * ── 行高只有一个事实来源 ──────────────────────────────────
 * 下面三个 RowMetrics 就是行高的事实来源，组件不再在 CSS 里写行高
 * （改成由本文件的常量经行内 style 下发），CSS 与 JS 不会各说各话。
 * 数字是**实测**的，不是按 CSS 算出来的估值：用 Electron（Chromium）
 * 载入与生产同源的 tokens.css / base.css / 组件样式，量 .row 的
 * offsetHeight 与相邻两行顶边之差，得到：
 *
 *   SongTable(local) 行盒 52px  行距 1px  ⇒ 步距 53px
 *   SongTable        行盒 56px  行距 2px  ⇒ 步距 58px
 *   SongTable compact 行盒 46px 行距 2px  ⇒ 步距 48px
 *
 * 行盒高度由 min-height 决定（内容比它矮），因此换语言、换标题都不会
 * 让行高漂移 —— 窗口按固定步距算，滚动条长度也就稳定。
 */

/** 一行的度量：行盒高 + 行间距 = 相邻两行顶边之差（滚动步距） */
export interface RowMetrics {
  /** 行盒高度（border-box） */
  box: number;
  /** 行间距（原 flex gap） */
  gap: number;
  /** 滚动步距 = box + gap */
  pitch: number;
}

/** 本地曲库表（SongTable local 变体）行度量（实测） */
export const LOCAL_ROW: RowMetrics = { box: 52, gap: 1, pitch: 53 };

/** 通用歌曲表行度量（实测） */
export const SONG_ROW: RowMetrics = { box: 56, gap: 2, pitch: 58 };

/** 通用歌曲表 compact 变体行度量（实测） */
export const SONG_ROW_COMPACT: RowMetrics = { box: 46, gap: 2, pitch: 48 };

/** 可视区上下各多渲染几行，避免快速滚动时露白 */
export const DEFAULT_OVERSCAN = 6;

/** 窗口计算的输入 */
export interface VirtualWindowInput {
  /** 滚动容器当前滚动距离（已扣掉列表内容之前的偏移，见 bodyOffset） */
  scrollTop: number;
  /** 可视区高度（px） */
  viewportHeight: number;
  /** 行步距（相邻两行顶边之差），取 RowMetrics.pitch */
  rowHeight: number;
  /** 总行数 */
  total: number;
  /** 可视区外额外渲染的行数；负数按 0 处理 */
  overscan?: number;
}

/** 窗口计算的输出 */
export interface VirtualWindow {
  /** 首个要渲染的行下标（含） */
  start: number;
  /** 末个要渲染的行下标（不含） */
  end: number;
  /** 首个渲染行相对列表内容顶部的偏移（px） */
  offsetTop: number;
  /** 列表内容总高度（px） */
  totalHeight: number;
}

/**
 * 算出当前该渲染哪一段行。
 *
 * 边界全部收口：total=0、rowHeight 非法、scrollTop 越过末尾、
 * viewport=0、overscan 为 0 或负数，都返回合法窗口（不抛、不越界）。
 */
export function computeWindow(input: VirtualWindowInput): VirtualWindow {
  const total = Math.max(0, Math.floor(Number(input?.total) || 0));
  const rowHeight = Number(input?.rowHeight);
  if (total === 0 || !Number.isFinite(rowHeight) || rowHeight <= 0) {
    return { start: 0, end: 0, offsetTop: 0, totalHeight: 0 };
  }
  const overscan = Math.max(0, Math.floor(Number(input?.overscan) || 0));
  const viewport = Math.max(0, Number(input?.viewportHeight) || 0);
  const totalHeight = total * rowHeight;
  // 滚动距离夹在合法区间内：内容比视口矮时不该有滚动距离
  const maxScroll = Math.max(0, totalHeight - viewport);
  const scrollTop = Math.min(Math.max(0, Number(input?.scrollTop) || 0), maxScroll);

  // 首个露头的行（含半行）与末个露头的行（不含）
  const first = Math.floor(scrollTop / rowHeight);
  const last = Math.ceil((scrollTop + viewport) / rowHeight);
  const start = Math.max(0, first - overscan);
  // viewport=0 时也留一行，不开空窗
  const end = Math.min(total, Math.max(last, first + 1) + overscan);
  return { start, end, offsetTop: start * rowHeight, totalHeight };
}

/**
 * 让第 index 行滚进可视区，算出该有的 scrollTop。
 *
 * 坐标系：scrollTop / viewportHeight 是滚动容器的；bodyOffset 是列表
 * 内容在滚动内容里的起始偏移（表头高度等），列表内容坐标 = 滚动坐标 − bodyOffset。
 */
export interface RowScrollInput {
  /** 目标行下标 */
  index: number;
  /** 行步距 */
  rowHeight: number;
  /** 总行数 */
  count: number;
  /** 滚动容器当前 scrollTop */
  scrollTop: number;
  /** 可视区高度 */
  viewportHeight: number;
  /** 列表内容在滚动内容里的起始偏移 */
  bodyOffset?: number;
}

/**
 * 目标行已经在可视区里就原样返回 scrollTop（不打扰用户）。
 */
export function computeRowScrollTop(input: RowScrollInput): number {
  const rowHeight = Number(input?.rowHeight);
  const count = Math.max(0, Math.floor(Number(input?.count) || 0));
  if (!Number.isFinite(rowHeight) || rowHeight <= 0 || count === 0) {
    return Math.max(0, Number(input?.scrollTop) || 0);
  }
  const index = Math.min(count - 1, Math.max(0, Math.floor(Number(input?.index) || 0)));
  const viewport = Math.max(0, Number(input?.viewportHeight) || 0);
  const bodyOffset = Math.max(0, Number(input?.bodyOffset) || 0);
  const scrollTop = Math.max(0, Number(input?.scrollTop) || 0);

  const rowTop = index * rowHeight;
  const viewTop = scrollTop - bodyOffset;
  const viewBottom = viewTop + viewport;
  let target = scrollTop;
  if (rowTop < viewTop) {
    target = bodyOffset + rowTop;
  } else if (rowTop + rowHeight > viewBottom) {
    target = bodyOffset + rowTop + rowHeight - viewport;
  }
  const maxScroll = Math.max(0, bodyOffset + count * rowHeight - viewport);
  return Math.min(Math.max(0, target), maxScroll);
}
