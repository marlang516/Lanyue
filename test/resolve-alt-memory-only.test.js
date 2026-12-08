/**
 * 单元测试：resolveTrackService 的 useAltMemory 选项
 *   播放不自动换源（allowToggleSource:false），但手动换过源的歌仍先试
 *   _altSource 记忆；记忆失败后不去别的平台搜。
 *
 * 全部用桩注入：不触网、不加载平台。
 */

const test = require('node:test');
const assert = require('node:assert');

const { createResolveTrackService } = require('../src/api/services/resolveTrackService');

const SONG = { id: '1', source: 'qq', title: '江南', artist: '林俊杰', duration: 267000 };
const WITH_ALT = { ...SONG, _altSource: { source: 'migu', id: 'm1' } };
const FULL = { url: 'https://cdn/full.mp3', ext: 'mp3' };
const DENIED = { error: 'HTTP 403', status: 403 };
const PLAYBACK = Object.freeze({ allowToggleSource: false, useAltMemory: true });

function build(map) {
  const calls = [];
  let searched = 0;
  const svc = createResolveTrackService({
    getUrl: async (id, source) => {
      calls.push(`${source}:${id}`);
      const v = map[`${source}:${id}`];
      return v ? { ...v } : { ...DENIED };
    },
    searchFn: async () => [],
    findCandidates: async () => {
      searched++;
      return [{ id: 'k1', source: 'kuwo', title: '江南', artist: '林俊杰' }];
    },
    sourceHealth: { recordResult() {}, rankByHealth: (a) => a },
    fallbackEnabled: () => true,
  });
  return { svc, calls, searched: () => searched };
}

test('useAltMemory：不换源时仍先试记忆里的源，命中即返回，不搜别家', async () => {
  const { svc, calls, searched } = build({ 'migu:m1': FULL });
  const r = await svc.resolve(WITH_ALT, 'standard', PLAYBACK);
  assert.strictEqual(r.url, FULL.url);
  assert.strictEqual(r.source, 'migu');
  assert.strictEqual(r.fromAltMemory, true);
  assert.deepStrictEqual(calls, ['migu:m1']);
  assert.strictEqual(searched(), 0);
});

test('useAltMemory：记忆失败 → 回试本源 → 本源也失败就诚实失败，不搜别家', async () => {
  const { svc, calls, searched } = build({});
  const r = await svc.resolve(WITH_ALT, 'standard', PLAYBACK);
  assert.ok(!r.url);
  assert.deepStrictEqual(calls, ['migu:m1', 'qq:1']);
  assert.strictEqual(searched(), 0);
});

test('只传 allowToggleSource:false（未传 useAltMemory）：记忆也不用（原行为）', async () => {
  const { svc, calls, searched } = build({ 'migu:m1': FULL });
  const r = await svc.resolve(WITH_ALT, 'standard', { allowToggleSource: false });
  assert.ok(!r.url);
  assert.deepStrictEqual(calls, ['qq:1']);
  assert.strictEqual(searched(), 0);
});

test('useAltMemory:false + 允许换源：跳过记忆，但照常跨源搜', async () => {
  const { svc, calls, searched } = build({ 'migu:m1': FULL, 'kuwo:k1': FULL });
  const r = await svc.resolve(WITH_ALT, 'standard', { allowToggleSource: true, useAltMemory: false });
  assert.strictEqual(r.source, 'kuwo');
  assert.strictEqual(calls[0], 'qq:1');
  assert.ok(!calls.includes('migu:m1'));
  assert.strictEqual(searched(), 1);
});

test('并发合并按 useAltMemory 区分：两种参数同时解析各走各的', async () => {
  const { svc } = build({ 'migu:m1': FULL });
  const [a, b] = await Promise.all([
    svc.resolve(WITH_ALT, 'standard', PLAYBACK),
    svc.resolve(WITH_ALT, 'standard', { allowToggleSource: false }),
  ]);
  assert.strictEqual(a.source, 'migu');
  assert.ok(!b.url);
});
