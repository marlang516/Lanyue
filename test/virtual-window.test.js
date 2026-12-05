/**
 * 虚拟列表（core/virtualWindow.ts）与列表键盘导航（core/listKeyboard.ts）的单测。
 *
 * 这两个模块是纯函数：滚动、容器尺寸、按键都只改输入，输出是「该渲染哪一段」
 * 和「该高亮哪一行」。组件只负责把结果落到 DOM，所以这里能直接断言边界。
 *
 * 行高不是估值：LOCAL_ROW / SONG_ROW 是实测值（Electron 里量 .row 的
 * offsetHeight 与相邻行顶边之差），步距 = 行盒 + 行间距。
 */
import test from 'node:test';
import assert from 'node:assert/strict';

const {
  computeWindow,
  computeRowScrollTop,
  LOCAL_ROW,
  SONG_ROW,
  SONG_ROW_COMPACT,
} = await import('../src/renderer/app/core/virtualWindow.ts');

const {
  resolveKeyboardAction,
  tabIndexFor,
} = await import('../src/renderer/app/core/listKeyboard.ts');

const PITCH = SONG_ROW.pitch; // 64

/* ── 行度量 ─────────────────────────────────────────────── */

test('行度量：步距 = 行盒 + 行间距，三套实测值互不相同', () => {
  assert.deepEqual(LOCAL_ROW, { box: 52, gap: 1, pitch: 53 });
  assert.deepEqual(SONG_ROW, { box: 62, gap: 2, pitch: 64 });
  assert.deepEqual(SONG_ROW_COMPACT, { box: 46, gap: 2, pitch: 48 });
  for (const m of [LOCAL_ROW, SONG_ROW, SONG_ROW_COMPACT]) {
    assert.equal(m.pitch, m.box + m.gap, '步距必须等于行盒加行间距');
  }
});

/* ── computeWindow ──────────────────────────────────────── */

test('computeWindow：空列表返回空窗口', () => {
  const w = computeWindow({ scrollTop: 0, viewportHeight: 600, rowHeight: PITCH, total: 0 });
  assert.deepEqual(w, { start: 0, end: 0, offsetTop: 0, totalHeight: 0 });
});

test('computeWindow：视口装得下全部行时整段都渲染', () => {
  const w = computeWindow({ scrollTop: 0, viewportHeight: 600, rowHeight: PITCH, total: 3, overscan: 0 });
  assert.equal(w.start, 0);
  assert.equal(w.end, 3);
  assert.equal(w.offsetTop, 0);
  assert.equal(w.totalHeight, 3 * PITCH);
});

test('computeWindow：滚到列表中部时窗口跟着走，offsetTop 是首行顶边', () => {
  const w = computeWindow({
    scrollTop: 1000, viewportHeight: 640, rowHeight: PITCH, total: 500, overscan: 0,
  });
  assert.equal(w.start, Math.floor(1000 / PITCH));
  assert.equal(w.end, Math.ceil((1000 + 640) / PITCH));
  assert.equal(w.offsetTop, w.start * PITCH);
  assert.equal(w.totalHeight, 500 * PITCH);
});

test('computeWindow：overscan 把窗口向外扩，渲染行数 = 可视行 + 两侧余量', () => {
  const plain = computeWindow({ scrollTop: 640, viewportHeight: 640, rowHeight: PITCH, total: 500, overscan: 0 });
  const padded = computeWindow({ scrollTop: 640, viewportHeight: 640, rowHeight: PITCH, total: 500, overscan: 6 });
  assert.equal(padded.start, plain.start - 6);
  assert.equal(padded.end, plain.end + 6);
  assert.ok(padded.end - padded.start > plain.end - plain.start);
});

test('computeWindow：overscan 为 0 或负数都不越界', () => {
  const zero = computeWindow({ scrollTop: 0, viewportHeight: 640, rowHeight: PITCH, total: 500, overscan: 0 });
  assert.equal(zero.start, 0, '首行之前没有余量可加');
  assert.ok(zero.end <= 500);
  const negative = computeWindow({ scrollTop: 0, viewportHeight: 640, rowHeight: PITCH, total: 500, overscan: -4 });
  assert.equal(negative.start, 0);
  assert.equal(negative.end, zero.end, '负余量按 0 处理');
});

test('computeWindow：scrollTop 越过末尾时夹到最后，不渲染空白', () => {
  const w = computeWindow({
    scrollTop: 999999, viewportHeight: 640, rowHeight: PITCH, total: 100, overscan: 0,
  });
  assert.equal(w.end, 100, '窗口末尾不超过总行数');
  assert.ok(w.start < w.end);
  assert.ok(w.start >= 0);
  assert.equal(w.totalHeight, 100 * PITCH);
});

test('computeWindow：viewport 为 0 时仍返回合法窗口', () => {
  const w = computeWindow({ scrollTop: 0, viewportHeight: 0, rowHeight: PITCH, total: 10, overscan: 0 });
  assert.ok(w.end >= w.start);
  assert.ok(w.end <= 10);
  assert.equal(w.offsetTop, w.start * PITCH);
});

test('computeWindow：rowHeight 非法（0 / NaN / 负数）退回空窗口，不产生 NaN 坐标', () => {
  for (const rowHeight of [0, -10, Number.NaN]) {
    const w = computeWindow({ scrollTop: 100, viewportHeight: 600, rowHeight, total: 100 });
    assert.deepEqual(w, { start: 0, end: 0, offsetTop: 0, totalHeight: 0 });
  }
});

test('computeWindow：scrollTop 落在行中间时首行取整不丢行', () => {
  const w = computeWindow({ scrollTop: PITCH + 10, viewportHeight: 640, rowHeight: PITCH, total: 100, overscan: 0 });
  assert.equal(w.start, 1, '第 1 行已经露出半行，必须渲染');
  assert.equal(w.offsetTop, PITCH);
});

/* ── computeRowScrollTop ────────────────────────────────── */

test('computeRowScrollTop：目标行已在可视区里就不动滚动位置', () => {
  const top = computeRowScrollTop({
    index: 12, rowHeight: PITCH, count: 100, scrollTop: 640, viewportHeight: 640, bodyOffset: 0,
  });
  assert.equal(top, 640);
});

test('computeRowScrollTop：目标行在可视区之上时滚到该行顶边', () => {
  const top = computeRowScrollTop({
    index: 2, rowHeight: PITCH, count: 100, scrollTop: 640, viewportHeight: 640, bodyOffset: 0,
  });
  assert.equal(top, 2 * PITCH);
});

test('computeRowScrollTop：目标行在可视区之下时滚到该行底边', () => {
  const top = computeRowScrollTop({
    index: 40, rowHeight: PITCH, count: 100, scrollTop: 0, viewportHeight: 640, bodyOffset: 0,
  });
  assert.equal(top, 40 * PITCH + PITCH - 640);
});

test('computeRowScrollTop：有表头偏移时按内容坐标算，结果不越界', () => {
  const top = computeRowScrollTop({
    index: 0, rowHeight: PITCH, count: 100, scrollTop: 5000, viewportHeight: 640, bodyOffset: 27,
  });
  assert.equal(top, 27, '首行顶边贴着内容顶部，表头高度让开');
  const max = computeRowScrollTop({
    index: 99, rowHeight: PITCH, count: 100, scrollTop: 0, viewportHeight: 640, bodyOffset: 27,
  });
  assert.equal(max, 27 + 100 * PITCH - 640, '到底时贴着内容末尾，不越过');
});

/* ── 键盘导航 ───────────────────────────────────────────── */

test('键盘导航：还没有高亮时上下键都落到首行', () => {
  assert.deepEqual(resolveKeyboardAction('ArrowDown', { index: -1, count: 10 }), { type: 'move', index: 0 });
  assert.deepEqual(resolveKeyboardAction('ArrowUp', { index: -1, count: 10 }), { type: 'move', index: 0 });
});

test('键盘导航：上下键逐行移动，首尾不越界', () => {
  assert.deepEqual(resolveKeyboardAction('ArrowDown', { index: 3, count: 10 }), { type: 'move', index: 4 });
  assert.deepEqual(resolveKeyboardAction('ArrowUp', { index: 3, count: 10 }), { type: 'move', index: 2 });
  assert.deepEqual(resolveKeyboardAction('ArrowUp', { index: 0, count: 10 }), { type: 'move', index: 0 });
  // 首行（第 0 行）是合法下标：↓ 必须能走下去，Enter 必须能触发。
  // 这两条曾经一起红过 —— 取下标时写了 `Number(x) || -1`，
  // 而 0 是假值，会被当成「没有高亮」。
  assert.deepEqual(resolveKeyboardAction('ArrowDown', { index: 0, count: 10 }), { type: 'move', index: 1 });
  assert.deepEqual(resolveKeyboardAction('Enter', { index: 0, count: 10 }), { type: 'activate', index: 0 });
  assert.deepEqual(resolveKeyboardAction('ArrowDown', { index: 9, count: 10 }), { type: 'move', index: 9 });
});

test('键盘导航：Home / End 跳首尾', () => {
  assert.deepEqual(resolveKeyboardAction('Home', { index: 5, count: 10 }), { type: 'move', index: 0 });
  assert.deepEqual(resolveKeyboardAction('End', { index: 5, count: 10 }), { type: 'move', index: 9 });
});

test('键盘导航：Enter 触发当前行主动作，没有高亮时不动作', () => {
  assert.deepEqual(resolveKeyboardAction('Enter', { index: 4, count: 10 }), { type: 'activate', index: 4 });
  assert.equal(resolveKeyboardAction('Enter', { index: -1, count: 10 }), null);
});

test('键盘导航：Esc 清除高亮，其它键不拦', () => {
  assert.deepEqual(resolveKeyboardAction('Escape', { index: 4, count: 10 }), { type: 'clear', index: -1 });
  assert.equal(resolveKeyboardAction('a', { index: 4, count: 10 }), null);
  assert.equal(resolveKeyboardAction('Tab', { index: 4, count: 10 }), null);
});

test('键盘导航：空列表一律不动作', () => {
  for (const key of ['ArrowDown', 'ArrowUp', 'Home', 'End', 'Enter', 'Escape']) {
    assert.equal(resolveKeyboardAction(key, { index: -1, count: 0 }), null, key + ' 在空列表上不应有动作');
  }
});

test('roving tabindex：同一时刻只有一个行能被 Tab 命中', () => {
  assert.equal(tabIndexFor(3, 3, 10), 0);
  assert.equal(tabIndexFor(2, 3, 10), -1);
  assert.equal(tabIndexFor(9, 3, 10), -1);
  assert.equal(tabIndexFor(0, -1, 10), 0, '没有高亮时第一行兜底，Tab 进得去');
  assert.equal(tabIndexFor(1, -1, 10), -1);
  assert.equal(tabIndexFor(0, 0, 0), -1, '空列表没有可聚焦的行');
});

test('roving tabindex：窗口化后兜底行跟着渲染窗口走', () => {
  // 高亮行被滚出窗口时，兜底行必须是渲染出来的第一行，否则 Tab 进不去表
  assert.equal(tabIndexFor(40, -1, 100, 40), 0);
  assert.equal(tabIndexFor(41, -1, 100, 40), -1);
  assert.equal(tabIndexFor(0, -1, 100, 40), -1, '没渲染的行不给 tabindex');
  assert.equal(tabIndexFor(45, 45, 100, 40), 0, '有高亮时仍然只有高亮行可 Tab');
  // 高亮行恰好是第 0 行时，它才是唯一可 Tab 的行（不是兜底行）
  assert.equal(tabIndexFor(0, 0, 100, 40), 0);
  assert.equal(tabIndexFor(1, 0, 100, 40), -1);
});
