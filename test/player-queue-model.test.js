/**
 * stores/player/queue 单测：队列纯数据操作（顺序 / 边界 / 空队列）
 *
 * 抽出的这一段不碰 <audio>、IPC 与响应式状态，直接在 node:test 里跑：
 * 归一、插入位置、撤销计数、指针夹紧、持久化快照编解码。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { registerEsmHook } from './helpers/esmHook.mjs';

registerEsmHook(import.meta.url);

const {
  clampQueueIndex,
  findQueueIndexByKey,
  normalizeQueueSongs,
  playNextInsertIndex,
  playNextUndoCount,
  queueIdxAfterAppend,
  restoreQueueSnapshot,
  serializeQueueForSave,
} = await import('../src/renderer/app/stores/player/queue.ts');

const song = (id, source = 'netease') => ({ id, source, title: `歌${id}`, artist: '歌手', duration: 180 });
const keys = (list) => list.map((s) => `${s.id}:${s.source}`).join(',');

test('normalizeQueueSongs：单首包成列表，数组丢弃不可归一的项，空入参得空列表', () => {
  const one = normalizeQueueSongs(song(1));
  assert.equal(one.length, 1);
  assert.equal(one[0].id, '1');
  assert.equal(one[0].source, 'netease');
  assert.equal(one[0].title, '歌1');

  const many = normalizeQueueSongs([song(1), null, 42, song(2)]);
  assert.equal(keys(many), '1:netease,2:netease');

  assert.deepEqual(normalizeQueueSongs([]), []);
  assert.deepEqual(normalizeQueueSongs(null), []);
  assert.deepEqual(normalizeQueueSongs(undefined), []);
});

test('clampQueueIndex：边界夹紧，空队列按 0 处理', () => {
  assert.equal(clampQueueIndex(2, 5), 2);
  assert.equal(clampQueueIndex(9, 5), 4);
  assert.equal(clampQueueIndex(-1, 5), 0);
  assert.equal(clampQueueIndex(0, 1), 0);
  assert.equal(clampQueueIndex(3, 0), 0);
  assert.equal(clampQueueIndex(0, 0), 0);
});

test('queueIdxAfterAppend：空队列首次追加落到 0，其余指针不动', () => {
  assert.equal(queueIdxAfterAppend(-1, 3), 0);
  assert.equal(queueIdxAfterAppend(4, 2), 4);
  assert.equal(queueIdxAfterAppend(0, 1), 0);
  assert.equal(queueIdxAfterAppend(-1, 0), -1);
});

test('playNextInsertIndex：插到当前项之后，没有当前项则队首', () => {
  assert.equal(playNextInsertIndex(-1), 0);
  assert.equal(playNextInsertIndex(0), 1);
  assert.equal(playNextInsertIndex(4), 5);
});

test('playNextUndoCount：只数从插入点起连续匹配的前缀', () => {
  const queue = normalizeQueueSongs([song('a'), song('b'), song('c'), song('d')]);
  assert.equal(playNextUndoCount(queue, 1, ['b:netease', 'c:netease']), 2);
  assert.equal(playNextUndoCount(queue, 1, ['b:netease', 'd:netease']), 1, '第二项不匹配即停');
  assert.equal(playNextUndoCount(queue, 3, ['d:netease', 'netease:x']), 1, '到队尾即停');
  assert.equal(playNextUndoCount(queue, 0, []), 0);
  assert.equal(playNextUndoCount([], 0, ['a:netease']), 0);
  assert.equal(playNextUndoCount(queue, 9, ['a:netease']), 0);
});

test('findQueueIndexByKey：按 source:id 找，空 key 与空队列都返回 -1', () => {
  const queue = normalizeQueueSongs([song('a'), song('b')]);
  assert.equal(findQueueIndexByKey(queue, 'b:netease'), 1);
  assert.equal(findQueueIndexByKey(queue, 'b:qq'), -1);
  assert.equal(findQueueIndexByKey(queue, ''), -1);
  assert.equal(findQueueIndexByKey([], 'a:netease'), -1);
});

test('serializeQueueForSave：保留字段并跳过缺省可选字段与无效备用源', () => {
  assert.deepEqual(serializeQueueForSave([]), []);

  const list = serializeQueueForSave(normalizeQueueSongs([
    song('a'),
    {
      ...song('b'),
      filePath: 'D:/music/b.flac',
      replayGainTrackDb: 0,
      replayGainAlbumPeak: 0.9,
      _altSource: { source: 'qq', id: 'm1' },
    },
    { ...song('c'), _altSource: { source: 'qq' } },
  ]));

  assert.equal(keys(list), 'a:netease,b:netease,c:netease');
  assert.deepEqual(list[0], {
    id: 'a', source: 'netease', title: '歌a', artist: '歌手', album: '', duration: 180, cover: '',
  });
  assert.equal(list[1].filePath, 'D:/music/b.flac');
  assert.equal(list[1].replayGainTrackDb, 0, '0 是合法增益，不能被当成缺省丢掉');
  assert.equal(list[1].replayGainAlbumPeak, 0.9);
  assert.deepEqual(list[1]._altSource, { source: 'qq', id: 'm1' });
  assert.equal('filePath' in list[2], false);
  assert.equal('_altSource' in list[2], false, '缺 id 的备用源不进快照');
});

test('restoreQueueSnapshot：空快照返回 null；正常恢复保持顺序与指针', () => {
  assert.equal(restoreQueueSnapshot(null), null);
  assert.equal(restoreQueueSnapshot(undefined), null);
  assert.equal(restoreQueueSnapshot({}), null);
  assert.equal(restoreQueueSnapshot({ queue: [] }), null);
  assert.equal(restoreQueueSnapshot({ queue: 'bad' }), null);

  const restored = restoreQueueSnapshot({
    queue: [song('a'), song('b'), song('c')],
    playIdx: 1,
    progressSec: 42,
  });
  assert.equal(keys(restored.queue), 'a:netease,b:netease,c:netease');
  assert.equal(restored.queueIdx, 1);
  assert.equal(restored.current.id, 'b');
});

test('restoreQueueSnapshot：指针越界夹到端点，缺失或非法 playIdx 回落 0', () => {
  const base = [song('a'), song('b'), song('c')];
  assert.equal(restoreQueueSnapshot({ queue: base, playIdx: 99 }).queueIdx, 2);
  assert.equal(restoreQueueSnapshot({ queue: base, playIdx: 99 }).current.id, 'c');
  assert.equal(restoreQueueSnapshot({ queue: base, playIdx: -5 }).queueIdx, 0);
  assert.equal(restoreQueueSnapshot({ queue: base }).queueIdx, 0);
  assert.equal(restoreQueueSnapshot({ queue: base, playIdx: 'x' }).queueIdx, 0);
});

test('restoreQueueSnapshot：脏条目被丢弃；整列不可用时给出空队列且没有当前项', () => {
  const restored = restoreQueueSnapshot({
    queue: [song('a'), null, 'bad', song('b')],
    playIdx: 1,
  });
  assert.equal(keys(restored.queue), 'a:netease,b:netease');
  assert.equal(restored.current.id, 'b', '下标是过滤后队列里的位置');

  const empty = restoreQueueSnapshot({ queue: [null, 7], playIdx: 3 });
  assert.deepEqual(empty.queue, []);
  assert.equal(empty.queueIdx, 0);
  assert.equal(empty.current, null);
});

test('序列化 → 恢复 往返保持队列顺序与当前项', () => {
  const source = normalizeQueueSongs([song('x'), song('y'), song('z')]);
  const snapshot = {
    queue: serializeQueueForSave(source),
    playIdx: 2,
    progressSec: 12,
  };
  const restored = restoreQueueSnapshot(snapshot);
  assert.equal(keys(restored.queue), 'x:netease,y:netease,z:netease');
  assert.equal(restored.queueIdx, 2);
  assert.equal(restored.current.id, 'z');
});
