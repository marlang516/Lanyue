/**
 * 真实播放 store → scrobbleTrack 桥接行为 runner。
 * 直接驱动 player 的 reactive 状态，验证 watch 会把播放事件转换成
 * playing_now / scrobble 并交给主进程（scrobbleTrack）。
 */
import assert from 'node:assert/strict';
import { register } from 'node:module';
import { nextTick } from 'vue';

register(new URL('./esm-ts-resolve.mjs', import.meta.url).href, {
  parentURL: import.meta.url,
});

const g = globalThis;
g.window = g;
if (!g.navigator) g.navigator = {};

class FakeAudio {
  constructor() {
    this.src = '';
    this.currentTime = 0;
    this.duration = 0;
    this.volume = 1;
    this.muted = false;
    this.playbackRate = 1;
    this.paused = true;
    this.preload = '';
    this.error = null;
  }
  addEventListener() {}
  removeEventListener() {}
  play() { this.paused = false; return Promise.resolve(); }
  pause() { this.paused = true; }
  load() {}
  removeAttribute(name) { if (name === 'src') this.src = ''; }
}
g.Audio = FakeAudio;

const scrobbleCalls = [];
g.window.__LY_MOCK__ = {
  async scrobbleTrack(event) { scrobbleCalls.push(structuredClone(event)); return { ok: true, results: [] }; },
  async getPref() { return null; },
  async setPref() { return true; },
  async savePlayQueue() { return true; },
  async getLyrics() { return { lrc: '' }; },
  async getDownloadUrlSmart() { return { error: '测试不取流' }; },
  async trayUpdatePlayState() { return null; },
  async syncMiniPlayer() { return null; },
  async syncDesktopLyric() { return null; },
};

const { player } = await import('../src/renderer/app/stores/player.ts');

const song = {
  id: '1', source: 'netease', title: '晴天', artist: '周杰伦', album: '叶惠美',
  cover: '', duration: 100000,
};
player.current = song;
player.duration = 100;
player.quality = 'standard';
player.progress = 0;
player.playing = true;
await nextTick();

assert.equal(scrobbleCalls.length, 1, '起播应发出一次 playing_now');
assert.deepEqual(
  { type: scrobbleCalls[0].type, title: scrobbleCalls[0].title, artist: scrobbleCalls[0].artist },
  { type: 'playing_now', title: '晴天', artist: '周杰伦' },
);
assert.equal(scrobbleCalls[0].timestamp, undefined);

for (let p = 1; p <= 50; p += 1) {
  player.progress = p;
  await nextTick();
}
const scrobble = scrobbleCalls.find((e) => e.type === 'scrobble');
assert.ok(scrobble, '听满 50% 应发出 scrobble');
assert.equal(scrobble.title, '晴天');
assert.equal(scrobble.duration, 100);
assert.ok(Number.isInteger(scrobble.timestamp) && scrobble.timestamp > 0, 'scrobble 必须带起播时间戳');

// 暂停/继续不重复 playing_now，也不重复 scrobble
player.playing = false;
player.progress = 60;
await nextTick();
player.playing = true;
await nextTick();
player.progress = 70;
await nextTick();
assert.equal(scrobbleCalls.filter((e) => e.type === 'playing_now').length, 1);
assert.equal(scrobbleCalls.filter((e) => e.type === 'scrobble').length, 1);

// 切歌：若上一首已达标不重复，新曲发 playing_now
player.current = { ...song, id: '2', title: '七里香', duration: 200000 };
player.duration = 200;
player.progress = 0;
await nextTick();
const last = scrobbleCalls.at(-1);
assert.equal(last.type, 'playing_now');
assert.equal(last.title, '七里香');

console.log('player scrobble runner ok');
