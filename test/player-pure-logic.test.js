/**
 * player.ts 抽离出的纯逻辑单测（P3-1）
 *
 * 钉住两处从 stores/player.ts 搬进 core/ 的纯函数：
 *   - playerErrors：异常分类（省电暂停 / 良性打断 / 真实失败文案）；
 *   - playQueuePayload：savePlayQueue 载荷白名单与进度夹取。
 * 同时做源码接线钉：player.ts 必须引用 core 实现，不保留第二份判据。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { register } from 'node:module';

// core 模块之间写的是 Vite 的无后缀相对 import（./resumePoint），node --test 不走
// Vite 解析不到；借用仓库既有的扩展名补全钩子，生产模块写法不变。
register(new URL('./esm-ts-resolve.mjs', import.meta.url).href, {
  parentURL: import.meta.url,
});

const {
  errorMessage,
  isPowerSavePause,
  isBenignPlayError,
} = await import('../src/renderer/app/core/playerErrors.ts');
const {
  buildPlayQueuePayload,
  persistedQueueSong,
} = await import('../src/renderer/app/core/playQueuePayload.ts');

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');

test('errorMessage：只认对象上的字符串 message，其余返回空串', () => {
  assert.equal(errorMessage(new Error('boom')), 'boom');
  assert.equal(errorMessage({ message: 'obj msg' }), 'obj msg');
  assert.equal(errorMessage({ message: 123 }), '', '非字符串 message 不采用');
  assert.equal(errorMessage('plain string'), '');
  assert.equal(errorMessage(null), '');
  assert.equal(errorMessage(undefined), '');
  assert.equal(errorMessage({}), '');
  assert.equal(errorMessage({ message: '' }), '');
});

test('isPowerSavePause：只命中后台省电暂停文案（大小写不敏感）', () => {
  assert.equal(isPowerSavePause(new Error('background media was paused to save power')), true);
  assert.equal(isPowerSavePause({ message: 'PAUSED TO SAVE POWER' }), true);
  assert.equal(isPowerSavePause(new Error('The play() request was interrupted')), false);
  assert.equal(isPowerSavePause(null), false);
  assert.equal(isPowerSavePause({ message: 42 }), false);
});

test('isBenignPlayError：AbortError / play 被打断文案算良性，其他错误算真实失败', () => {
  assert.equal(isBenignPlayError(new DOMException('aborted', 'AbortError')), true);
  assert.equal(isBenignPlayError({ message: 'The play() request was interrupted by a call to pause()' }), true);
  assert.equal(isBenignPlayError({ message: 'interrupted by a call to pause' }), true);
  assert.equal(isBenignPlayError({ message: 'Uncaught AbortError' }), true);

  assert.equal(isBenignPlayError(new DOMException('bad', 'NotSupportedError')), false);
  assert.equal(isBenignPlayError(new Error('network failed')), false);
  assert.equal(isBenignPlayError(new Error('')), false);
  assert.equal(isBenignPlayError(null), false);
  assert.equal(isBenignPlayError(undefined), false);
});

function mkSong(extra = {}) {
  return {
    id: 's1', source: 'qq', title: '歌', artist: '人', album: '碟',
    cover: 'http://cover', duration: 200000, lossless: false,
    ...extra,
  };
}

test('persistedQueueSong：只带白名单字段，未知字段不落盘', () => {
  const song = mkSong({
    url: 'http://secret', pay: 1, bitrate: 320000, quality: 'hq',
    filePath: 'C:/Music/a.mp3',
  });
  const out = persistedQueueSong(song);
  assert.deepEqual(Object.keys(out).sort(),
    ['album', 'artist', 'cover', 'duration', 'filePath', 'id', 'source', 'title']);
  assert.equal(out.filePath, 'C:/Music/a.mp3');
  assert.equal('url' in out || 'pay' in out || 'quality' in out, false);
  assert.equal(song.url, 'http://secret', '不得修改入参 song');

  const noPath = persistedQueueSong(mkSong({ filePath: '' }));
  assert.equal('filePath' in noPath, false, '空 filePath 不写入');
  const noPath2 = persistedQueueSong(mkSong());
  assert.equal('filePath' in noPath2, false);
});

test('persistedQueueSong：_altSource 仅在 source/id 都存在时写入并转字符串', () => {
  const ok = persistedQueueSong(mkSong({ _altSource: { source: 'kuwo', id: 123 } }));
  assert.deepEqual(ok._altSource, { source: 'kuwo', id: '123' });

  assert.equal('_altSource' in persistedQueueSong(mkSong({ _altSource: { source: 'kuwo' } })), false, '缺 id 不带');
  assert.equal('_altSource' in persistedQueueSong(mkSong({ _altSource: { id: 'x' } })), false, '缺 source 不带');
  assert.equal('_altSource' in persistedQueueSong(mkSong({ _altSource: { source: null, id: 'x' } })), false);
  assert.equal('_altSource' in persistedQueueSong(mkSong({ _altSource: { source: 'kuwo', id: undefined } })), false);
  assert.equal('_altSource' in persistedQueueSong(mkSong({ _altSource: 'kuwo:x' })), false, '非对象不带');
  assert.equal('_altSource' in persistedQueueSong(mkSong({})), false);
});

test('buildPlayQueuePayload：映射队列、保留 playIdx、夹取非法进度', () => {
  const queue = [mkSong({ id: 'a' }), mkSong({ id: 'b', filePath: 'D:/b.flac' })];
  const payload = buildPlayQueuePayload(queue, 1, 42.5);
  assert.equal(payload.playIdx, 1);
  assert.equal(payload.progressSec, 42.5);
  assert.deepEqual(payload.queue.map((s) => s.id), ['a', 'b']);
  assert.equal(payload.queue[1].filePath, 'D:/b.flac');

  assert.equal(buildPlayQueuePayload(queue, 0, -3).progressSec, 0);
  assert.equal(buildPlayQueuePayload(queue, 0, NaN).progressSec, 0);
  assert.equal(buildPlayQueuePayload(queue, 0, Infinity).progressSec, 0);
  assert.equal(buildPlayQueuePayload(queue, 0, '12').progressSec, 12);
  assert.equal(buildPlayQueuePayload(queue, -1, 0).playIdx, -1, 'playIdx 原样透传（由调用方维护语义）');
  assert.equal(payload.queue.length, 2);
  assert.ok(!('url' in payload.queue[0]), '载荷项不带未知字段');
});

test('源码接线钉：player.ts 引用 core 实现，不保留第二份纯逻辑', () => {
  const src = fs.readFileSync(path.join(ROOT, 'src/renderer/app/stores/player.ts'), 'utf8');
  assert.match(src, /from '..\/core\/playerErrors'/);
  assert.match(src, /from '..\/core\/playQueuePayload'/);
  assert.doesNotMatch(src, /function isBenignPlayError\(/);
  assert.doesNotMatch(src, /function isPowerSavePause\(/);
  assert.doesNotMatch(src, /function errorMessage\(/);
  assert.match(src, /buildPlayQueuePayload\(player\.queue, player\.queueIdx, player\.progress\)/);
});
