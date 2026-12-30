/**
 * 性质测试：播放队列 / 下载队列 / 下载状态机的核心不变量。
 *
 * 对应历史修复：删掉正在播的歌后指针与声音一致（1.2.0）、拖拽换序下标迁移
 * （FR-F2）、下载完成/失败不会被晚到的进度改回下载中（1.2.0）、队列排序只动
 * pending（queueOrder）。用模型性质替代逐例断言：
 *   P1 removeIndexTransition：删除后指针仍在合法范围，且未删当前曲时仍指着同一首；
 *   P2 shiftQueueIndex：任意换序后，被追踪元素仍由迁移后的下标指到同一对象；
 *   P3 pickNavIndex：所有模式的结果都落在合法下标且满足各自的推进规则；
 *   P4 状态机：任意合法转换序列都留在状态集内，cancelled 吸收，终态不可直接回下载中；
 *   P5 queueMove：只改 pending 之间的顺序，不增删、不改非 pending 的相对顺序。
 */

const test = require('node:test');
const assert = require('node:assert/strict');

const { property, array, integer, pick, tuple } = require('./helpers/property');
const {
  pickNavIndex,
  removeIndexTransition,
  shiftQueueIndex,
} = require('../src/renderer/app/core/queueNav.ts');
const sm = require('../src/main/downloadQueue/statemachine');
const { queueMove } = require('../src/main/queueOrder');

test('性质：删除队列项后指针不越界且（未删当前曲时）仍指向同一首', () => {
  property('removeIndexTransition 模型一致', tuple([
    array(integer(0, 99), { min: 1, max: 7 }),
    integer(-1, 50),
    integer(0, 50),
  ]), ([ids, rawIdx, rawIndex]) => {
    const arr = ids.map((id, i) => ({ id, key: `song-${i}` }));
    const n = arr.length;
    const queueIdx = rawIdx < 0 ? -1 : rawIdx % n;
    const index = rawIndex % n;
    const t = removeIndexTransition({ index, queueIdx, length: n });
    const next = arr.slice();
    next.splice(index, 1);
    if (queueIdx === -1) {
      assert.equal(t.queueIdx, -1, '无当前项时保持 -1');
      assert.equal(t.removedCurrent, false);
      return;
    }
    assert.equal(t.removedCurrent, index === queueIdx);
    if (next.length === 0) {
      assert.equal(t.queueIdx, -1, '删空后指针回 -1');
      return;
    }
    assert.ok(t.queueIdx >= 0 && t.queueIdx < next.length, `指针越界: ${t.queueIdx}/${next.length}`);
    if (!t.removedCurrent) {
      assert.equal(next[t.queueIdx], arr[queueIdx], '未删当前曲时指针应仍指同一对象');
    }
  }, { seed: 20261240, runs: 400 });
});

test('性质：拖拽换序下标迁移与数组实际移动一致', () => {
  property('shiftQueueIndex 模型一致', tuple([
    array(integer(0, 99), { min: 1, max: 7 }),
    integer(0, 50),
    integer(0, 50),
    integer(-1, 50),
  ]), ([ids, rawFrom, rawTo, rawIdx]) => {
    const arr = ids.map((id, i) => ({ id, key: `song-${i}` }));
    const n = arr.length;
    const from = rawFrom % n;
    const to = rawTo % n;
    const idx = rawIdx < 0 ? -1 : rawIdx % n;
    const moved = arr.slice();
    const [item] = moved.splice(from, 1);
    moved.splice(to, 0, item);
    const ni = shiftQueueIndex(idx, from, to);
    if (idx === -1) {
      assert.equal(ni, -1, '无当前项时下标保持 -1');
      return;
    }
    assert.ok(ni >= 0 && ni < n, `迁移后下标越界: ${ni}/${n}`);
    assert.equal(moved[ni], arr[idx], '迁移后下标应仍指同一对象');
  }, { seed: 20261241, runs: 400 });
});

test('性质：上一首/下一首落点在所有模式下合法且符合各自规则', () => {
  const mode = pick(['order', 'list-loop', 'single', 'shuffle']);
  property('pickNavIndex 不变量', tuple([
    array(integer(0, 99), { min: 0, max: 7 }),
    integer(0, 40),
    mode,
    pick([-1, 1]),
  ]), ([ids, rawAnchor, m, dir]) => {
    const n = ids.length;
    if (n === 0) {
      assert.equal(pickNavIndex({ length: 0, anchor: 0, mode: m, dir }), -1);
      return;
    }
    const anchor = rawAnchor % n;
    const i = pickNavIndex({ length: n, anchor, mode: m, dir, random: () => 0.731 });
    assert.ok(i >= 0 && i < n, `落点越界: ${i}/${n}`);
    if (m === 'single') assert.equal(i, anchor, '单曲循环应留在锚点');
    if (m === 'shuffle' && n > 1) assert.notEqual(i, anchor, '随机模式不应抽到当前曲');
    if (m === 'order') assert.equal(i, Math.max(0, Math.min(n - 1, anchor + dir)));
    if (m === 'list-loop') assert.equal(i, (anchor + dir + n) % n);
  }, { seed: 20261242, runs: 400 });
});

test('性质：状态机转换表闭合、终态约束与任意合法序列不越界', () => {
  const all = [...Object.values(sm.STATES), '', 'bogus', 'cancelled'];
  property('状态机转换表不变量', tuple([pick(all), pick(all)]), ([from, to]) => {
    // transition 把缺省/空串 status 视作 pending（任务刚入队时的形态）
    const fromEff = from || 'pending';
    const allowed = sm.canTransition(fromEff, to);
    const song = { status: fromEff };
    if (allowed) {
      sm.transition(song, to, 'prop');
      assert.equal(song.status, to);
    } else {
      assert.throws(() => sm.transition({ status: fromEff }, to, 'prop'), /非法状态转换/);
    }
  }, { seed: 20261243, runs: 200 });

  const targets = pick(Object.values(sm.STATES));
  property('状态机随机游走不变量', array(targets, { min: 1, max: 25 }), (path) => {
    const song = { status: 'pending' };
    for (const to of path) {
      const from = song.status;
      if (from === 'cancelled') {
        assert.equal(sm.canTransition(from, to), false, 'cancelled 必须是吸收态');
        assert.throws(() => sm.transition(song, to));
        continue;
      }
      if (from === 'done' || from === 'error') {
        assert.equal(sm.canTransition(from, 'downloading'), false, '终态不得直接回下载中（晚到进度污染）');
      }
      if (sm.canTransition(from, to)) {
        sm.transitionWithHistory(song, to, 'walk');
        assert.ok(Object.values(sm.STATES).includes(song.status));
      } else {
        assert.throws(() => sm.transition(song, to));
      }
    }
    assert.ok(sm.getTransitionHistory(song).length <= 10, '历史记录应有上限');
  }, { seed: 20261244, runs: 300 });
});

test('性质：队列上下移动只重排 pending 且不丢失条目', () => {
  const status = pick(['pending', 'pending', 'downloading', 'done', 'error']);
  const action = pick(['up', 'down', 'top', 'bogus', '']);
  property('queueMove 不变量', tuple([
    array(status, { min: 0, max: 8 }),
    integer(0, 40),
    action,
    status,
  ]), ([statuses, rawTarget, act, newStatus]) => {
    const list = statuses.map((s, i) => ({ taskId: `t${i}`, status: s }));
    const before = list.slice();
    const target = list.length ? list[rawTarget % list.length] : { taskId: 'missing', status: newStatus };
    const snapshot = list.map((s) => ({ ...s }));
    const changed = queueMove(list, target.taskId, act);
    if (!changed) {
      assert.deepEqual(list, snapshot, '返回 false 时不得改动队列');
      return;
    }
    assert.equal(target.status, 'pending', '只有 pending 可移动');
    assert.ok(['up', 'down', 'top'].includes(act));
    assert.equal(list.length, before.length, '移动不得增删条目');
    const idsBefore = before.map((s) => s.taskId).sort();
    const idsAfter = list.map((s) => s.taskId).sort();
    assert.deepEqual(idsAfter, idsBefore, '条目集合必须守恒');
    const nonPendingBefore = before.filter((s) => s.status !== 'pending').map((s) => s.taskId);
    const nonPendingAfter = list.filter((s) => s.status !== 'pending').map((s) => s.taskId);
    assert.deepEqual(nonPendingAfter, nonPendingBefore, '非 pending 条目的相对顺序不得改变');
  }, { seed: 20261245, runs: 400 });
});
