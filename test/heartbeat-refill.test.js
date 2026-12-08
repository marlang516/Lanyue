/**
 * 心动模式的接线：队列走空 → 续播 → 追加 → 接着播。
 *
 * 这里测的是副作用链（读开关 → 打通道 → 去重追加 → 提示 → 移播放指针），
 * 纯判据在 test/heartbeat-pick.test.js。假 IPC + 假 audio，不触网。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { register } from 'node:module';

/**
 * node 的 ESM 加载器不认渲染层的无后缀 import（./core/skipPrep），
 * 也不认没有 import attribute 的 JSON（语言包）。挂一个只做这两件事的钩子，
 * 让新层 store 能在 node 里被测到；生产模块的引用写法一个字不改。
 */
const HOOK = `
export async function resolve(specifier, context, nextResolve) {
  if (specifier.endsWith('.json')) {
    const r = await nextResolve(specifier, context);
    return { ...r, format: 'module', shortCircuit: true };
  }
  const bare = specifier.startsWith('.') && !/\\.(?:js|mjs|cjs|ts|json|node)$/.test(specifier);
  if (!bare) return nextResolve(specifier, context);
  let lastErr;
  for (const ext of ['.ts', '.js', '.mjs']) {
    try { return await nextResolve(specifier + ext, context); } catch (e) { lastErr = e; }
  }
  throw lastErr;
}
export async function load(url, context, nextLoad) {
  if (url.endsWith('.json')) {
    const { readFile } = await import('node:fs/promises');
    const { fileURLToPath } = await import('node:url');
    const text = await readFile(fileURLToPath(url), 'utf8');
    return { format: 'module', shortCircuit: true, source: 'export default ' + text + ';' };
  }
  return nextLoad(url, context);
}
`;
register('data:text/javascript,' + encodeURIComponent(HOOK), { parentURL: import.meta.url });

const g = globalThis;
g.window = g;

/** 假 audio：播放器要一个能挂 src、能播能停的元素 */
class FakeAudio {
  constructor() {
    this.src = '';
    this.currentTime = 0;
    this.duration = 180;
    this.volume = 1;
    this.muted = false;
    this.playbackRate = 1;
    this.paused = true;
    this.preload = '';
    this.readyState = 0;
    this.error = null;
    this.ended = false;
    this.listeners = new Map();
  }

  addEventListener(type, fn) {
    const list = this.listeners.get(type) || [];
    list.push(fn);
    this.listeners.set(type, list);
  }

  removeEventListener() {}

  emit(type) {
    for (const fn of this.listeners.get(type) || []) fn();
  }

  play() {
    this.paused = false;
    this.readyState = 4;
    queueMicrotask(() => this.emit('play'));
    return Promise.resolve();
  }

  pause() {
    this.paused = true;
    queueMicrotask(() => this.emit('pause'));
  }

  load() {
    if (this.src) this.readyState = 2;
  }

  removeAttribute(name) {
    if (name === 'src') this.src = '';
  }
}
g.Audio = FakeAudio;

/** 假 IPC：记调用、按桩回包 */
const prefs = new Map();
const heartbeatCalls = [];
let heartbeatReply = { ok: true, songs: [] };
let heartbeatThrows = false;

g.window.musicAPI = {
  async getPref(key) {
    return prefs.has(key) ? prefs.get(key) : null;
  },
  async setPref(key, value) {
    prefs.set(key, value);
    return true;
  },
  async generateHeartbeat(opts) {
    heartbeatCalls.push(opts);
    if (heartbeatThrows) throw new Error('网关不可达');
    return heartbeatReply;
  },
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

const { player, refillPlayQueue, next, acceptQueueContinue, _resetHeartbeatState } =
  await import('../src/renderer/app/stores/player.ts');
const { toastState, clearToasts } = await import('../src/renderer/app/core/toast.ts');

function song(id) {
  return { id, source: 'netease', title: `歌${id}`, artist: '歌手', duration: 180 };
}

/** 每个用例前把队列、偏好、桩和冷却都归零 */
function reset() {
  _resetHeartbeatState();
  clearToasts();
  heartbeatCalls.length = 0;
  heartbeatReply = { ok: true, songs: [] };
  heartbeatThrows = false;
  prefs.clear();
  player.queue = [];
  player.queueIdx = -1;
  player.current = null;
  player.mode = 'order';
  player.error = '';
  player.playing = false;
  player.queueContinueOffer = false;
}

/** 等一个条件成立（续播是异步的：取流与提示都排在后面） */
async function waitFor(fn, label, timeoutMs = 2000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    if (fn()) return;
    await new Promise((r) => setTimeout(r, 5));
  }
  throw new Error('超时：' + label);
}

test('开关关着时不动网络：队列走空也不续播', async () => {
  reset();
  prefs.set('heartbeatEnabled', false);
  const added = await refillPlayQueue();
  assert.equal(added, 0);
  assert.equal(heartbeatCalls.length, 0, '开关关着不该打 generate-heartbeat');
});

test('开关打开时向主进程要候选，并把新歌追加到队尾', async () => {
  reset();
  prefs.set('heartbeatEnabled', true);
  heartbeatReply = { ok: true, songs: [{ id: 'hb1', source: 'netease', title: '续播一' }] };
  player.queue = [song('a'), song('b')];
  player.queueIdx = 1;
  player.current = song('b');

  const added = await refillPlayQueue();
  assert.equal(added, 1);
  assert.equal(heartbeatCalls.length, 1);

  const call = heartbeatCalls[0];
  assert.equal(call.limit, 30, 'limit 必须落在契约允许的区间里');
  assert.equal(call.currentSong.id, 'b', '续播以当前这首歌为种子');
  assert.deepEqual(
    call.exclude.map((s) => `${s.source}:${s.id}`),
    ['netease:a', 'netease:b'],
    '已有队列要作为排除名单送过去',
  );

  assert.equal(player.queue.length, 3, '只追加，不替换');
  assert.equal(player.queue[0].id, 'a');
  assert.equal(player.queue[2].id, 'hb1');

  await waitFor(() => toastState.items.length > 0, '追加成功的提示');
  assert.match(toastState.items[0].message, /已追加 1 首/);
});

test('主进程回 ok:false 时不追加，也不把错误抛给播放链路', async () => {
  reset();
  prefs.set('heartbeatEnabled', true);
  heartbeatReply = { ok: false, songs: [], error: '网关挂了' };
  player.queue = [song('a')];
  player.queueIdx = 0;
  player.current = song('a');

  const added = await refillPlayQueue();
  assert.equal(added, 0, '生成失败就维持播完即停');
  assert.equal(player.queue.length, 1, '队列不能被改动');
});

test('通道直接抛错时也不追加、不上抛（心动模式是可选增强）', async () => {
  reset();
  prefs.set('heartbeatEnabled', true);
  heartbeatThrows = true;
  player.queue = [song('a')];
  player.queueIdx = 0;
  player.current = song('a');

  const added = await refillPlayQueue();
  assert.equal(added, 0);
  assert.equal(player.queue.length, 1);
});

test('队列里已有的歌不会被再追加一次', async () => {
  reset();
  prefs.set('heartbeatEnabled', true);
  heartbeatReply = { ok: true, songs: [song('a'), { id: 'hb2', source: 'netease' }, song('a')] };
  player.queue = [song('a')];
  player.queueIdx = 0;
  player.current = song('a');

  const added = await refillPlayQueue();
  assert.equal(added, 1, '重复的候选只留一首');
  assert.equal(player.queue.length, 2);
  assert.equal(player.queue[1].id, 'hb2');
});

test('队列自然播完时续播，并把播放指针移到新增的第一首接着播', async () => {
  reset();
  prefs.set('heartbeatEnabled', true);
  heartbeatReply = { ok: true, songs: [{ id: 'hb3', source: 'netease', title: '续播' }] };
  player.queue = [song('a'), song('b')];
  player.queueIdx = 1;
  player.current = song('b');
  player.mode = 'order';

  next(true); // 播完自动推进：这一首是队列末尾

  await waitFor(() => player.queue.length === 3, '队列被续上');
  assert.equal(heartbeatCalls.length, 1, '只有真正走空才续播');
  assert.equal(player.queueIdx, 2, '播放指针移到新增的第一首');
  assert.equal(player.current.id, 'hb3', '接着播新增的歌');
});

test('循环模式不在队列末尾续播（队列没走空）', async () => {
  reset();
  prefs.set('heartbeatEnabled', true);
  heartbeatReply = { ok: true, songs: [{ id: 'hb4', source: 'netease' }] };
  player.queue = [song('a'), song('b')];
  player.queueIdx = 1;
  player.current = song('b');
  player.mode = 'list-loop';

  next(true);

  await waitFor(() => player.queue.length === 2, '循环模式回到队首');
  assert.equal(heartbeatCalls.length, 0, '队列没走空，不该续播');
});

test('手动续播没有新歌时提示原因，按钮还在，也不打开心动模式', async () => {
  reset();
  prefs.set('heartbeatEnabled', false);
  heartbeatReply = { ok: true, songs: [] };
  player.queue = [song('a')];
  player.queueIdx = 0;
  player.current = song('a');
  player.queueContinueOffer = true;

  await acceptQueueContinue();

  assert.equal(player.queue.length, 1);
  assert.equal(player.queueContinueOffer, true);
  assert.equal(prefs.get('heartbeatEnabled'), false);
  assert.equal(toastState.items.length, 1);
  assert.equal(toastState.items[0].message, 'player.continueNone');
});
