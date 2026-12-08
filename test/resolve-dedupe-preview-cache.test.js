/**
 * 单元测试：resolveTrackService 的两处提速
 *   1. 同一首歌的并发解析合并（主进程侧 in-flight 去重）
 *   2. 试听片段负缓存（判出过一次的占位片，TTL 内直接跳过取流）
 *
 * 全部用桩注入：不触网、不加载平台。
 */

const test = require('node:test');
const assert = require('node:assert');

const { createResolveTrackService } = require('../src/api/services/resolveTrackService');

function makeHealth() {
  return { recordResult() {}, rankByHealth: (a) => a };
}

function deferred() {
  let resolve;
  const promise = new Promise((r) => { resolve = r; });
  return { promise, resolve };
}

const SONG = { id: '1', source: 'qq', title: '江南', artist: '林俊杰', duration: 267000 };
const FULL = { url: 'https://cdn/full.mp3', ext: 'mp3' };
// 11 秒占位片：11s * 128kbps / 8 = 176000 字节
const CLIP = { url: 'https://kw/clip.mp3', ext: 'mp3', size: 176000, br: 128000 };
const DENIED = { error: 'HTTP 403', status: 403 };
const KUWO_CAND = { id: 'k1', source: 'kuwo', title: '江南', artist: '林俊杰' };

/** 本源 403 → 换源候选 kuwo；kuwo 返回 kuwoResult */
function buildFallback(kuwoResult, extra = {}) {
  const calls = [];
  const svc = createResolveTrackService({
    getUrl: async (id, source) => {
      calls.push(`${source}:${id}`);
      return source === 'kuwo' ? { ...kuwoResult } : { ...DENIED };
    },
    searchFn: async () => [],
    findCandidates: async () => [KUWO_CAND],
    sourceHealth: makeHealth(),
    fallbackEnabled: () => true,
    ...extra,
  });
  const count = (key) => calls.filter((c) => c === key).length;
  return { svc, calls, count };
}

// ══════════════════════════════════════════════════════════
// 并发合并
// ══════════════════════════════════════════════════════════

test('并发合并：同一首歌同时解析两次，只取流一次，两边各拿独立副本', async () => {
  const gate = deferred();
  const calls = [];
  const svc = createResolveTrackService({
    getUrl: async (id, source) => { calls.push(`${source}:${id}`); await gate.promise; return { ...FULL }; },
    findCandidates: async () => [],
    sourceHealth: makeHealth(),
  });
  const p1 = svc.resolve(SONG, 'standard');
  const p2 = svc.resolve({ ...SONG }, 'standard');
  gate.resolve();
  const [r1, r2] = await Promise.all([p1, p2]);
  assert.strictEqual(calls.length, 1);
  assert.strictEqual(r1.url, FULL.url);
  assert.strictEqual(r2.url, FULL.url);
  assert.notStrictEqual(r1, r2, '调用方之间不能共用同一个结果对象');
  r1.url = 'mutated';
  assert.strictEqual(r2.url, FULL.url);
});

test('并发合并：前一次结束后再解析会重新取流（成功结果不缓存，直链只用一次）', async () => {
  const calls = [];
  const svc = createResolveTrackService({
    getUrl: async (id, source) => { calls.push(`${source}:${id}`); return { ...FULL }; },
    findCandidates: async () => [],
    sourceHealth: makeHealth(),
  });
  await svc.resolve(SONG, 'standard');
  await svc.resolve(SONG, 'standard');
  assert.strictEqual(calls.length, 2);
});

test('并发合并：音质不同 / 换源参数不同 / 带换源回调时不合并', async () => {
  const gate = deferred();
  const calls = [];
  const svc = createResolveTrackService({
    getUrl: async (id, source, q) => { calls.push(`${source}:${id}:${q}`); await gate.promise; return { ...FULL }; },
    findCandidates: async () => [],
    sourceHealth: makeHealth(),
  });
  const ps = [
    svc.resolve(SONG, 'standard'),
    svc.resolve(SONG, 'lossless'),
    svc.resolve(SONG, 'standard', { allowToggleSource: false }),
    svc.resolve(SONG, 'standard', { onToggleSource: () => {} }),
    svc.resolve(SONG, 'standard', { onToggleSource: () => {} }),
  ];
  gate.resolve();
  await Promise.all(ps);
  assert.strictEqual(calls.length, 5);
});

test('并发合并：取流抛错后不残留，下一次照常解析', async () => {
  let n = 0;
  const svc = createResolveTrackService({
    getUrl: async () => { n++; if (n === 1) throw new Error('boom'); return { ...FULL }; },
    findCandidates: async () => [],
    sourceHealth: makeHealth(),
  });
  const r1 = await svc.resolve(SONG, 'standard');
  assert.ok(!r1.url);
  const r2 = await svc.resolve(SONG, 'standard');
  assert.strictEqual(r2.url, FULL.url);
});

// ══════════════════════════════════════════════════════════
// 试听片段负缓存
// ══════════════════════════════════════════════════════════

test('片段缓存：候选判出试听片段后，下次解析直接跳过该候选', async () => {
  const { svc, count } = buildFallback(CLIP);
  const r1 = await svc.resolve(SONG, 'standard');
  const r2 = await svc.resolve(SONG, 'standard');
  assert.ok(!r1.url && !r2.url);
  assert.strictEqual(count('kuwo:k1'), 1, '第二次不该再去取 kuwo 的占位片');
  assert.strictEqual(count('qq:1'), 2, '本源每次都要重试（Cookie/会员可能刚补上）');
});

test('片段缓存：过了 TTL 重新取流', async () => {
  let t = 1000;
  const { svc, count } = buildFallback(CLIP, { previewClipTtlMs: 5000, now: () => t });
  await svc.resolve(SONG, 'standard');
  t += 4000;
  await svc.resolve(SONG, 'standard');
  assert.strictEqual(count('kuwo:k1'), 1);
  t += 2000;
  await svc.resolve(SONG, 'standard');
  assert.strictEqual(count('kuwo:k1'), 2);
});

test('片段缓存：previewClipTtlMs=0 关闭缓存', async () => {
  const { svc, count } = buildFallback(CLIP, { previewClipTtlMs: 0 });
  await svc.resolve(SONG, 'standard');
  await svc.resolve(SONG, 'standard');
  assert.strictEqual(count('kuwo:k1'), 2);
});

test('片段缓存：键带音质，换音质要重新判', async () => {
  const { svc, count } = buildFallback(CLIP);
  await svc.resolve(SONG, 'standard');
  await svc.resolve(SONG, 'lossless');
  assert.strictEqual(count('kuwo:k1'), 2);
});

test('片段缓存：键带声明时长，换一首时长不同的歌请求同一音源不受影响', async () => {
  const { svc, count } = buildFallback(CLIP);
  await svc.resolve(SONG, 'standard');
  const shortSong = { ...SONG, duration: 12000 };
  const r = await svc.resolve(shortSong, 'standard');
  assert.strictEqual(count('kuwo:k1'), 2);
  assert.strictEqual(r.url, CLIP.url, '12 秒的歌拿 11 秒的音源是整曲，不是片段');
});

test('片段缓存：预检判死（可能只是 CDN 抖动）不进缓存', async () => {
  const { svc, count } = buildFallback(FULL, {
    probeUrl: async () => ({ ok: false, status: 404 }),
  });
  await svc.resolve(SONG, 'standard');
  await svc.resolve(SONG, 'standard');
  assert.strictEqual(count('kuwo:k1'), 2);
});
