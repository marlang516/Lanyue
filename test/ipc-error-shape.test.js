/**
 * 统一 IPC 失败形状 { error, code, fatal }
 */
const test = require('node:test');
const assert = require('node:assert');

const errors = require('../src/shared/errors');
const { ERROR_CODES, fail, isIpcFailure, normalizeIpcFailure } = errors;

test('fail 三种入参形态都产出统一形状', () => {
  const a = fail(ERROR_CODES.VIP_REQUIRED, { platform: 'QQ音乐' });
  assert.strictEqual(a.code, 'VIP_REQUIRED');
  assert.strictEqual(a.fatal, true);
  assert.match(a.error, /VIP/);
  assert.strictEqual(a.platform, 'QQ音乐');

  const b = fail(ERROR_CODES.INVALID_ARGS, '非法参数');
  assert.deepStrictEqual({ error: b.error, code: b.code, fatal: b.fatal },
    { error: '非法参数', code: 'INVALID_ARGS', fatal: true });

  const c = fail(ERROR_CODES.INTERNAL_ERROR, { message: 'boom', fatal: false });
  assert.deepStrictEqual({ error: c.error, code: c.code, fatal: c.fatal },
    { error: 'boom', code: 'INTERNAL_ERROR', fatal: false });
});

test('createError / createRetryableError 兼容旧形状', () => {
  const e = errors.createError(ERROR_CODES.UNAVAILABLE, 'QQ');
  assert.strictEqual(e.code, 'UNAVAILABLE');
  assert.strictEqual(e.fatal, true);
  assert.strictEqual(e.platform, 'QQ');
  assert.ok(e.error.includes('QQ'));
  const r = errors.createRetryableError(ERROR_CODES.NETWORK_ERROR, 'QQ');
  assert.strictEqual(r.fatal, false);
  assert.strictEqual(r.code, 'NETWORK_ERROR');
});

test('normalizeIpcFailure 只补齐失败对象，不碰成功载荷', () => {
  assert.deepStrictEqual(normalizeIpcFailure({ error: 'x', fatal: true }),
    { error: 'x', fatal: true, code: 'INTERNAL_ERROR' });
  assert.deepStrictEqual(normalizeIpcFailure({ error: 'x', code: 'VIP_REQUIRED' }),
    { error: 'x', code: 'VIP_REQUIRED', fatal: true });
  const ok = { url: 'https://x/a.mp3', ext: 'mp3' };
  assert.strictEqual(normalizeIpcFailure(ok), ok);
  const product = { success: false, error: 'BAD', fatal: true };
  assert.strictEqual(normalizeIpcFailure(product), product, '带 success 的产品回包不按 IPC 失败收口');
  assert.strictEqual(isIpcFailure(ok), false);
  assert.strictEqual(isIpcFailure(null), false);
});
