/**
 * 播放队列落盘：防抖里只留最新一份，退出冲刷写盘，重启按这份读回。
 * 不拉起 Electron。userData 指到临时目录。
 */
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const {
  persistPlayQueue,
  flushPlayQueueNow,
  loadPersistedPlayQueue,
  setPlayQueuePort,
} = require('../src/main/playQueue');

function useDir() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ly-pq-'));
  setPlayQueuePort({ app: { getPath() { return dir; } } });
  flushPlayQueueNow();
  return dir;
}

function queueFile(dir) {
  return path.join(dir, 'play-queue.json');
}

function readSaved(dir) {
  return JSON.parse(fs.readFileSync(queueFile(dir), 'utf8'));
}

test('退出冲刷写挂起的最新一份，换源记忆和断点一起落盘', async () => {
  const dir = useDir();
  persistPlayQueue({
    queue: [{ id: '1', source: 'netease', title: '旧' }],
    playIdx: 0,
    progressSec: 1,
  });
  persistPlayQueue({
    queue: [{
      id: '2',
      source: 'qq',
      title: '晴天',
      cover: 'https://img.example/a.jpg',
      _altSource: { source: 'kugou', id: 'k9' },
    }],
    playIdx: 3,
    progressSec: '12.5',
    loopMode: 2,
    isShuffled: 1,
  });
  flushPlayQueueNow();
  const saved = readSaved(dir);
  assert.equal(saved.queue.length, 1);
  assert.equal(saved.queue[0].title, '晴天');
  assert.equal(saved.queue[0].cover, 'https://img.example/a.jpg');
  assert.deepEqual(saved.queue[0]._altSource, { source: 'kugou', id: 'k9' });
  assert.equal(saved.playIdx, 3);
  assert.equal(saved.progressSec, 12.5);
  assert.equal(saved.loopMode, 2);
  assert.equal(saved.isShuffled, true);
  assert.equal(typeof saved.updatedAt, 'number');

  const loaded = await loadPersistedPlayQueue();
  assert.equal(loaded.queue[0].title, '晴天');
  assert.deepEqual(loaded.queue[0]._altSource, { source: 'kugou', id: 'k9' });
  assert.equal(loaded.playIdx, 3);
  assert.equal(loaded.progressSec, 12.5);
  assert.equal(loaded.loopMode, 2);
  assert.equal(loaded.isShuffled, true);
});

test('防抖到点只落最新一份，不会把第一份写出去', async () => {
  const dir = useDir();
  persistPlayQueue({
    queue: [{ id: '1', source: 'netease', title: '旧' }],
    playIdx: 0,
    progressSec: 1,
  });
  await new Promise((resolve) => { setTimeout(resolve, 200); });
  persistPlayQueue({
    queue: [{ id: '2', source: 'qq', title: '新' }],
    playIdx: 0,
    progressSec: 9,
  });
  await new Promise((resolve) => { setTimeout(resolve, 450); });
  const saved = readSaved(dir);
  assert.equal(saved.queue[0].title, '新');
  assert.equal(saved.progressSec, 9);
});

test('data: 封面丢掉，坏行变成空位，超长队列截到 2000', () => {
  const dir = useDir();
  const songs = [];
  for (let i = 0; i < 2001; i += 1) songs.push({ id: String(i), source: 'netease', title: 't' });
  songs[0].cover = 'data:image/png;base64,aaaa';
  persistPlayQueue({ queue: songs, playIdx: 0 });
  flushPlayQueueNow();
  const saved = readSaved(dir);
  assert.equal(saved.queue.length, 2000);
  assert.equal(saved.queue[0].id, '0');
  assert.equal(saved.queue[0].cover, undefined);
  assert.equal(saved.queue[1999].id, '1999');

  persistPlayQueue({
    queue: [
      { id: '1', source: 'netease', title: '晴天', cover: 'data:image/jpeg;base64,xx' },
      5,
      null,
    ],
    playIdx: Number.NaN,
    progressSec: -4,
    loopMode: Number.POSITIVE_INFINITY,
    isShuffled: 0,
  });
  flushPlayQueueNow();
  const repaired = readSaved(dir);
  assert.equal(repaired.queue[0].title, '晴天');
  assert.equal(repaired.queue[0].cover, undefined);
  assert.equal(repaired.queue[1], null);
  assert.equal(repaired.queue[2], null);
  assert.equal(repaired.playIdx, -1);
  assert.equal(repaired.progressSec, 0);
  assert.equal(repaired.loopMode, 0);
  assert.equal(repaired.isShuffled, false);
});

test('队列不是数组、下标不是数，按空队列和 -1 落盘', async () => {
  const dir = useDir();
  persistPlayQueue({ queue: 'nope', playIdx: '1', progressSec: 'abc', loopMode: 'list' });
  flushPlayQueueNow();
  const saved = readSaved(dir);
  assert.deepEqual(saved.queue, []);
  assert.equal(saved.playIdx, -1);
  assert.equal(saved.progressSec, 0);
  assert.equal(saved.loopMode, 0);
  const loaded = await loadPersistedPlayQueue();
  assert.deepEqual(loaded.queue, []);
  assert.equal(loaded.playIdx, -1);
});

test('没有挂起的变更时，冲刷不改已经写好的文件', () => {
  const dir = useDir();
  persistPlayQueue({
    queue: [{ id: '1', source: 'netease', title: '晴天' }],
    playIdx: 0,
    progressSec: 8,
  });
  flushPlayQueueNow();
  const before = fs.readFileSync(queueFile(dir), 'utf8');
  flushPlayQueueNow();
  assert.equal(fs.readFileSync(queueFile(dir), 'utf8'), before);
});

test('文件不存在、空文件、损坏文件都不恢复队列', async () => {
  const missing = useDir();
  assert.equal(await loadPersistedPlayQueue(), null);
  assert.equal(fs.existsSync(queueFile(missing)), false);

  const empty = useDir();
  fs.writeFileSync(queueFile(empty), '   ');
  assert.equal(await loadPersistedPlayQueue(), null);

  const broken = useDir();
  const file = queueFile(broken);
  fs.writeFileSync(file, '{');
  assert.equal(await loadPersistedPlayQueue(), null);
  assert.equal(fs.existsSync(file + '.bak'), true);

  fs.writeFileSync(file, JSON.stringify({ playIdx: 1 }));
  assert.equal(await loadPersistedPlayQueue(), null);
});
