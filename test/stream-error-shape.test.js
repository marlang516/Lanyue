/**
 * 取流失败形状契约：`{ error, code, fatal }`（见 src/api/services/streamFailure.js 头注）
 *
 * 此前有一批分支漏了字段：
 *   - kugou `{ error: '缺少歌曲 hash', fatal: true }` 有 fatal 无 code；
 *   - 用户音源 runtime / LX 取流四处裸 `{ error }`；
 *   - gateway / resolveTrackService 有 code 无 fatal。
 * 它们进 classifier 后全部落到 UNKNOWN 默认桶，换源/重试判断失去依据。
 *
 * 这里既钉住工厂 fail() 本身，也在源码层扫一遍取流模块：
 *   - 任何返回带 error 的对象字面量都必须带 code（或来自 AppError 展开）；
 *   - 任何字面 code 都必须在 ERROR_CODES ∪ EXTRA_CODE_CATEGORY 里。
 * 下一个漏字段的分支会被这份测试直接抓住。
 */

const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

const { ERROR_CODES, fail } = require('../src/shared/errors');
const { EXTRA_CODE_CATEGORY } = require('../src/api/services/streamFailure');
const { createPlatformGateway } = require('../src/api/gateway');
const kugou = require('../src/api/platforms/kugou');

const ROOT = path.join(__dirname, '..');
const KNOWN_CODES = new Set([
  ...Object.keys(ERROR_CODES),
  ...EXTRA_CODE_CATEGORY.keys(),
]);

/** 取流失败会流向渲染层的模块 */
const STREAM_ERROR_FILES = [
  'src/api/gateway.js',
  'src/api/services/resolveTrackService.js',
  'src/api/sourcePlugins/runtime.js',
  'src/api/sourcePlugins/lxSearchPlugin.js',
  ...fs.readdirSync(path.join(ROOT, 'src/api/platforms'))
    .filter((f) => f.endsWith('.js'))
    .map((f) => `src/api/platforms/${f}`),
];

function readSrc(rel) {
  return fs.readFileSync(path.join(ROOT, rel), 'utf8');
}

test('fail: 产出统一的 { error, code, fatal }，fatal 缺省 true，额外字段透传', () => {
  const plain = fail('BAD_PARAMS', '缺少参数');
  assert.deepStrictEqual(plain, { error: '缺少参数', code: 'BAD_PARAMS', fatal: true });

  const retryable = fail('FETCH_FAILED', '网络抖动', { fatal: false, status: 403 });
  assert.deepStrictEqual(retryable, {
    error: '网络抖动', code: 'FETCH_FAILED', fatal: false, status: 403,
  });
});

test('返回带 error 的对象字面量必须带 code', () => {
  const missing = [];
  for (const rel of STREAM_ERROR_FILES) {
    const src = readSrc(rel);
    for (const m of src.matchAll(/return\s*\{([\s\S]{0,800}?)\}\s*;/g)) {
      const body = m[1];
      if (!/\berror\s*:/.test(body)) continue;
      if (/\.\.\.\s*AppError\./.test(body)) continue; // 展开自带 code/fatal
      if (!/\bcode\s*:/.test(body)) missing.push(`${rel}: ${body.trim().slice(0, 120)}`);
    }
  }
  assert.deepStrictEqual(missing, [], `以下取流失败分支没带 code：\n${missing.join('\n')}`);
});

test('字面 code 必须在码表内（ERROR_CODES ∪ EXTRA_CODE_CATEGORY）', () => {
  const unknown = [];
  for (const rel of STREAM_ERROR_FILES) {
    const src = readSrc(rel);
    for (const m of src.matchAll(/return\s*\{([\s\S]{0,800}?)\}\s*;/g)) {
      const body = m[1];
      if (!/\berror\s*:/.test(body)) continue;
      for (const c of body.matchAll(/\bcode\s*:\s*'([A-Z_]+)'/g)) {
        if (!KNOWN_CODES.has(c[1])) unknown.push(`${rel}: ${c[1]}`);
      }
    }
    for (const m of src.matchAll(/\bfail\(\s*'([A-Z_]+)'/g)) {
      if (!KNOWN_CODES.has(m[1])) unknown.push(`${rel}: ${m[1]}`);
    }
  }
  assert.deepStrictEqual(unknown, [], `出现了码表里没有的取流错误码：\n${unknown.join('\n')}`);
});

test('kugou 缺 hash 的取流失败带 code 且 fatal', async () => {
  const r = await kugou.getUrl('', 'standard');
  assert.strictEqual(r.code, 'BAD_PARAMS');
  assert.strictEqual(r.fatal, true);
  assert.ok(r.error);
});

test('gateway 出口：插件抛异常时塌缩出的失败仍带 code/fatal', async () => {
  const plugin = {
    name: '桩平台',
    async getUrl() { throw new Error('boom'); },
  };
  const gateway = createPlatformGateway({
    registry: { get: () => plugin, getCapabilities: () => ({}) },
    getCookie: () => '',
  });
  const out = await gateway.getUrl('stub', 'x', 'high');
  assert.strictEqual(out.code, 'INTERNAL_ERROR');
  assert.strictEqual(out.fatal, true);
  assert.match(String(out.error), /取流异常/);
});

test('gateway 出口：未知数据源的失败带 code/fatal', async () => {
  const gateway = createPlatformGateway({
    registry: { get: () => null, getCapabilities: () => ({}) },
    getCookie: () => '',
  });
  const out = await gateway.getUrl('nope', 'x', 'high');
  assert.strictEqual(out.code, 'UNKNOWN_SOURCE');
  assert.strictEqual(out.fatal, true);
});
