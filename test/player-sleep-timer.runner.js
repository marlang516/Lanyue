/**
 * 睡眠定时在真实播放链路里的守卫（断言在 test/player-sleep-timer.test.js）：
 * - 倒计时到点：2 秒内音量线性压到 0 后暂停，停在当前曲，不自动切下一首
 * - 「播完当前曲」：当前曲 ended 时停住，不续播下一首；再按播放能继续
 * - 取消 / 到点前已手动暂停：不淡出、不弹停止、音量不被压住
 * - 选择落盘到 prefs（sleepTimerMinutes）
 */
import assert from 'node:assert/strict';
import { register } from 'node:module';

register(new URL('./esm-ts-resolve.mjs', import.meta.url).href, {
  parentURL: import.meta.url,
});

const audios = [];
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

g.window = g;
g.Audio = FakeAudio;

function delay(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function song(id, extra = {}) {
  return { id, source: 'netease', title: '歌曲' + id, artist: '测试', duration: 180000, ...extra };
}

g.window.__LY_MOCK__ = {
  async getDownloadUrlSmart(s) {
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
  player, playFromList, togglePlay, armSleepTimer, armSleepEndOfTrack, cancelSleepTimer,
  pumpSleepTimer, removeFromQueue,
} = await import('../src/renderer/app/stores/player.ts');

let clock = 5_000_000;
g.__LY_SLEEP_CLOCK__ = { now: clock };
function advance(ms) {
  clock += ms;
  pumpSleepTimer(clock);
}

// —— 倒计时到点：2 秒淡出后暂停，停在当前曲，不自动切下一首 ——
await playFromList([song('s1'), song('s2')], 0);
await waitFor(() => player.current && player.current.id === 's1' && audible() && audible().src.startsWith(stream('s1')), '起播 s1');
const s1El = audible();
assert.ok(s1El.volume > 0.7, '正常播放时是满音量');
assert.equal(player.sleepPhase, 'off');

assert.equal(armSleepTimer(15), 15);
assert.equal(player.sleepPhase, 'counting');
assert.equal(player.sleepMinutes, 15);
assert.equal(player.sleepRemainingMs, 15 * 60_000);
assert.deepEqual(prefsWrites.at(-1), ['sleepTimerMinutes', 15], '档位落盘到 prefs');

advance(60_000);
assert.equal(player.sleepPhase, 'counting');
assert.equal(player.sleepRemainingMs, 14 * 60_000, '倒计时跟着时钟走');

advance(14 * 60_000 - 1);
assert.equal(player.sleepPhase, 'counting', '到点前还在播');
assert.equal(s1El.paused, false);
assert.ok(Math.abs(s1El.volume - 0.8) < 0.01, '到点前音量没被压');

advance(1);
assert.equal(player.sleepPhase, 'fading', '到点进入淡出');
assert.equal(s1El.paused, false, '淡出期间还在播');
assert.equal(player.playing, true);

advance(1000);
assert.ok(Math.abs(s1El.volume - 0.4) < 0.02, `淡出中段音量约为一半，实际 ${s1El.volume}`);
assert.equal(s1El.paused, false);

advance(1000);
assert.equal(s1El.paused, true, '淡出结束即暂停');
assert.equal(player.playing, false);
assert.equal(player.sleepPhase, 'off', '定时完成即清空');
assert.equal(player.current.id, 's1', '不自动切下一首');
assert.equal(player.progress, player.progress, 'sanity');
assert.ok(Math.abs(s1El.volume - 0.8) < 0.01, '淡出增益归位，下次播放仍是原音量');
await delay(40);
assert.equal(player.current.id, 's1', '定时停下后不会自己续播 s2');
assert.deepEqual(audibleAll(), [], '暂停后没有一路出声');

// 再按播放：接着放原来的 s1，不残留淡出增益
togglePlay();
await waitFor(() => player.playing && !s1El.paused, '定时停止后再按播放可继续');
assert.equal(player.current.id, 's1');
assert.ok(Math.abs(s1El.volume - 0.8) < 0.01);

// —— 取消：定时清空，播放继续 ——
armSleepTimer(30);
assert.equal(player.sleepPhase, 'counting');
cancelSleepTimer();
assert.equal(player.sleepPhase, 'off');
assert.equal(player.sleepRemainingMs, 0);
advance(30 * 60_000);
assert.equal(s1El.paused, false, '取消后到点不会停');
assert.equal(player.playing, true);
assert.deepEqual(audibleAll(), [s1El]);

// —— 播完当前曲：ended 时停住，不续播下一首 ——
await playFromList([song('e1'), song('e2')], 0);
await waitFor(() => player.current && player.current.id === 'e1' && audible() && audible().src.startsWith(stream('e1')), '起播 e1');
const e1El = audible();
armSleepEndOfTrack();
assert.equal(player.sleepPhase, 'ending');
assert.deepEqual(prefsWrites.at(-1), ['sleepTimerMinutes', -1], '「播完当前曲」也落盘');
advance(10 * 60_000);
assert.equal(player.sleepPhase, 'ending', '倒计时不会提前结束 ending');
e1El.emit('ended');
assert.equal(player.sleepPhase, 'off', '当前曲播完即消费定时');
assert.equal(player.playing, false);
assert.equal(e1El.paused, true);
assert.equal(player.current.id, 'e1', '停在播完的那首上，不切 e2');
await delay(40);
assert.equal(player.current.id, 'e1');
assert.deepEqual(audibleAll(), [], '没有下一首出声');

// 再按播放：接着放 e1，之后播完正常自动续播 e2
togglePlay();
await waitFor(() => player.playing && !e1El.paused, '播完当前曲停下后再按播放可继续');
e1El.emit('ended');
await waitFor(() => player.current && player.current.id === 'e2' && audible() && audible().src.startsWith(stream('e2')), '定时消费掉后恢复自动续播');

// —— 到点时已手动暂停：安静收尾，不淡出也不动音量 ——
const e2El = audible();
const volBefore = e2El.volume;
togglePlay();
await waitFor(() => !player.playing && e2El.paused, '手动暂停 e2');
armSleepTimer(1);
advance(60_000);
assert.equal(player.sleepPhase, 'off', '暂停中到点直接收尾');
assert.equal(e2El.paused, true);
assert.ok(Math.abs(e2El.volume - volBefore) < 0.001, '暂停中到点不动音量');
assert.equal(player.playing, false);


// —— 倒计时中途暂停再恢复：仍按原定时刻停 ——
await playFromList([song('p1'), song('p2')], 0);
await waitFor(() => player.current && player.current.id === 'p1' && audible() && audible().src.startsWith(stream('p1')), '起播 p1');
const p1El = audible();
armSleepTimer(1);
advance(30_000);
togglePlay();
await waitFor(() => !player.playing && p1El.paused, '中途暂停 p1');
advance(10_000);
assert.equal(player.sleepPhase, 'counting', '倒计时中途暂停不能清掉定时');
togglePlay();
await waitFor(() => player.playing && !p1El.paused, '恢复播放 p1');
advance(19_999);
assert.equal(player.sleepPhase, 'counting', '恢复后仍按原定时刻停');
advance(1);
assert.equal(player.sleepPhase, 'fading', '原定时刻到点开始淡出');
advance(2000);
assert.equal(p1El.paused, true, '淡出后暂停');
assert.equal(player.playing, false);
assert.equal(player.sleepPhase, 'off');
assert.equal(player.current.id, 'p1');

// —— 淡出途中曲末：不切下一首 ——
await playFromList([song('f1'), song('f2')], 0);
await waitFor(() => player.current && player.current.id === 'f1' && audible() && audible().src.startsWith(stream('f1')), '起播 f1');
const f1El = audible();
armSleepTimer(1);
advance(60_000);
assert.equal(player.sleepPhase, 'fading');
f1El.emit('ended');
assert.equal(player.sleepPhase, 'off', '淡出途中曲末也消费定时');
assert.equal(player.playing, false);
assert.equal(player.current.id, 'f1', '淡出途中曲末不切下一首');
await delay(40);
assert.equal(player.current.id, 'f1');
assert.deepEqual(audibleAll(), [], '没有下一首出声');

// —— 删掉最后一首：队列空了，定时一并取消 ——
await playFromList([song('d1')], 0);
await waitFor(() => player.current && player.current.id === 'd1' && audible() && audible().src.startsWith(stream('d1')), '起播 d1');
armSleepEndOfTrack();
assert.equal(player.sleepPhase, 'ending');
removeFromQueue(0);
assert.equal(player.current, null);
assert.equal(player.sleepPhase, 'off', '队列空了不残留 ending 定时');

console.log('player sleep timer runner ok');
process.exit(0);
