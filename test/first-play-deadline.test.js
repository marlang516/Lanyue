import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { register } from 'node:module';

/**
 * 首播截止时间（2026-12-12 评审 m-2）。
 *
 * 换源有 10s 兜底，首播此前是裸 `await`：取流 IPC 不返回时 player.loading
 * 永真，暂停与换源都被同一守卫挡住。这里钉住「首播也有截止」，并确认
 * awaitWithin 到期确实交回 fallback（而不是把调用方一起挂住）。
 */
register(new URL('./esm-ts-resolve.mjs', import.meta.url).href, { parentURL: import.meta.url });

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const mod = await import(new URL('../src/renderer/app/core/playerSourceBadge.ts', import.meta.url).href);
const {
  FIRST_PLAY_DEADLINE_MS,
  firstPlayDeadlineMs,
  _setFirstPlayDeadlineForTest,
  awaitWithin,
} = mod;

test('首播期限默认 30s，且比换源期限宽', () => {
  _setFirstPlayDeadlineForTest(0);
  assert.equal(firstPlayDeadlineMs(), FIRST_PLAY_DEADLINE_MS);
  assert.ok(FIRST_PLAY_DEADLINE_MS >= 20000, '首播要允许慢网完整握手，不能比换源还短');
});

test('测试钩子可收短首播期限，清零即恢复默认', () => {
  _setFirstPlayDeadlineForTest(50);
  assert.equal(firstPlayDeadlineMs(), 50);
  _setFirstPlayDeadlineForTest(0);
  assert.equal(firstPlayDeadlineMs(), FIRST_PLAY_DEADLINE_MS);
});

test('awaitWithin 到期交回 fallback，永不 resolve 的取流不会挂住调用方', async () => {
  const hung = new Promise(() => {});
  const r = await awaitWithin(hung, 20, { error: 'timeout' });
  assert.deepEqual(r, { error: 'timeout' });
});

test('player.ts 的非换源分支也走 awaitWithin（源码级守卫）', () => {
  const src = fs.readFileSync(path.join(ROOT, 'src/renderer/app/stores/player.ts'), 'utf8');
  assert.match(src, /firstPlayDeadlineMs\(\)/,
    'player.ts 必须引用首播期限；否则首播又是一条无截止的裸 await');
  assert.match(src, /:\s*await awaitWithin\(pending, firstPlayDeadlineMs\(\)/,
    '非 switching 分支必须包在 awaitWithin 里');
});