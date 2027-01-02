import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

/**
 * 并发闸门（m-11）：流式取流要有一个「同时最多几条上游连接」的上限。
 * 这里只钉语义：拿不到就 false（不排队）、release 可重复调用不越界。
 */
const require = createRequire(import.meta.url);
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const { createGate } = require(path.join(ROOT, 'src/utils/concurrencyGate.js'));

test('达到上限后 tryAcquire 返回 false，且不改变计数', () => {
  const gate = createGate(2);
  assert.equal(gate.tryAcquire(), true);
  assert.equal(gate.tryAcquire(), true);
  assert.equal(gate.active(), 2);
  assert.equal(gate.tryAcquire(), false);
  assert.equal(gate.active(), 2, '拒绝时不能把计数加上去');
});

test('release 归还名额，重复 release 不会把计数压成负数', () => {
  const gate = createGate(1);
  assert.equal(gate.tryAcquire(), true);
  gate.release();
  assert.equal(gate.active(), 0);
  gate.release();
  assert.equal(gate.active(), 0, '多余的 release 必须被钳制');
  assert.equal(gate.tryAcquire(), true);
});

test('非法上限退化为 1（fail-closed，不是无限）', () => {
  assert.equal(createGate(0).max, 1);
  assert.equal(createGate(-3).max, 1);
  assert.equal(createGate('x').max, 1);
  const g = createGate(0);
  assert.equal(g.tryAcquire(), true);
  assert.equal(g.tryAcquire(), false);
});
test('createLimiter：排队执行且并发不超过上限，结果按调用顺序返回', async () => {
  const { createLimiter } = require(path.join(ROOT, 'src/utils/concurrencyGate.js'));
  const limiter = createLimiter(2);
  let active = 0;
  let peak = 0;
  const task = (n) => limiter.run(async () => {
    active += 1;
    peak = Math.max(peak, active);
    await new Promise((r) => setTimeout(r, 10));
    active -= 1;
    return n;
  });
  const out = await Promise.all([1, 2, 3, 4, 5].map(task));
  assert.deepStrictEqual(out, [1, 2, 3, 4, 5]);
  assert.strictEqual(peak, 2);
  assert.strictEqual(limiter.active(), 0);
  assert.strictEqual(limiter.max, 2);
});
