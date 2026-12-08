/**
 * 播放核心第 1 批的守卫：
 * - 冷切取流 / play() 还挂着时按暂停，新歌晚到也不能出声，停在原来那首
 * - 删掉正在播的歌、清空队列后，旧声音立刻停，标题不再指着别的歌
 * - 播放中改音质，进度仍跟着正在听的这首
 * - 换源的新源起不来时，原来那路一直在响，徽章不变
 * - 列表循环只剩一首时播完从头再放
 * - 重启续播：出声前进度不先清成 0
 * - 恢复播放成功后清掉旧错误
 */
import assert from 'node:assert/strict';
import { register } from 'node:module';

register(new URL('./esm-ts-resolve.mjs', import.meta.url).href, {
  parentURL: import.meta.url,
});

const audios = [];
const g = globalThis;

class FakeAudio {
  constructor() {
    this.src = '';
    this.currentTime = 0;
    this.duration = 180;
    this.volume = 1;
    this.muted = false;
    this.playbackRate = 1;
    this.paused = true;
    this.ended = false;
    this.preload = '';
    this.readyState = 0;
    this.error = null;
    this.playCount = 0;
    this.listeners = new Map();
    audios.push(this);
  }

  addEventListener(type, fn) {
    const list = this.listeners.get(type) || [];
    list.push(fn);
    this.listeners.set(type, list);
  }

  removeEventListener() {}

  emit(type) {
    if (type === 'ended') this.ended = true;
    for (const fn of this.listeners.get(type) || []) fn();
  }

  play() {
    if (typeof g.__failPlay === 'function' && g.__failPlay(this)) {
      this.paused = true;
      return Promise.reject(new Error('play failed'));
    }
    this.paused = false;
    this.ended = false;
    this.playCount += 1;
    this.readyState = 4;
    queueMicrotask(() => this.emit('play'));
    return Promise.resolve();
  }

  pause() {
    this.paused = true;
    queueMicrotask(() => this.emit('pause'));
  }

  load() {
    this.readyState = this.src ? 2 : 0;
  }

  removeAttribute(name) {
    if (name === 'src') this.src = '';
  }
}

g.window = g;
g.Audio = FakeAudio;

function delay(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function song(id, extra = {}) {
  return { id, source: 'netease', title: '歌曲' + id, artist: '测试', duration: 180000, ...extra };
}

g.window.__LY_MOCK__ = {
  async getDownloadUrlSmart(s, _quality, options) {
    const id = String(s.id);
    await delay(80);
    if (options && options.avoidSource) {
      return {
        url: `https://cdn.example/alt-${id}.mp3`, source: 'kuwo', id,
        matchedSong: { source: 'kuwo', id: `kw-${id}` },
      };
    }
    return { url: `https://cdn.example/${id}.mp3`, source: s.source, id };
  },
  async proxyPlay(url, _referer, refresh) {
    const id = String(url).split('/').pop().replace('.mp3', '');
    const quality = refresh && refresh.quality ? refresh.quality : '';
    await delay(5);
    return { fileUrl: `lanyue-stream://${id}?q=${quality}` };
  },
  async loadPlayQueue() {
    return { queue: [song('resume')], playIdx: 0, progressSec: 42 };
  },
  async getLyrics() { return { lrc: '' }; },
  async getPref() { return null; },
  async setPref() { return true; },
  async savePlayQueue(payload) { g.__savedQueue = payload; return true; },
  async trayUpdatePlayState() { return null; },
  async syncMiniPlayer() { return null; },
  async syncDesktopLyric() { return null; },
};

const stream = (id) => `lanyue-stream://${id}?`;
const audibleAll = () => audios.filter((a) => a.src && !a.paused && a.muted !== true && a.volume > 0.001);
const audible = () => audibleAll()[0] || null;

async function waitFor(fn, label) {
  const start = Date.now();
  while (Date.now() - start < 2500) {
    if (fn()) return;
    await delay(5);
  }
  throw new Error('timeout: ' + label);
}

const {
  player, playFromList, playSong, setQueue, togglePlay, removeFromQueue, clearQueue,
  setQuality, switchPlaySource, restoreQueue, cycleMode,
} = await import('../src/renderer/app/stores/player.ts');

// —— 重启续播：出声前进度不先清成 0，起声后跳到记住的那一秒 ——
await restoreQueue();
assert.equal(player.current.id, 'resume');
assert.equal(player.progress, 42);
const pendingResume = playFromList();
await delay(20);
assert.equal(player.loading, true);
assert.equal(player.progress, 42, '取流期间续播进度不能先清成 0');
await pendingResume;
await waitFor(() => audible() && audible().src.startsWith(stream('resume')), '续播起声');
assert.equal(audible().currentTime, 42);
assert.equal(player.progress, 42);

// —— 冷切还在取流时按暂停：作废这次切歌，停在原来那首，新歌晚到也不出声 ——
await playFromList([song('p1')], 0);
await waitFor(() => player.current && player.current.id === 'p1' && audible() && audible().src.startsWith(stream('p1')), '起播 p1');
const p1El = audible();
setQueue([song('p1'), song('p2')], 0);
const pendingP2 = playSong(song('p2'), { index: 1 });
await delay(20);
assert.equal(player.loading, true);
assert.equal(player.current.id, 'p1');
togglePlay();
assert.equal(player.playing, false, '按暂停后立刻是暂停态');
assert.equal(player.loading, false, '作废的请求不能留着加载态');
await pendingP2;
await delay(60);
assert.equal(player.current.id, 'p1', '暂停作废切歌，标题留在 p1');
assert.equal(player.playing, false);
assert.deepEqual(audibleAll(), [], '暂停后没有任何一路出声');
assert.equal(p1El.paused, true);
togglePlay();
await waitFor(() => audible() === p1El, '再按播放接着放 p1');
assert.equal(player.current.id, 'p1');

// —— 播放中删掉当前曲：旧声音立刻停，接着播原位置的下一首 ——
await playFromList([song('q1'), song('q2'), song('q3')], 0);
await waitFor(() => player.current && player.current.id === 'q1' && audible() && audible().src.startsWith(stream('q1')), '起播 q1');
const q1El = audible();
removeFromQueue(0);
assert.equal(q1El.paused, true, '删掉当前曲后旧声音立刻停');
await waitFor(() => player.current && player.current.id === 'q2' && audible() && audible().src.startsWith(stream('q2')), '接着播 q2');
assert.equal(player.queueIdx, 0);
assert.equal(audibleAll().length, 1, '只剩 q2 一路出声');

// —— 暂停时删掉当前曲：不出声，标题落到下一首；按播放起的是它 ——
togglePlay();
await waitFor(() => !player.playing, '暂停 q2');
removeFromQueue(0);
assert.equal(player.current.id, 'q3');
assert.equal(player.queueIdx, 0);
assert.equal(player.playing, false);
await delay(10);
assert.deepEqual(audibleAll(), [], '暂停态删当前曲不出声');
togglePlay();
await waitFor(() => audible() && audible().src.startsWith(stream('q3')), '按播放起的是 q3，不是旧歌');
assert.equal(player.current.id, 'q3');

// —— 清空队列：声音、标题、进度一起清掉 ——
clearQueue();
assert.equal(player.current, null);
assert.equal(player.playing, false);
assert.equal(player.progress, 0);
await delay(10);
assert.deepEqual(audibleAll(), [], '清空队列后没有声音');

// —— 播放中改音质：进度仍跟着正在听的这首 ——
await playFromList([song('k1')], 0);
await waitFor(() => player.current && player.current.id === 'k1' && audible() && audible().src.startsWith(stream('k1')), '起播 k1');
const k1El = audible();
setQuality('hq', false);
k1El.currentTime = 40;
k1El.emit('timeupdate');
assert.equal(player.progress, 40, '换音质后进度不能停住');
setQuality('standard', false);
k1El.currentTime = 41;
k1El.emit('timeupdate');
assert.equal(player.progress, 41);

// —— 换源：新源起不来时原路一直在响、徽章不变；成功后才停原路、写徽章 ——
await playFromList([song('s1')], 0);
await waitFor(() => player.current && player.current.id === 's1' && audible() && audible().src.startsWith(stream('s1')), '起播 s1');
const s1El = audible();
const badgeBefore = player.playSource;
assert.ok(badgeBefore);
g.__failPlay = (el) => String(el.src).startsWith(stream('alt-s1'));
player.error = '';
await switchPlaySource();
await delay(10);
assert.equal(s1El.paused, false, '新源起不来，原来那路不能被停掉');
assert.deepEqual(audibleAll(), [s1El]);
assert.equal(s1El.src.startsWith(stream('s1')), true, '原来那路的地址不能被换掉');
assert.equal(player.playSource, badgeBefore, '失败不改徽章');
assert.ok(player.error, '失败要给出提示');
assert.equal(player.loading, false);
g.__failPlay = null;
await switchPlaySource();
await waitFor(() => audible() && audible().src.startsWith(stream('alt-s1')), '换源成功后出声的是新源');
assert.equal(s1El.paused, true, '换源成功后原路停掉');
assert.equal(audibleAll().length, 1);
assert.equal(player.playSource, 'kuwo');
assert.equal(player.current.id, 's1');
const altEl = audible();
altEl.currentTime = 20;
altEl.emit('timeupdate');
assert.equal(player.progress, 20, '换源后进度跟着新源');
// 换源记忆要写到队列里那一份，并且马上落盘
assert.deepEqual({ ...player.queue[0]._altSource }, { source: 'kuwo', id: 'kw-s1' }, '队列里那首要记住换上的源');
await waitFor(() => g.__savedQueue && g.__savedQueue.queue[0] && g.__savedQueue.queue[0]._altSource, '换源记忆落盘');
assert.deepEqual(g.__savedQueue.queue[0]._altSource, { source: 'kuwo', id: 'kw-s1' });

// —— 恢复播放成功后清掉旧错误 ——
togglePlay();
await waitFor(() => !player.playing, '暂停 s1');
player.error = '旧错误';
togglePlay();
await waitFor(() => player.error === '' && player.playing, '恢复播放后错误提示清掉');

// —— 列表循环只剩一首：播完从头再放 ——
cycleMode();
assert.equal(player.mode, 'list-loop');
await playFromList([song('loop1')], 0);
await waitFor(() => player.current && player.current.id === 'loop1' && audible() && audible().src.startsWith(stream('loop1')), '起播 loop1');
const loopEl = audible();
const playsBefore = loopEl.playCount;
loopEl.currentTime = 179;
loopEl.emit('ended');
await waitFor(() => loopEl.playCount > playsBefore && !loopEl.paused, '列表循环只剩一首时从头再放');
assert.equal(loopEl.currentTime, 0);
assert.equal(player.current.id, 'loop1');
assert.equal(player.playing, true);

// —— 队尾给出「按红心再续一批」时按播放：走续播，不把最后一首从头重放 ——
togglePlay();
await waitFor(() => !player.playing, '暂停 loop1');
player.queueContinueOffer = true;
const playsAtOffer = loopEl.playCount;
togglePlay();
await delay(60);
assert.equal(loopEl.playCount, playsAtOffer, '有续播提示时按播放不能重放最后一首');
assert.equal(player.playing, false);
player.queueContinueOffer = false;

console.log('player queue pause runner ok');
process.exit(0);
