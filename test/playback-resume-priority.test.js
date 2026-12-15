/**
 * 续播时的音源优先级，以及断点跟队列里那首歌走、不跟实际出声的源走。
 *
 * 播放：allowToggleSource false + useAltMemory true。
 * 顺序是记忆源 → 本源 → 本地文件；不跨平台搜。本地命中不得写成换源记忆。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { createResumePoint } from '../src/renderer/app/core/resumePoint.ts';

const require = createRequire(import.meta.url);
const { createResolveTrackService } = require('../src/api/services/resolveTrackService.js');

const SONG = {
  id: '1',
  source: 'qq',
  title: '江南',
  artist: '林俊杰',
  duration: 267000,
};
const WITH_ALT = { ...SONG, _altSource: { source: 'migu', id: 'm1' } };
const FULL = { url: 'https://cdn/full.mp3', ext: 'mp3' };
const DENIED = { error: 'HTTP 403', status: 403 };
const PLAYBACK = Object.freeze({ allowToggleSource: false, useAltMemory: true });
const LOCAL = { filePath: 'D:/music/江南.flac', ext: 'flac', title: '江南', artist: '林俊杰' };

function queueKey(song) {
  return `${song.id}:${song.source}`;
}

function build(map, extra = {}) {
  const calls = [];
  let searched = 0;
  let localAsks = 0;
  const svc = createResolveTrackService({
    getUrl: async (id, source) => {
      calls.push(`${source}:${id}`);
      const v = map[`${source}:${id}`];
      return v ? { ...v } : { ...DENIED };
    },
    searchFn: async () => [],
    findCandidates: async () => {
      searched += 1;
      return [{ id: 'k1', source: 'kuwo', title: '江南', artist: '林俊杰' }];
    },
    sourceHealth: { recordResult() {}, rankByHealth: (rows) => rows },
    fallbackEnabled: () => extra.fallback !== false,
    hasCookie: extra.hasCookie || (() => false),
    getDisabledPlatforms: extra.getDisabledPlatforms || (() => []),
    findLocalMatch: async () => {
      localAsks += 1;
      return extra.local || null;
    },
  });
  return {
    svc,
    calls,
    searched: () => searched,
    localAsks: () => localAsks,
  };
}

test('续播先试换源记忆；断点键仍是队列里的原曲，不被出声源换掉', async () => {
  const { svc, calls, localAsks, searched } = build({ 'migu:m1': FULL });
  const point = createResumePoint();
  point.arm(queueKey(WITH_ALT), 42);
  const r = await svc.resolve(WITH_ALT, 'standard', PLAYBACK);
  assert.equal(r.source, 'migu');
  assert.equal(r.fromAltMemory, true);
  assert.deepEqual(calls, ['migu:m1']);
  assert.equal(localAsks(), 0);
  assert.equal(searched(), 0);
  assert.equal(point.peek('migu:m1'), 0, '出声源的键不能读到原曲断点');
  assert.equal(point.peek(queueKey(WITH_ALT)), 42);
  assert.equal(point.take(queueKey(WITH_ALT)), 42);
  assert.equal(point.take(queueKey(WITH_ALT)), 0);
});

test('本源已有 Cookie 时续播先回本源，断点照旧留在原曲上', async () => {
  const { svc, calls, localAsks } = build(
    { 'qq:1': { ...FULL, url: 'https://cdn/origin.mp3' }, 'migu:m1': FULL },
    { hasCookie: (id) => id === 'qq' },
  );
  const point = createResumePoint();
  point.arm(queueKey(WITH_ALT), 15);
  const r = await svc.resolve(WITH_ALT, 'standard', PLAYBACK);
  assert.equal(r.url, 'https://cdn/origin.mp3');
  assert.equal(r.fromAltMemory, undefined);
  assert.deepEqual(calls, ['qq:1']);
  assert.equal(localAsks(), 0);
  assert.equal(point.take(queueKey(WITH_ALT)), 15);
});

test('记忆源被禁用时跳过它，回试本源，不去搜别家', async () => {
  const { svc, calls, searched } = build(
    { 'qq:1': FULL, 'migu:m1': FULL },
    { getDisabledPlatforms: () => ['migu'] },
  );
  const r = await svc.resolve(WITH_ALT, 'standard', PLAYBACK);
  assert.equal(r.url, FULL.url);
  assert.equal(r.fromAltMemory, undefined);
  assert.deepEqual(calls, ['qq:1']);
  assert.equal(searched(), 0);
});

test('正在避开的就是记忆源时，续播不打那一家，也不跨平台搜', async () => {
  const { svc, calls, searched } = build({ 'qq:1': FULL, 'migu:m1': FULL });
  const r = await svc.resolve(WITH_ALT, 'standard', { ...PLAYBACK, avoidSource: 'migu' });
  assert.equal(r.url, FULL.url);
  assert.deepEqual(calls, ['qq:1']);
  assert.equal(searched(), 0);
});

test('记忆和本源都失败时用本地文件，不把 local 记成下次的换源记忆', async () => {
  const { svc, calls, searched, localAsks } = build({}, { local: LOCAL });
  const point = createResumePoint();
  point.arm(queueKey(WITH_ALT), 7);
  const r = await svc.resolve(WITH_ALT, 'standard', PLAYBACK);
  assert.equal(r.degradedLocal, true);
  assert.equal(r.source, 'local');
  assert.equal(r.matchedSong, undefined);
  assert.equal(typeof r.url, 'string');
  assert.ok(r.url.startsWith('file:'), r.url);
  assert.deepEqual(calls, ['migu:m1', 'qq:1']);
  assert.equal(searched(), 0);
  assert.equal(localAsks(), 1);
  assert.equal(point.peek('local:'), 0);
  assert.equal(point.take(queueKey(WITH_ALT)), 7);
});
