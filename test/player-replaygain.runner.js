/**
 * ReplayGain 在真实播放链路里的守卫（断言在 test/player-replaygain.test.js）：
 * - 带标签的曲目起播后，WebAudio 增益节点写入换算后的线性增益
 * - 切换模式（单曲/专辑/关）即时改节点值
 * - 无标签的在线歌保持 1（不调整）
 * - 峰值限制生效（防削波）
 * - 与用户音量滑杆互不覆盖（el.volume 仍由音量层写）
 */
import assert from 'node:assert/strict';
import { register } from 'node:module';

register(new URL('./esm-ts-resolve.mjs', import.meta.url).href, {
  parentURL: import.meta.url,
});

const g = globalThis;
const prefsWrites = [];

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
    this.listeners = new Map();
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

/** 每只元素的音频图：gains[0] = EQ preamp，gains[1] = ReplayGain */
const graphGains = new WeakMap();
let currentSourceEl = null;

class FakeAudioContext {
  constructor() {
    this.state = 'running';
    this.destination = { id: 'dest' };
  }

  resume() { return Promise.resolve(); }

  createMediaElementSource(el) {
    currentSourceEl = el;
    if (!graphGains.has(el)) graphGains.set(el, []);
    return { connect() {} };
  }

  createGain() {
    const node = { gain: { value: 1 }, connect() {} };
    if (currentSourceEl) graphGains.get(currentSourceEl).push(node);
    return node;
  }

  createBiquadFilter() {
    return { type: 'peaking', frequency: { value: 0 }, Q: { value: 1 }, gain: { value: 0 }, connect() {} };
  }

  createAnalyser() {
    return { fftSize: 0, frequencyBinCount: 128, smoothingTimeConstant: 0, connect() {}, getByteFrequencyData() {} };
  }
}

g.window = g;
g.Audio = FakeAudio;
g.AudioContext = FakeAudioContext;

const audios = [];
const origPlay = FakeAudio.prototype.play;
FakeAudio.deferMatch = '';
FakeAudio.deferred = null;
FakeAudio.prototype.play = function patchedPlay() {
  if (!audios.includes(this)) audios.push(this);
  if (FakeAudio.deferMatch && String(this.src).includes(FakeAudio.deferMatch)) {
    this.paused = false;
    this.ended = false;
    this.readyState = 4;
    return new Promise((resolve) => {
      FakeAudio.deferred = () => {
        queueMicrotask(() => this.emit('play'));
        resolve();
      };
    });
  }
  return origPlay.call(this);
};

g.window.__LY_MOCK__ = {
  async getDownloadUrlSmart(s, _q, opts) {
    if (opts && opts.avoidSource) {
      return { url: 'https://cdn.example/online.mp3', source: s.source, id: 'online' };
    }
    return { url: `https://cdn.example/${s.id}.mp3`, source: s.source, id: s.id };
  },
  async proxyPlay(url) {
    const id = String(url).split('/').pop().replace('.mp3', '');
    return { fileUrl: `lanyue-stream://${id}?q=` };
  },
  async getLyrics() { return { lrc: '' }; },
  async getPref() { return null; },
  async setPref(key, value) { prefsWrites.push([key, value]); return true; },
  async savePlayQueue() { return true; },
  async trayUpdatePlayState() { return null; },
  async syncMiniPlayer() { return null; },
  async syncDesktopLyric() { return null; },
};

const stream = (id) => `lanyue-stream://${id}?`;
const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
async function waitFor(fn, label) {
  const start = Date.now();
  while (Date.now() - start < 2500) {
    if (fn()) return;
    await delay(5);
  }
  throw new Error('timeout: ' + label);
}
function close(actual, expected, label) {
  assert.ok(Math.abs(actual - expected) < 1e-6, `${label}: 期望 ${expected}，实际 ${actual}`);
}

function song(id, extra = {}) {
  return { id, source: 'netease', title: '歌曲' + id, artist: '测试', duration: 180000, ...extra };
}

const {
  player, playFromList, playSong, switchPlaySource, setReplayGainMode, setVolume, restorePlaybackPrefs,
} = await import('../src/renderer/app/stores/player.ts');

const activeAudio = () => {
  const live = audios.filter((a) => a.src && !a.paused && !a.muted);
  return live[live.length - 1] || null;
};
const trackGainOf = (el) => {
  const list = graphGains.get(el);
  assert.ok(list && list.length >= 2, '应已为该元素建好音频图');
  return list[1].gain.value;
};

// —— 单曲模式：按 track gain 调增益；无标签在线歌保持 1 ——
setReplayGainMode('track');
assert.deepEqual(prefsWrites.at(-1), ['replayGainMode', 'track']);

const tagged = song('rg1', { replayGainTrackDb: -6, replayGainAlbumDb: -3, replayGainTrackPeak: 0.9 });
await playFromList([tagged, song('rg2')], 0);
await waitFor(() => player.current && player.current.id === 'rg1' && activeAudio() && activeAudio().src.startsWith(stream('rg1')), '起播 rg1');
const el1 = activeAudio();
console.log('DBG ' + JSON.stringify(audios.map((a)=>({src:a.src,paused:a.paused,muted:a.muted,hasGraph:!!graphGains.get(a),g: graphGains.get(a)&&graphGains.get(a)[1].gain.value}))));
close(trackGainOf(el1), Math.pow(10, -6 / 20), '单曲模式写入单曲增益');
close(el1.volume, 0.8, '用户音量滑杆不受 ReplayGain 影响');

// 切到专辑：即时改为专辑增益（-3 dB）
setReplayGainMode('album');
close(trackGainOf(el1), Math.pow(10, -3 / 20), '专辑模式即时切换为专辑增益');

// 切回关：增益归 1
setReplayGainMode('off');
assert.equal(trackGainOf(el1), 1, '关掉后增益归 1');

// 智能模式：有 track 用 track
setReplayGainMode('smart');
close(trackGainOf(el1), Math.pow(10, -6 / 20), '智能模式优先单曲增益');

// 音量滑杆与 ReplayGain 叠加：只改 el.volume，增益节点不动
setVolume(0.5);
close(el1.volume, 0.5, '音量滑杆独立生效');
close(trackGainOf(el1), Math.pow(10, -6 / 20), '音量变化不冲掉 ReplayGain 增益');
setVolume(0.8);

// —— 下一首无标签：保持 1 ——
await playFromList([song('rg2')], 0);
await waitFor(() => player.current && player.current.id === 'rg2' && activeAudio() && activeAudio().src.startsWith(stream('rg2')), '起播 rg2');
const el2 = activeAudio();
assert.equal(graphGains.get(el2), undefined, '无标签在线歌无需建增益图（保持原音量）');

// —— 峰值限制：+6 dB（1.995）遇 peak 0.8 → 上限 1/0.8 = 1.25 ——
const hot = song('rg3', { replayGainTrackDb: 6, replayGainTrackPeak: 0.8 });
setReplayGainMode('track');
await playFromList([hot], 0);
await waitFor(() => player.current && player.current.id === 'rg3' && activeAudio() && activeAudio().src.startsWith(stream('rg3')), '起播 rg3');
const el3 = activeAudio();
close(trackGainOf(el3), 1 / 0.8, '峰值钳制压到 1/peak');

// —— 缓冲期间切模式：待激活的备用元素按最新模式出声 ——
const pendingSong = song('pending1', { replayGainTrackDb: -6, replayGainAlbumDb: -12 });
FakeAudio.deferMatch = 'pending1';
const playingPending = playSong(pendingSong);
await waitFor(() => typeof FakeAudio.deferred === 'function', 'pending play 挂起');
setReplayGainMode('album');
FakeAudio.deferred();
FakeAudio.deferMatch = '';
await playingPending;
await waitFor(() => player.current && player.current.id === 'pending1' && activeAudio() && activeAudio().src.startsWith(stream('pending1')), 'pending1 起播');
const elP = activeAudio();
close(trackGainOf(elP), Math.pow(10, -12 / 20), '缓冲期间切模式后按最新模式生效');

// —— 本地曲换源到在线流：不沿用本地标签，模式切换也保持 unity ——
setReplayGainMode('track');
await switchPlaySource();
await waitFor(() => activeAudio() && activeAudio().src.startsWith(stream('online')), '换源在线流起播');
const elS = activeAudio();
const onlineGains = graphGains.get(elS);
assert.ok(!onlineGains || onlineGains[1].gain.value === 1, '换源在线流按无标签 unity 处理');
setReplayGainMode('album');
const onlineGainsAfter = graphGains.get(elS);
assert.ok(!onlineGainsAfter || onlineGainsAfter[1].gain.value === 1, '换源后再切模式仍不套用本地标签');

// —— 启动恢复：prefs 里的模式读回（bad 值退回 off） ——
g.window.__LY_MOCK__.getPref = async (key) => (key === 'replayGainMode' ? 'album' : null);
await restorePlaybackPrefs();
assert.equal(player.replayGainMode, 'album', '重启后从 prefs 恢复模式');

console.log('player replaygain runner ok');
