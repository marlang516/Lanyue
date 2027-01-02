/**
 * 场景电台的队尾续播：队列仍属于电台时，播完最后一首自动续一批并接着播。
 *
 * 假 IPC + 假 audio，不触网：验证 player.next(true)（自动播完）与手动下一首
 * 在队尾都会经 radio.refillRadio 拉下一组关键词的歌，并在队列被换成别的歌时
 * 不再冒充电台续播。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { registerEsmHook } from './helpers/esmHook.mjs';
import { createFakeAudio } from './helpers/fakeAudio.js';

registerEsmHook(import.meta.url);

const g = globalThis;
g.window = g;

const FakeAudio = createFakeAudio({ countPlays: false, resetEndedOnPlay: false, emitEndedFlag: false, loadResetsReady: false });
g.Audio = FakeAudio;

const searchCalls = [];
let searchReply = () => ({ songs: [] });

g.window.musicAPI = {
  async searchMusic(keyword, source, page) {
    searchCalls.push({ keyword, source, page });
    return searchReply(keyword, source, page);
  },
  async getPref() { return null; },
  async setPref() { return true; },
  async savePlayQueue() { return true; },
  async getDownloadUrlSmart(song) {
    return { url: `https://cdn.example/${song.id}.mp3`, source: song.source, id: song.id };
  },
  async proxyPlay() { return { fileUrl: 'lanyue-stream://x' }; },
  async getLyrics() { return { lrc: '' }; },
  async syncDesktopLyric() { return null; },
  async trayUpdatePlayState() { return null; },
  async syncMiniPlayer() { return null; },
};

const { player, next } = await import('../src/renderer/app/stores/player.ts');
const { radio, startRadio, stopRadio } = await import('../src/renderer/app/stores/radio.ts');

function song(id, source = 'netease') {
  return { id, source, title: `歌${id}`, artist: '歌手', duration: 180000 };
}

async function waitFor(fn, label, timeoutMs = 2000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    if (fn()) return;
    await new Promise((r) => setTimeout(r, 5));
  }
  throw new Error('超时：' + label);
}

function reset() {
  stopRadio();
  searchCalls.length = 0;
  searchReply = () => ({ songs: [] });
  Math.random = () => 0;
  player.queue = [];
  player.queueIdx = -1;
  player.current = null;
  player.mode = 'order';
  player.error = '';
  player.playing = false;
}

test('电台队列播完：自动续下一组关键词并接着播', async () => {
  reset();
  searchReply = (kw) => (kw === '助眠'
    ? { songs: [song('r1'), song('r2')] }
    : { songs: [song('r3'), song('r4')] });

  assert.equal(await startRadio('sleep'), true);
  player.queue = radio.songs.map((s) => ({ ...s }));
  player.queueIdx = 1;
  player.current = player.queue[1];

  next(true);

  await waitFor(() => player.queue.length === 4, '电台续上下一批');
  assert.equal(player.queueIdx, 2);
  assert.equal(player.current.id, 'r3');
  assert.equal(searchCalls.at(-1).keyword, '轻音乐');
});

test('顺序模式手动按下一首到队尾：电台同样续播', async () => {
  reset();
  searchReply = (kw) => (kw === '助眠'
    ? { songs: [song('m1'), song('m2')] }
    : { songs: [song('m3')] });

  assert.equal(await startRadio('sleep'), true);
  player.queue = radio.songs.map((s) => ({ ...s }));
  player.queueIdx = 1;
  player.current = player.queue[1];

  next(false);

  await waitFor(() => player.queue.length === 3, '手动到队尾也能续播');
  assert.equal(player.current.id, 'm3');
});

test('队列已被别的歌单替换：电台不再续播', async () => {
  reset();
  searchReply = () => ({ songs: [song('x')] });
  assert.equal(await startRadio('sleep'), true);
  searchCalls.length = 0;

  player.queue = [song('other1')];
  player.queueIdx = 0;
  player.current = player.queue[0];

  next(true);
  await new Promise((r) => setTimeout(r, 30));

  assert.equal(player.queue.length, 1, '不能往无关队列里追加电台歌曲');
  assert.equal(searchCalls.length, 0, '无关队列走空不该再打电台搜索');
});
