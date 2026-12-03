/**
 * 冷切歌：当前这首还在出声、下一首还没预热时，
 * 新地址挂到备用元素；play() 成功前不改当前元素的 src，也不改标题。
 */
import assert from 'node:assert/strict';
import { register } from 'node:module';

register(new URL('./esm-ts-resolve.mjs', import.meta.url).href, {
  parentURL: import.meta.url,
});

const RESOLVE_MS = 120;
const audios = [];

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
    if (this._failPlay) {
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

const g = globalThis;
g.window = g;
g.Audio = FakeAudio;

const calls = [];

function delay(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

g.window.__LY_MOCK__ = {
  async getDownloadUrlSmart(song) {
    calls.push({ op: 'url', id: String(song.id), at: Date.now() });
    await delay(song.id === 'slow-latest' ? 360 : RESOLVE_MS);
    if (song.id === 'bad' || String(song.id).startsWith('bad')) return { error: '无版权' };
    return { url: `https://cdn.example/${song.id}.mp3`, source: song.source, id: song.id };
  },
  async proxyPlay(url, _referer, refresh) {
    const id = String(url).split('/').pop().replace('.mp3', '');
    const quality = refresh && refresh.quality ? refresh.quality : '';
    calls.push({ op: 'proxy', id, quality, at: Date.now() });
    await delay(10);
    return { fileUrl: `lanyue-stream://${id}?q=${quality}` };
  },
  async getLyrics() { return { lrc: '' }; },
  async getPref() { return null; },
  async setPref() { return true; },
  async savePlayQueue() { return true; },
  async trayUpdatePlayState() { return null; },
  async syncMiniPlayer() { return null; },
  async syncDesktopLyric() { return null; },
};

function song(id, extra = {}) {
  return { id, source: 'netease', title: '歌曲' + id, artist: '测试', duration: 180000, ...extra };
}

function elOf(id) {
  return audios.find((a) => String(a.src).includes('lanyue-stream://' + id));
}

function audible() {
  return audios.find((a) => a.src && !a.paused && a.muted !== true && a.volume > 0.001) || null;
}

async function waitFor(fn, label) {
  const start = Date.now();
  while (Date.now() - start < 2500) {
    if (fn()) return;
    await delay(5);
  }
  throw new Error('timeout: ' + label);
}

const { player, playFromList, playSong, setQueue } = await import('../src/renderer/app/stores/player.ts');

// —— 成功：单曲队列没有邻居预热，点另一首走冷路径 ——
await playFromList([song('a')], 0);
await waitFor(() => player.current && player.current.id === 'a' && audible() && audible().src.includes('lanyue-stream://a'), '起播 a');
const aEl = elOf('a');
assert.ok(aEl);
const aSrc = aEl.src;
aEl.currentTime = 33;
aEl.emit('timeupdate');
await Promise.resolve();
assert.equal(player.progress, 33);

setQueue([song('a'), song('b')], 0);
const pendingB = playSong(song('b'), { index: 1 });
await delay(30);
assert.equal(aEl.src, aSrc, '取流期间不能改掉正在听的那首的 src');
assert.equal(aEl.paused, false, '取流期间当前这首继续出声');
assert.equal(player.current.id, 'a', '成功前标题留在当前这首');
assert.equal(player.queueIdx, 0, '成功前队列高亮也不提前跳');
assert.equal(player.progress, 33, '成功前进度跟着当前这首');

await pendingB;
await waitFor(() => player.current && player.current.id === 'b' && audible() && audible().src.includes('lanyue-stream://b'), '冷切到 b');
assert.notEqual(audible(), aEl, '出声的应是备用元素');
assert.equal(aEl.paused, true, '切过去后旧元素停掉');
assert.ok(player.loading === false);

// —— 失败：坏链不掐掉正在听的那首 ——
await playFromList([song('c')], 0);
await waitFor(() => player.current && player.current.id === 'c' && audible(), '起播 c');
const cEl = elOf('c');
const cSrc = cEl.src;
cEl.currentTime = 12;
cEl.emit('timeupdate');
await Promise.resolve();

player.error = '';
await playSong(song('bad'), { index: 0 });
await waitFor(() => player.error, '坏链错误');
assert.match(String(player.error), /无版权/);
assert.equal(player.current.id, 'c', '失败后标题仍是当前这首');
assert.equal(cEl.src, cSrc, '失败后当前元素的 src 原样');
assert.equal(cEl.paused, false, '失败后当前这首继续出声');
assert.equal(audible(), cEl);
assert.equal(player.progress, 12, '失败后进度留在当前这首');
assert.equal(player.loading, false);

// —— 等待期间当前曲 ended：不能再往前跳一首 ——
await playFromList([song('d')], 0);
await waitFor(() => player.current && player.current.id === 'd' && audible(), '起播 d');
const dEl = elOf('d');
setQueue([song('d'), song('e'), song('f')], 0);
const pendingE = playSong(song('e'), { index: 1 });
await delay(20);
assert.equal(player.current.id, 'd');
dEl.emit('ended');
await Promise.resolve();
assert.equal(player.current.id, 'd', '冷切等待中 ended 不能推进到下一首');
assert.notEqual(player.current.id, 'f');
await pendingE;
await waitFor(() => player.current && player.current.id === 'e' && audible() && audible().src.includes('lanyue-stream://e'), 'ended 后仍接到 e');
assert.notEqual(player.current.id, 'f', '不能因为 ended 连跳到 f');

// —— 被后一个冷切请求取代时，旧请求不能提前解除新请求的 ended 保护 ——
await playFromList([song('g')], 0);
await waitFor(() => player.current && player.current.id === 'g' && audible(), '起播 g');
const gEl = audible();
setQueue([song('g'), song('old-request'), song('slow-latest'), song('after-latest')], 0);
const oldRequest = playSong(song('old-request'), { index: 1 });
await delay(20);
const latestRequest = playSong(song('slow-latest'), { index: 2 });
await delay(150);
assert.equal(player.current.id, 'g', '新请求等待时标题仍应留在当前曲');
gEl.emit('ended');
await Promise.resolve();
assert.equal(player.current.id, 'g', '旧请求结束不能解除最新冷切请求的 ended 保护');
await Promise.all([oldRequest, latestRequest]);
await waitFor(() => player.current && player.current.id === 'slow-latest' && audible(), '接到最新冷切请求');
assert.notEqual(player.current.id, 'after-latest', '不能因旧请求清除保护而推进到下一首');

console.log('player cold cut runner ok');
