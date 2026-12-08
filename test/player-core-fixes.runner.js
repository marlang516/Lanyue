/**
 * 播放核心竞态回归：队尾手动下一首、冷切目标被删/拖走、取流中改音质、
 * 连点下一首、换列表失败回滚、换源等待期间 ended、清空输出、歌词预热、换源超时文案。
 */
import assert from 'node:assert/strict';
import { register } from 'node:module';

register(new URL('./esm-ts-resolve.mjs', import.meta.url).href, {
  parentURL: import.meta.url,
});

const audios = [];
const g = globalThis;
const calls = [];
const miniPayloads = [];
const desktopPayloads = [];
const metaLog = [];

class MediaMetadata {
  constructor(init) {
    Object.assign(this, init || {});
  }
}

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

g.MediaMetadata = MediaMetadata;
const nav = g.navigator;
const session = {
  set metadata(value) { metaLog.push(value); },
  get metadata() { return metaLog.length ? metaLog[metaLog.length - 1] : null; },
  set playbackState(_value) {},
  setActionHandler() {},
};
Object.defineProperty(nav, 'mediaSession', {
  configurable: true,
  enumerable: true,
  writable: true,
  value: session,
});
g.window = g;
g.Audio = FakeAudio;

function delay(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function song(id, extra = {}) {
  return { id, source: 'netease', title: '歌曲' + id, artist: '测试', duration: 180000, ...extra };
}

g.window.__LY_MOCK__ = {
  async getDownloadUrlSmart(s, quality, options) {
    const id = String(s.id);
    calls.push({
      id,
      quality: String(quality || ''),
      avoid: options && options.avoidSource ? String(options.avoidSource) : '',
    });
    if (options && options.avoidSource && g.__hangSwitch) return new Promise(() => {});
    const extraWait = options && options.avoidSource ? (g.__switchDelay || 0) : 0;
    await delay((g.__resolveMs || 25) + extraWait);
    if (g.__failIds && g.__failIds.has(id)) return { error: '无版权' };
    if (options && options.avoidSource) {
      if (g.__switchFail) return { error: '无版权' };
      return {
        url: `https://cdn.example/alt-${id}.mp3`,
        source: 'kuwo',
        id,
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
  async getLyrics(...args) {
    if (typeof g.__lyrics === 'function') return g.__lyrics(...args);
    return { lrc: '' };
  },
  async getPref(key) {
    if (key === 'heartbeatEnabled') return g.__heartbeat === true;
    return null;
  },
  async setPref() { return true; },
  async savePlayQueue() { return true; },
  async generateHeartbeat() {
    return g.__heartbeatReply || { ok: false, songs: [] };
  },
  async trayUpdatePlayState() { return null; },
  async syncMiniPlayer(payload) { miniPayloads.push(payload); },
  async syncDesktopLyric(payload) { desktopPayloads.push(payload); },
};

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
  player, playFromList, playSong, setQueue, next, removeFromQueue, reorderQueue,
  clearQueue, setQuality, switchPlaySource, dismissQueueContinue,
} = await import('../src/renderer/app/stores/player.ts');

g.__resolveMs = 30;
g.__failIds = new Set();
g.__heartbeat = false;
g.__heartbeatReply = { ok: false, songs: [] };

// —— A1 手动下一首在队尾不切、不停；播完才续，并且真的停下声音 ——
await playFromList([song('m1'), song('m2')], 1);
await waitFor(() => player.current && player.current.id === 'm2' && audible(), '起播 m2');
const m2 = audible();
const playsBefore = m2.playCount;
next(false);
await delay(60);
assert.equal(player.queueContinueOffer, false, '手动下一首在队尾不该弹出续播');
assert.equal(player.playing, true, '手动下一首在队尾不该把播放态打成暂停');
assert.equal(m2.paused, false, '手动下一首在队尾不该把正在听的停下');
assert.equal(m2.playCount, playsBefore);
assert.equal(player.current.id, 'm2');

m2.emit('ended');
await waitFor(() => player.queueContinueOffer === true, '播完才给出续播');
assert.equal(player.playing, false);
assert.equal(m2.paused, true, '播完停下时元素也要暂停');
assert.equal(player.current.id, 'm2');
dismissQueueContinue();

g.__heartbeat = true;
await playFromList([song('h1'), song('h2')], 1);
await waitFor(() => player.current && player.current.id === 'h2' && audible(), '起播 h2');
const h2 = audible();
h2.emit('ended');
await waitFor(() => player.playing === false, '心动模式没有新歌时应停下');
assert.equal(h2.paused, true, '没有续到歌时不能只改标志、让元素继续响');
assert.equal(player.current.id, 'h2');
assert.equal(player.queue.length, 2);
g.__heartbeat = false;

// —— A4 冷切未完成时再按下一首，要按在飞的那首接着算 ——
g.__resolveMs = 220;
await playFromList([song('n0')], 0);
await waitFor(() => player.current && player.current.id === 'n0' && audible(), '起播 n0');
setQueue([song('n0'), song('n1'), song('n2'), song('n3')], 0);
next();
await delay(20);
assert.equal(player.current.id, 'n0', '第一次下一首还没落地，高亮不跳');
next();
await waitFor(() => player.current && player.current.id === 'n2', '连点应落到 n2');
assert.notEqual(player.current.id, 'n1', '第二次下一首不能还按旧下标再切一次 n1');
assert.equal(player.queue[player.queueIdx].id, 'n2');

// —— A2 冷切目标被删、被拖走，或前面的歌被删掉后下标要重查 ——
g.__resolveMs = 200;
await playFromList([song('a')], 0);
await waitFor(() => player.current && player.current.id === 'a' && audible(), '起播 a');
setQueue([song('a'), song('b'), song('c'), song('d')], 0);
const cutC = playSong(song('c'), { index: 2 });
await delay(25);
assert.equal(player.current.id, 'a');
removeFromQueue(1);
await cutC;
await waitFor(() => player.current && player.current.id === 'c', '删掉前面的歌后仍切到 c');
assert.equal(player.queue[player.queueIdx].id, 'c', '成功后按下标重查，不能写到已经错位的下标');
assert.equal(player.queueIdx, 1);

await playFromList([song('a2')], 0);
await waitFor(() => player.current && player.current.id === 'a2' && audible(), '起播 a2');
const a2El = audible();
setQueue([song('a2'), song('b2'), song('c2')], 0);
const cutB2 = playSong(song('b2'), { index: 1 });
await delay(25);
removeFromQueue(1);
await cutB2;
await delay(40);
assert.equal(player.current.id, 'a2', '删掉冷切目标后标题留在当前曲');
assert.equal(a2El.paused, false, '删掉冷切目标后原来那首继续出声');
assert.equal(audible(), a2El);
assert.notEqual(player.queue.some((row) => row.id === 'b2'), true);

await playFromList([song('a3')], 0);
await waitFor(() => player.current && player.current.id === 'a3' && audible(), '起播 a3');
const a3El = audible();
setQueue([song('a3'), song('b3'), song('c3')], 0);
const cutC3 = playSong(song('c3'), { index: 2 });
await delay(25);
reorderQueue(2, 0);
await cutC3;
await delay(40);
assert.equal(player.current.id, 'a3', '拖走冷切目标应作废这次切换');
assert.equal(a3El.paused, false);
assert.equal(player.queue[0].id, 'c3');
assert.equal(player.queue[player.queueIdx].id, 'a3');

await playFromList([song('a4')], 0);
await waitFor(() => player.current && player.current.id === 'a4' && audible(), '起播 a4');
const a4El = audible();
setQueue([song('a4'), song('b4'), song('c4')], 0);
const cutB4 = playSong(song('b4'), { index: 1 });
await delay(25);
player.queue.splice(1, 1);
await cutB4;
await delay(50);
assert.equal(player.current.id, 'a4', '目标已不在队列里就放弃这次切换');
assert.equal(audible(), a4El, '放弃后丢掉备用元素，原来那首继续出声');
assert.equal(player.queue.some((row) => row.id === 'b4'), false);

// —— A5 换整列要等冷切成功；失败恢复原队列 ——
g.__resolveMs = 180;
g.__failIds = new Set(['bad-list']);
await playFromList([song('stay')], 0);
await waitFor(() => player.current && player.current.id === 'stay' && audible(), '起播 stay');
const stayEl = audible();
const pendingBad = playFromList([song('bad-list'), song('later')], 0);
await delay(30);
assert.equal(player.queue[0].id, 'stay', '冷切成功前不能先换成新队列');
assert.equal(player.queueIdx, 0);
assert.equal(player.current.id, 'stay');
await pendingBad;
await delay(20);
assert.equal(player.current.id, 'stay', '换列表失败标题留在原来那首');
assert.equal(player.queue.length, 1);
assert.equal(player.queue[0].id, 'stay');
assert.equal(player.queueIdx, 0);
assert.equal(audible(), stayEl);
g.__failIds = new Set();

const pendingOk = playFromList([song('p'), song('q')], 1);
await delay(30);
assert.equal(player.current.id, 'stay', '成功前高亮和标题仍是原来那首');
assert.equal(player.queue[0].id, 'stay');
await pendingOk;
await waitFor(() => player.current && player.current.id === 'q', '换列表成功后才提交');
assert.equal(player.queue.length, 2);
assert.equal(player.queueIdx, 1);
assert.equal(player.queue[1].id, 'q');

// —— A3 取流中改音质：出声后进度仍跟着这首 ——
g.__resolveMs = 200;
await playFromList([song('qa')], 0);
await waitFor(() => player.current && player.current.id === 'qa' && audible(), '起播 qa');
setQueue([song('qa'), song('qb'), song('qc')], 0);
const pendingQc = playSong(song('qc'), { index: 2 });
await delay(40);
setQuality('hq', false);
await pendingQc;
await waitFor(() => player.current && player.current.id === 'qc' && audible(), '切到 qc');
const qcEl = audible();
assert.ok(String(qcEl.src).includes('q=hq'), '应按新音质重取，而不是把旧链挂上新键');
assert.ok(calls.some((c) => c.id === 'qc' && c.quality === 'hq'), 'qc 必须用新音质再取一次');
qcEl.currentTime = 22;
qcEl.emit('timeupdate');
assert.equal(player.progress, 22, '换音质后进度时钟不能停住');
setQuality('standard', false);

// —— A6 换源等待期间当前曲 ended：失败停住，成功交给新元素，都不往前跳 ——
g.__resolveMs = 30;
g.__switchDelay = 180;
g.__switchFail = true;
await playFromList([song('sA'), song('sB'), song('sC')], 0);
await waitFor(() => player.current && player.current.id === 'sA' && audible(), '起播 sA');
const sA = audible();
const switching = switchPlaySource();
await delay(30);
sA.emit('ended');
await switching;
await delay(30);
assert.equal(player.current.id, 'sA', '换源失败不能因为 ended 跳到下一首');
assert.notEqual(player.current.id, 'sB');
assert.equal(player.playing, false, '换源失败且已经 ended 就停在当前曲');
assert.equal(sA.paused, true);
assert.equal(audibleAll().some((a) => String(a.src).includes('sB')), false);

g.__switchFail = false;
await playFromList([song('sD'), song('sE')], 0);
await waitFor(() => player.current && player.current.id === 'sD' && audible(), '起播 sD');
const sD = audible();
const switchingOk = switchPlaySource();
await delay(30);
sD.emit('ended');
await switchingOk;
await waitFor(() => audible() && String(audible().src).includes('alt-sD'), '换源成功交给新元素');
assert.equal(player.current.id, 'sD', '成功也不该被 ended 推进到下一首');
assert.notEqual(player.current.id, 'sE');
g.__switchDelay = 0;

// —— A7 清空后迷你窗、桌面歌词、媒体键不再留着上一首 ——
g.__resolveMs = 30;
await playFromList([song('out', {
  title: '晴天',
  artist: '周杰伦',
  album: '叶惠美',
  cover: 'https://img.example/c.jpg',
})], 0);
await waitFor(() => player.current && player.current.id === 'out' && audible(), '起播 out');
const { lyrics } = await import('../src/renderer/app/stores/lyrics.ts');
lyrics.items = [{ t: 1, text: '不该留下' }];
const miniBefore = miniPayloads.length;
const deskBefore = desktopPayloads.length;
clearQueue();
await delay(40);
const clearedMini = miniPayloads.slice(miniBefore).find((p) => p.title === '' && p.cover === '');
assert.ok(clearedMini, '清空后迷你窗要带上空白标题和封面');
const clearedDesk = desktopPayloads.slice(deskBefore).find((p) => Array.isArray(p.lyrics) && p.lyrics.length === 0 && p.title === '');
assert.ok(clearedDesk, '清空后桌面歌词要交空列表，不能继续用上一首');
assert.equal(metaLog[metaLog.length - 1], null, '没有歌时媒体键元数据要清掉');
assert.equal(player.current, null);

// —— A8 预热失败不能盖住已经画出的歌词；正式加载失败仍然上屏 ——
let lyricRound = 0;
g.__lyrics = (id) => {
  if (String(id) !== 'ly1') return { lrc: '' };
  lyricRound += 1;
  if (lyricRound === 1) return delay(180).then(() => ({ error: '预热失败' }));
  return Promise.resolve({ lrc: '[00:01.00]画出来了' });
};
const { prefetchLyrics, loadFor } = await import('../src/renderer/app/stores/lyrics.ts');
const ly = { id: 'ly1', source: 'netease', title: '词', artist: '人' };
const pre = prefetchLyrics(ly);
await delay(15);
await loadFor(ly);
assert.equal(lyrics.items.length, 1);
assert.equal(lyrics.items[0].text, '画出来了');
assert.equal(lyrics.error, '');
await pre;
await delay(40);
assert.equal(lyrics.error, '', '晚到的预热失败不能改正在显示的歌词');
assert.equal(lyrics.items[0].text, '画出来了');

g.__lyrics = () => Promise.resolve({ error: '真的没有' });
await loadFor({ id: 'ly2', source: 'netease', title: '无', artist: '人' });
assert.equal(lyrics.error, '真的没有', '正式加载失败仍然要写到歌词错误');

// —— A9 换源超时先翻译再上屏 ——
g.__resolveMs = 20;
g.__hangSwitch = true;
g.__lyrics = null;
await playFromList([song('hang')], 0);
await waitFor(() => player.current && player.current.id === 'hang' && !player.loading, '起播 hang');
const { setTranslate } = await import('../src/renderer/app/core/translate.ts');
const { _setSwitchDeadlineForTest } = await import('../src/renderer/app/core/playerSourceBadge.ts');
setTranslate((key) => (key === 'toast.noSource' ? '暂时没有音源' : key));
_setSwitchDeadlineForTest(40);
player.error = '';
await switchPlaySource();
assert.equal(player.error, '暂时没有音源', '超时句子要经翻译，不能把中文常量直接写上播放条');
assert.equal(player.loading, false);
assert.equal(player.current.id, 'hang');
assert.equal(player.playSource, 'netease');

console.log('player core fixes runner ok');
process.exit(0);
