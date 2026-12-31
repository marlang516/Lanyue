/**
 * 生产播放器的无缝播放（gapless）。
 * 假元素 + 假 IPC。列表内自动连播：下一首在曲末提前静音跑起来，
 * 交界点单路交换（旧曲停、新曲响），没有静音缝也不叠音。
 */
import assert from 'node:assert/strict';
import { register } from 'node:module';

register(new URL('./esm-ts-resolve.mjs', import.meta.url).href, {
  parentURL: import.meta.url,
});

const RESOLVE_MS = 40;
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
const clock = { now: 0, manual: true };
g.__LY_CROSSFADE_CLOCK__ = clock;

const session = {
  metadata: null,
  playbackState: 'none',
  setActionHandler() {},
};
g.navigator.mediaSession = session;
g.MediaMetadata = class MediaMetadata {
  constructor(init) {
    this.title = init.title;
    this.artist = init.artist;
    this.album = init.album;
    this.artwork = init.artwork;
  }
};

const calls = [];

function delay(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

g.window.__LY_MOCK__ = {
  async getDownloadUrlSmart(song) {
    calls.push({ op: 'url', id: String(song.id), at: Date.now() });
    await delay(RESOLVE_MS);
    if (song.id === 'bad' || String(song.id).startsWith('bad')) return { error: '无版权' };
    return { url: `https://cdn.example/${song.id}.mp3`, source: song.source, id: song.id };
  },
  async proxyPlay(url, _referer, refresh) {
    const id = String(url).split('/').pop().replace('.mp3', '');
    const quality = refresh && refresh.quality ? refresh.quality : '';
    calls.push({ op: 'proxy', id, quality, at: Date.now() });
    await delay(5);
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

function urlCalls(id) {
  return calls.filter((c) => c.op === 'url' && c.id === id);
}

function elOf(id) {
  return audios.find((a) => String(a.src).includes('lanyue-stream://' + id));
}

function audible() {
  return audios.filter((a) => a.src && !a.paused && a.muted !== true && a.volume > 0.001);
}

function near(actual, expected, label) {
  assert.ok(Math.abs(actual - expected) < 0.02, `${label}: ${actual} !~ ${expected}`);
}

async function waitFor(fn, label) {
  const start = Date.now();
  while (Date.now() - start < 2500) {
    if (fn()) return;
    await delay(5);
  }
  throw new Error('timeout: ' + label);
}

const {
  player, playFromList, playNext, next, togglePlay, setGaplessEnabled, armSleepEndOfTrack, cancelSleepTimer,
} = await import('../src/renderer/app/stores/player.ts');

// —— 1) 顺序播放：曲末静音预热下一首，交界点单路交换 ——
setGaplessEnabled(true);
assert.equal(player.gaplessEnabled, true);
await playFromList([song('a'), song('b'), song('c')], 0);
await waitFor(() => {
  const b = elOf('b');
  return b && b.playCount >= 1 && b.paused && player.current && player.current.id === 'a';
}, '预热 b');
const aEl = elOf('a');
const bEl = elOf('b');
const bUrlCalls = urlCalls('b').length;
const bPlaysBefore = bEl.playCount;
assert.equal(audible().length, 1, '起播时只有 a 出声');

aEl.currentTime = 180 - 0.34;
aEl.emit('timeupdate');
await delay(60);
assert.equal(bEl.paused, true, '还没到预热提前量，下一首保持暂停');
assert.equal(player.current.id, 'a');

await waitFor(() => !bEl.paused && player.current.id === 'a', '临近曲末把下一首静音跑起来');
assert.equal(elOf('a').paused, false, '预热窗口里旧曲还在响');
assert.equal(audible().length, 1, '静音 Preheat 的下一首不算出声');
near(bEl.volume, 0, '预热中的下一首音量为 0');
assert.equal(bEl.playCount, bPlaysBefore + 1, '静音预热只调一次 play');

aEl.currentTime = 180; // 媒体走到曲末（假元素不会自己推进时间）
await waitFor(() => player.current.id === 'b', '交界点交换到下一首');
assert.equal(aEl.paused, true, '旧曲在交界点停住');
assert.equal(aEl.muted, true, '旧曲归零');
assert.equal(bEl.paused, false, '新曲无缝接管');
assert.equal(bEl.muted, false);
near(bEl.volume, player.volume, '新曲是用户音量');
assert.equal(player.playing, true);
assert.equal(audible().length, 1, '任何时候只有一路出声');
assert.equal(urlCalls('b').length, bUrlCalls, '预热好的下一首不再重新取流');

// —— 2) 还没到交换定时器就收到 ended：立刻在交界点交换，不回到硬切 ——
await waitFor(() => elOf('c') && elOf('c').paused && player.current.id === 'b', '预热 c');
const b2 = elOf('b');
const cEl = elOf('c');
const cPlaysBefore = cEl.playCount;
b2.currentTime = 180 - 0.05;
b2.emit('timeupdate');
await Promise.resolve();
assert.equal(cEl.paused, false, '已经进入预热提前量：立刻静音跑起 c');
assert.equal(player.current.id, 'b', '交换前当前曲仍是 b');
cEl.currentTime = 0.04; // 静音预跑走掉了一点开头
// Chromium 自然播完会先 pause（此时 ended=true）再发 ended：pause 不能取消交接。
b2.ended = true;
b2.emit('pause');
assert.equal(player.current.id, 'b', '自然播完的 pause 保留无缝交接');
assert.equal(cEl.paused, false, '下一首仍保持静音预热');
b2.emit('ended');
assert.equal(player.current.id, 'c', 'ended 直接在交界点交换');
assert.equal(b2.paused, true);
assert.equal(cEl.paused, false);
assert.equal(cEl.playCount, cPlaysBefore + 1);
assert.equal(cEl.currentTime, 0, '出声前回到起点：静音预跑不能吃掉下一首的开头');
assert.equal(audible().length, 1);

// —— 3) 列表循环：队尾无缝回绕到队首 ——
player.mode = 'list-loop';
await playFromList([song('f'), song('g')], 1);
await waitFor(() => {
  const f = elOf('f');
  return f && f.playCount >= 1 && f.paused && player.current && player.current.id === 'g';
}, '预热队首 f');
const gEl = elOf('g');
const fEl = elOf('f');
gEl.currentTime = 180 - 0.2;
gEl.emit('timeupdate');
await waitFor(() => !fEl.paused, 'f 开始静音预热');
gEl.currentTime = 180;
await waitFor(() => player.current.id === 'f', '列表循环队尾无缝回绕到 f');
assert.equal(gEl.paused, true);
assert.equal(fEl.paused, false);
assert.equal(audible().length, 1);
player.mode = 'order';

// —— 4) 临近曲末按暂停：排期作废，不会自己换歌 ——
await playFromList([song('h'), song('i')], 0);
await waitFor(() => {
  const i = elOf('i');
  return i && i.playCount >= 1 && i.paused && player.current && player.current.id === 'h';
}, '预热 i');
const hEl = elOf('h');
const iEl = elOf('i');
hEl.currentTime = 180 - 0.3;
hEl.emit('timeupdate');
await delay(30);
togglePlay();
await waitFor(() => hEl.paused && player.playing === false, '暂停 h');
await delay(420);
assert.equal(player.current.id, 'h', '暂停后无缝交接作废');
assert.equal(iEl.paused, true, '下一首不能被悄悄拉起来');
assert.equal(audible().length, 0, '暂停后没有声音');

// —— 5) 关掉无缝播放：曲末不再提前交接，ended 仍照常切歌 ——
setGaplessEnabled(false);
assert.equal(player.gaplessEnabled, false);
await playFromList([song('j'), song('k')], 0);
await waitFor(() => {
  const k = elOf('k');
  return k && k.playCount >= 1 && k.paused && player.current && player.current.id === 'j';
}, '预热 k');
const jEl = elOf('j');
const kEl = elOf('k');
const kShots = kEl.playCount;
jEl.currentTime = 180 - 0.3;
jEl.emit('timeupdate');
await delay(420);
assert.equal(player.current.id, 'j', '关掉后不提前换歌');
assert.equal(kEl.paused, true);
assert.equal(kEl.playCount, kShots, '关掉后不再静音预热');
jEl.emit('ended');
await waitFor(() => player.current.id === 'k' && !kEl.paused, 'ended 硬切到 k');
assert.equal(audible().length, 1, '硬切也只留一路');

// —— 6) 播完当前曲定时：曲末不抢跑，ended 直接停下 ——
setGaplessEnabled(true);
armSleepEndOfTrack();
await playFromList([song('l'), song('m')], 0);
await waitFor(() => {
  const m = elOf('m');
  return m && m.playCount >= 1 && m.paused && player.current && player.current.id === 'l';
}, '预热 m');
const lEl = elOf('l');
const mEl = elOf('m');
lEl.currentTime = 180 - 0.3;
lEl.emit('timeupdate');
await delay(420);
assert.equal(player.current.id, 'l', '「播完当前曲」时不无缝抢跑');
assert.equal(mEl.paused, true);
lEl.emit('ended');
await waitFor(() => player.playing === false, '播完当前曲就停下');
assert.equal(player.current.id, 'l');
cancelSleepTimer(true);

// —— 7) 「下一首播放」在无缝交接落地时被消费，手动下一首不会再跳回同一首 ——
await playFromList([song('u'), song('w')], 0);
await waitFor(() => {
  const w = elOf('w');
  return w && w.playCount >= 1 && w.paused && player.current && player.current.id === 'u';
}, '预热 w');
assert.ok(playNext([song('z')]), '插入下一首 z');
await waitFor(() => {
  const z = elOf('z');
  return z && z.playCount >= 1 && z.paused && player.current && player.current.id === 'u';
}, '预热 z');
const uEl = elOf('u');
const zEl = elOf('z');
uEl.currentTime = 180 - 0.2;
uEl.emit('timeupdate');
await waitFor(() => !zEl.paused, 'z 开始静音预热');
uEl.currentTime = 180;
await waitFor(() => player.current.id === 'z', '无缝接到 z');
next(false);
await waitFor(() => player.current.id === 'w', '下一首 override 已被消费，手动下一首去 w');

// —— 8) 缓冲卡住时不提前交换截尾音，按实时余量重排 ——
await playFromList([song('s1'), song('s2')], 0);
await waitFor(() => {
  const s2 = elOf('s2');
  return s2 && s2.playCount >= 1 && s2.paused && player.current && player.current.id === 's1';
}, '预热 s2');
const s1El = elOf('s1');
const s2El = elOf('s2');
s1El.currentTime = 180 - 0.2;
s1El.emit('timeupdate');
await waitFor(() => !s2El.paused && player.current.id === 's1', 's2 开始静音预热');
s1El.currentTime = 177; // 缓冲卡住，媒体时间没有走到交界点
await delay(240);
assert.equal(player.current.id, 's1', '缓冲卡住不能把尾音截掉去交换');
assert.equal(audible().length, 1, '卡住期间仍只有一路出声');
s1El.currentTime = 180;
s1El.ended = true;
s1El.emit('ended');
assert.equal(player.current.id, 's2', '真正到结尾时才交换');

// —— 9) 撤销「下一首播放」插进来的歌：在飞的无缝交接立刻取消，不激活已移除项 ——
await playFromList([song('p1'), song('p3')], 0);
await waitFor(() => {
  const p3 = elOf('p3');
  return p3 && p3.playCount >= 1 && p3.paused && player.current && player.current.id === 'p1';
}, '预热 p3');
const undoHandle = playNext([song('p2')]);
assert.ok(undoHandle);
await waitFor(() => {
  const p2 = elOf('p2');
  return p2 && p2.playCount >= 1 && p2.paused && player.current && player.current.id === 'p1';
}, '预热 p2');
const p1El = elOf('p1');
const p2El = elOf('p2');
p1El.currentTime = 180 - 0.2;
p1El.emit('timeupdate');
await waitFor(() => !p2El.paused, 'p2 开始静音预热');
assert.equal(undoHandle.undo(), true, '撤销成功');
await delay(240);
assert.equal(player.current.id, 'p1', '撤销后不能激活已移除的 p2');
assert.equal(p2El.paused, true, '被撤销的下一首停回原位');
p1El.emit('ended');
await waitFor(() => player.current.id === 'p3', '撤销后照常接到 p3');

console.log('player gapless runner ok');
