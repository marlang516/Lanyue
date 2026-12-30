/**
 * 下载队列状态机测试
 */

const test = require('node:test');
const assert = require('node:assert');

const {
  STATES,
  TRANSITIONS,
  canTransition,
  transition,
  transitionWithHistory,
  getTransitionHistory,
  getAllowedTransitions,
} = require('../src/main/downloadQueue/statemachine');

// ── 状态定义 ────────────────────────────────────────────

test('STATES: 包含全部 5 个状态', () => {
  assert.strictEqual(STATES.PENDING, 'pending');
  assert.strictEqual(STATES.DOWNLOADING, 'downloading');
  assert.strictEqual(STATES.DONE, 'done');
  assert.strictEqual(STATES.ERROR, 'error');
  assert.strictEqual(STATES.CANCELLED, 'cancelled');
});

test('TRANSITIONS: 每个状态都有转换表', () => {
  for (const state of Object.values(STATES)) {
    assert.ok(Array.isArray(TRANSITIONS[state]), `${state} 应有转换表`);
  }
});

// ── canTransition ───────────────────────────────────────

test('canTransition: pending → downloading 合法', () => {
  assert.strictEqual(canTransition('pending', 'downloading'), true);
});

test('canTransition: pending → error 合法', () => {
  assert.strictEqual(canTransition('pending', 'error'), true);
});

test('canTransition: downloading → done 合法', () => {
  assert.strictEqual(canTransition('downloading', 'done'), true);
});

test('canTransition: downloading → error 合法', () => {
  assert.strictEqual(canTransition('downloading', 'error'), true);
});

test('canTransition: done → pending 合法（重试）', () => {
  assert.strictEqual(canTransition('done', 'pending'), true);
});

test('canTransition: error → pending 合法（重试）', () => {
  assert.strictEqual(canTransition('error', 'pending'), true);
});

test('canTransition: pending → done 非法', () => {
  assert.strictEqual(canTransition('pending', 'done'), false);
});

test('canTransition: downloading → pending 合法（可重试错误）', () => {
  assert.strictEqual(canTransition('downloading', 'pending'), true);
});

test('canTransition: cancelled → 任何状态 非法', () => {
  assert.strictEqual(canTransition('cancelled', 'pending'), false);
  assert.strictEqual(canTransition('cancelled', 'downloading'), false);
  assert.strictEqual(canTransition('cancelled', 'done'), false);
  assert.strictEqual(canTransition('cancelled', 'error'), false);
});

test('canTransition: 未知状态返回 false', () => {
  assert.strictEqual(canTransition('unknown', 'pending'), false);
});

// ── transition ──────────────────────────────────────────

test('transition: 合法转换成功', () => {
  const song = { status: 'pending', id: 'test' };
  transition(song, 'downloading');
  assert.strictEqual(song.status, 'downloading');
});

test('transition: 非法转换抛错', () => {
  const song = { status: 'pending', id: 'test' };
  assert.throws(() => transition(song, 'done'), /非法状态转换/);
});

test('transition: 空对象抛错', () => {
  assert.throws(() => transition(null, 'pending'), /任务对象不能为空/);
});

test('transition: 记录最后转换', () => {
  const song = { status: 'pending', id: 'test' };
  transition(song, 'downloading', '开始下载');
  assert.ok(song._lastTransition);
  assert.strictEqual(song._lastTransition.from, 'pending');
  assert.strictEqual(song._lastTransition.to, 'downloading');
  assert.strictEqual(song._lastTransition.reason, '开始下载');
});

// ── transitionWithHistory ───────────────────────────────

test('transitionWithHistory: 记录转换历史', () => {
  const song = { status: 'pending', id: 'test' };
  transitionWithHistory(song, 'downloading', '开始下载');
  transitionWithHistory(song, 'done', '下载成功');
  const history = getTransitionHistory(song);
  assert.strictEqual(history.length, 2);
  assert.strictEqual(history[0].from, 'pending');
  assert.strictEqual(history[1].to, 'done');
});

test('transitionWithHistory: 历史最多保留 10 条', () => {
  const song = { status: 'pending', id: 'test' };
  for (let i = 0; i < 15; i++) {
    const to = i % 2 === 0 ? 'downloading' : 'pending';
    try { transitionWithHistory(song, to); } catch { /* 交替转换里会撞非法边，忽略即可 */ }
  }
  const history = getTransitionHistory(song);
  assert.ok(history.length <= 10);
});

// ── getAllowedTransitions ───────────────────────────────

test('getAllowedTransitions: pending 有 3 个合法转换', () => {
  const allowed = getAllowedTransitions('pending');
  assert.strictEqual(allowed.length, 3);
  assert.ok(allowed.includes('downloading'));
  assert.ok(allowed.includes('error'));
  assert.ok(allowed.includes('cancelled'));
});

test('getAllowedTransitions: cancelled 没有合法转换', () => {
  const allowed = getAllowedTransitions('cancelled');
  assert.strictEqual(allowed.length, 0);
});

test('getAllowedTransitions: 未知状态返回空数组', () => {
  const allowed = getAllowedTransitions('unknown');
  assert.deepStrictEqual(allowed, []);
});

// ── 取消语义（特征测试：把「cancelled 是静默终态」这个决定钉死）────────

test('取消语义：cancelled 无出边，error 可重试，两者不是同一终态', () => {
  assert.deepStrictEqual(getAllowedTransitions(STATES.CANCELLED), []);
  assert.ok(getAllowedTransitions(STATES.ERROR).includes('pending'));
  assert.strictEqual(canTransition('error', 'pending'), true);
  assert.strictEqual(canTransition('error', 'cancelled'), true);
});

test('取消语义：QUEUE_STATUSES 是四态闭合集，排除静默终态 cancelled', () => {
  const { QUEUE_STATUSES, sanitizeRestoredTask } = require('../src/main/downloadQueue');
  assert.deepStrictEqual([...QUEUE_STATUSES].sort(), ['done', 'downloading', 'error', 'pending'].sort());
  assert.strictEqual(sanitizeRestoredTask({ id: 'a', status: 'error' }).status, 'error',
    '在队列内收尾的取消（error 终态）可恢复');
  assert.strictEqual(sanitizeRestoredTask({ id: 'a', status: 'cancelled' }), null,
    '静默终态 cancelled 不得写入 queue.json 后被恢复');
});

test('取消语义：isTerminalAbsent 就是该判据的唯一来源', () => {
  const { isTerminalAbsent } = require('../src/main/downloadQueue/statemachine');
  assert.strictEqual(isTerminalAbsent('cancelled'), true);
  for (const s of ['pending', 'downloading', 'done', 'error']) {
    assert.strictEqual(isTerminalAbsent(s), false, s + ' 不应是静默终态');
  }
  assert.strictEqual(isTerminalAbsent('unknown'), false, '未知状态不应被当作静默终态');
});
