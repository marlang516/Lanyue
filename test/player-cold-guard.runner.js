/**
 * 冷切保护回归：
 *   1) 冷切还在等新流时，当前曲走进结尾提前量也不能自动交接给下一首（否则用户点的那首被作废）；
 *   2) 窗口在后台时 Chromium 会暂停静音的备用元素（"paused to save power"），
 *      冷切要改成出声再起一次，不能当成正常打断悄悄丢掉。
 * 假元素 + 假 IPC，不触网。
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
    // 模拟后台节能：静音元素的这一次 play() 被浏览器掐掉（只触发一次）。
    if (this.muted && g.__powerSaveOnce) {
      g.__powerSaveOnce = false;
      this.paused = true;
      return Promise.reject(new DOMException(
        'The play() request was interrupted because video-only background media was paused to save power.',
        'AbortError',
      ));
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
g.navigator.mediaSession = { metadata: null, playbackState: 'none', setActionHandler() {} };
g.MediaMetadata = class MediaMetadata {
  constructor(init) { Object.assign(this, init || {}); }
};

function delay(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

const SLOW = new Set(['g', 'v']);

g.window.__LY_MOCK__ = {
  async getDownloadUrlSmart(song) {
    await delay(SLOW.has(String(song.id)) ? 200 : 20);
    return { url: `https://cdn.example/${song.id}.mp3`, source: song.source, id: song.id };
  },
  async proxyPlay(url) {
    const id = String(url).split('/').pop().replace('.mp3', '');
    return { fileUrl: `lanyue-stream://${id}` };
  },
  async getLyrics() { return { lrc: '' }; },
  async getPref() { return null; },
  async setPref() { return true; },
  async savePlayQueue() { return true; },
  async trayUpdatePlayState() { return null; },
  async syncMiniPlayer() { return null; },
  async syncDesktopLyric() { return null; },
};

function song(id) {
  return { id, source: 'netease', title: '歌曲' + id, artist: '测试', duration: 180000 };
}

function elOf(id) {
  return audios.find((a) => String(a.src).includes('lanyue-stream://' + id));
}

function audible() {
  return audios.filter((a) => a.src && !a.paused && a.muted !== true && a.volume > 0.001);
}

async function waitFor(fn, label) {
  const start = Date.now();
  while (Date.now() - start < 3000) {
    if (fn()) return;
    await delay(5);
  }
  throw new Error('timeout: ' + label + (player.error ? `（player.error=${player.error}）` : ''));
}

const { player, playFromList, playSong, setSingleSourceHandoff } = await import('../src/renderer/app/stores/player.ts');

// —— 1) 冷切等待期间不自动交接 ——
setSingleSourceHandoff(true);
const list1 = ['a', 'b', 'c', 'd', 'e', 'f', 'g'].map(song);
await playFromList(list1, 0);
await waitFor(() => {
  const b = elOf('b');
  return b && b.playCount >= 1 && b.paused && player.current && player.current.id === 'a' && audible().length === 1;
}, '起播 a 并预热 b');

const cutG = playSong(list1[6], { index: 6 });
await delay(40);
assert.equal(player.current.id, 'a', '冷切还没落地，标题留在 a');
elOf('a').currentTime = 179.2;
elOf('a').emit('timeupdate');
await Promise.resolve();
assert.equal(player.current.id, 'a', '冷切等新流时不能自动交接给下一首');
assert.equal(elOf('b').paused, true, '预热的 b 不能被交接拉起来');
await cutG;
await waitFor(() => player.current && player.current.id === 'g' && audible().length === 1, '冷切落到 g');
assert.ok(String(audible()[0].src).includes('lanyue-stream://g'), '出声的是用户点的 g');
assert.equal(player.error, '');

// —— 2) 后台节能暂停静音备用元素：出声再起一次 ——
const list2 = ['p', 'q', 'r', 's', 't', 'u', 'v'].map(song);
await playFromList(list2, 0);
await waitFor(() => {
  const q = elOf('q');
  return q && q.paused && q.playCount >= 1 && player.current && player.current.id === 'p' && audible().length === 1;
}, '起播 p 并预热 q');
g.__powerSaveOnce = true;
await playSong(list2[6], { index: 6 });
assert.equal(g.__powerSaveOnce, false, '节能暂停确实被触发过');
await waitFor(() => player.current && player.current.id === 'v' && audible().length === 1, '节能暂停后仍切到 v');
assert.ok(String(audible()[0].src).includes('lanyue-stream://v'), '出声的是 v');
assert.equal(elOf('v').muted, false);
assert.equal(player.playing, true);
assert.equal(player.error, '');

console.log('player cold guard runner ok');
process.exit(0);
