/**
 * 心动模式的纯判据：去重 / 限量 / 瘦身 / 剔除非法项。
 *
 * 「哪些歌能进队列」这条判据只有一份实现（core/heartbeatPick.ts）。
 * 接线层（stores/player.ts）只负责副作用，判据本身在这里逐条钉住 ——
 * 续播接线的失败方式全是「静默不生效」，判据被顺手改写不会有任何报错。
 */
import test from 'node:test';
import assert from 'node:assert/strict';

import {
  heartbeatSongKey,
  slimHeartbeatSong,
  pickHeartbeatSongs,
  queueEndAction,
} from '../src/renderer/app/core/heartbeatPick.ts';

test('统一键是 source:id；缺 id 或缺 source 的歌直接丢', () => {
  assert.equal(heartbeatSongKey({ id: 'a', source: 'netease' }), 'netease:a');
  assert.equal(heartbeatSongKey({ id: 0, source: 'qq' }), 'qq:0');
  assert.equal(heartbeatSongKey({ id: 'x' }), '', '缺 source');
  assert.equal(heartbeatSongKey({ source: 'netease' }), '', '缺 id');
  assert.equal(heartbeatSongKey({ id: 'x', source: '' }), '', 'source 是空串');
  assert.equal(heartbeatSongKey({ id: null, source: 'netease' }), '');
  assert.equal(heartbeatSongKey({ id: undefined, source: 'netease' }), '');
  assert.equal(heartbeatSongKey(null), '');
  assert.equal(heartbeatSongKey(undefined), '');
});

test('瘦身只留契约声明的字段，别的字段一律不带过去', () => {
  const slim = slimHeartbeatSong({
    id: 7,
    source: 'qq',
    title: 't',
    artist: 'a',
    album: 'b',
    cover: 'http://x',
    pay: 1,
    url: 'http://y',
    filePath: 'C:/z',
  });
  assert.deepEqual(Object.keys(slim).sort(), ['album', 'artist', 'id', 'source', 'title']);
  assert.equal(slim.id, 7, 'id 原样带过去（契约声明 any）');
  assert.equal(slim.cover, undefined);
  assert.equal(slimHeartbeatSong({ title: '缺 id' }), null);
  assert.equal(slimHeartbeatSong({ id: '1' }), null, '缺 source 同样不可播放');
  assert.equal(slimHeartbeatSong(null), null);
  assert.equal(slimHeartbeatSong('不是对象'), null);
});

test('瘦身后的可选字段是 undefined 而不是 null（契约把 null 判成类型不符）', () => {
  const slim = slimHeartbeatSong({ id: '1', source: 'netease', title: 12 });
  assert.equal(slim.title, '12', '数字字段统一转字符串');
  assert.equal(slim.artist, undefined);
  assert.equal(slim.album, undefined);
  assert.ok('artist' in slim, '字段仍然在场，只是没有值');
});

test('挑出队列里还没有的歌，保持候选顺序', () => {
  const existing = [
    { id: 'a', source: 'netease' },
    { id: 0, source: 'qq' },
    null,
    { id: 'x' }, // 缺 source
  ];
  const incoming = [
    { id: 'a', source: 'netease' }, // 队列已有
    { id: 0, source: 'qq' },        // 队列已有（0 也要按值判等）
    { id: 'b', source: 'kugou' },
    { id: 'b', source: 'kugou' },   // 候选内重复
    { id: 'no-src' },
    { id: 'c', source: 'kuwo' },
  ];
  const out = pickHeartbeatSongs(existing, incoming, 10);
  assert.deepEqual(out.map(heartbeatSongKey), ['kugou:b', 'kuwo:c']);
  assert.deepEqual(pickHeartbeatSongs([], incoming, 1).map(heartbeatSongKey), ['netease:a']);
  assert.deepEqual(pickHeartbeatSongs([], null), []);
  assert.deepEqual(pickHeartbeatSongs(null, null), []);
});

test('非法候选（缺 id 或缺 source）直接剔除', () => {
  const out = pickHeartbeatSongs(
    [],
    [
      { id: 'x' },
      { source: 'netease' },
      { id: 'y', source: '' },
      { id: 'z', source: 'kuwo' },
    ],
    10,
  );
  assert.deepEqual(out.map(heartbeatSongKey), ['kuwo:z']);
});

test('限量按传入的数截断；非法 limit 退回 30', () => {
  const many = Array.from({ length: 50 }, (_, i) => ({ id: `s${i}`, source: 'netease' }));
  assert.equal(pickHeartbeatSongs([], many, 5).length, 5);
  assert.equal(pickHeartbeatSongs([], many, 2.7).length, 2, '小数截断');
  assert.equal(pickHeartbeatSongs([], many, NaN).length, 30, '非有限值退回默认 30');
  assert.equal(pickHeartbeatSongs([], many, Infinity).length, 30);
  // cap 归零时仍会收下第一首 —— 旧层就是这个行为，判据照搬不改
  assert.equal(pickHeartbeatSongs([], many, 0).length, 1);
  assert.equal(pickHeartbeatSongs([], many, -3).length, 1);
});

test('队尾：心动模式关着只提供一次手动续播，开着才自动续', () => {
  assert.equal(queueEndAction(false), 'offer');
  assert.equal(queueEndAction(true), 'refill');
});
