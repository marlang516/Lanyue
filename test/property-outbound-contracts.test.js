/**
 * 性质测试：出网脱敏 / DTO 归一化 / 历史排序白名单的不变量。
 *
 * 对应历史修复：出站路径泄漏（SECURITY.md §5，本地路径与凭据不得随工具返回值/
 * 状态段发给厂商）、异常字段污染下载队列（1.1.2）、历史排序 SQL 注入面
 * （historySort 字面量白名单）。
 *   P1 scrubOutbound：任意嵌套对象剥完不含 LEAK_KEYS，安全键原样保留，幂等且不改入参；
 *   P2 scrubToolText：坏 JSON 输出空串，好 JSON 往返后仍无泄漏键；
 *   P3 normalizeSong / normalizeTrackResult：幂等、返回类型稳定、不改入参；
 *   P4 historySort：任意垃圾输入都落回白名单内的字面量，且归一化幂等。
 */

const test = require('node:test');
const assert = require('node:assert/strict');

const { property, array, integer, pick, string, record, boolean, oneOf } = require('./helpers/property');
const { LEAK_KEYS, scrubOutbound, scrubToolText } = require('../src/shared/outboundScrub');
const { isSongLike, normalizeSong, isTrackSuccess, normalizeTrackResult } = require('../src/shared/dto');
const {
  HISTORY_SORTS,
  HISTORY_SORT_KEYS,
  normalizeHistorySort,
  resolveSortOrder,
} = require('../src/shared/historySort');

const SENSITIVE_KEYS = LEAK_KEYS;
const SAFE_KEYS = ['title', 'artist', 'source', 'id', 'br', 'page', 'list', 'extra', 'note'];
const KEY = oneOf([pick(SENSITIVE_KEYS), pick(SAFE_KEYS)]);
const SCALAR = oneOf([
  string({ minLength: 0, maxLength: 8, alphabet: 'abcXYZ0123 中文-#?/' }),
  integer(-5, 99),
  boolean(),
  pick([null]),
]);

function containsLeakKey(value) {
  if (Array.isArray(value)) return value.some(containsLeakKey);
  if (value && typeof value === 'object') {
    for (const [k, v] of Object.entries(value)) {
      if (LEAK_KEYS.includes(k)) return true;
      if (containsLeakKey(v)) return true;
    }
  }
  return false;
}

test('性质：scrubOutbound 剥净任意嵌套的泄漏键且幂等、不改入参', () => {
  const entry = record({ key: KEY, value: SCALAR });
  const objGen = record({
    entries: array(entry, { min: 0, max: 5 }),
    nested: array(entry, { min: 0, max: 3 }),
    safeScalar: SCALAR,
  });
  property('scrubOutbound 不变量', objGen, (raw) => {
    const obj = { note: raw.safeScalar };
    for (const e of raw.entries) obj[e.key] = e.value;
    obj.nested = {};
    for (const e of raw.nested) obj.nested[e.key] = [e.value, { [e.key]: e.value }];
    const snapshot = JSON.parse(JSON.stringify(obj));
    const out = scrubOutbound(obj);
    assert.deepEqual(obj, snapshot, 'scrubOutbound 不得修改入参');
    assert.equal(containsLeakKey(out), false, `输出仍含泄漏键: ${JSON.stringify(out)}`);
    assert.deepEqual(scrubOutbound(out), out, 'scrubOutbound 应幂等');
    for (const e of raw.entries) {
      if (!LEAK_KEYS.includes(e.key) && e.key !== 'nested') {
        assert.deepEqual(out[e.key], snapshot[e.key], `安全键 ${e.key} 被误改/误删`);
      }
    }
  }, { seed: 20261280, runs: 250 });
});

test('性质：scrubToolText 对坏 JSON 返回空串，对好 JSON 不再含泄漏键', () => {
  const payload = record({
    token: string({ minLength: 1, maxLength: 10, alphabet: 'abcXYZ0123' }),
    path: string({ minLength: 1, maxLength: 10, alphabet: 'abcXYZ0123/\\' }),
    title: string({ minLength: 0, maxLength: 6, alphabet: 'abcXYZ ' }),
    list: array(record({ secret: string({ minLength: 1, maxLength: 5, alphabet: 'abcXYZ0123' }), ok: integer(0, 9) }), { min: 0, max: 3 }),
  });
  property('scrubToolText 不变量', payload, (p) => {
    const outText = scrubToolText(JSON.stringify(p));
    const parsed = JSON.parse(outText);
    assert.equal(containsLeakKey(parsed), false, `洗过的 JSON 仍含泄漏键: ${outText}`);
    assert.equal(parsed.title, p.title, '安全字段应保留');
    assert.equal(scrubToolText('not json {{{'), '', '无法解析的返回值必须清空');
    assert.equal(scrubToolText(''), '');
    assert.equal(scrubToolText(null), '');
  }, { seed: 20261281, runs: 200 });

  const polluted = scrubOutbound(JSON.parse('{"__proto__":{"polluted":1},"title":"ok"}'));
  assert.equal({}.polluted, undefined);
  assert.equal(polluted.title, 'ok');
  assert.ok(Object.prototype.hasOwnProperty.call(polluted, '__proto__'), '__proto__ 应作为普通自有属性搬运');
});

test('性质：normalizeSong / normalizeTrackResult 幂等且字段类型稳定', () => {
  const val = oneOf([
    string({ minLength: 0, maxLength: 8, alphabet: 'abcXYZ0123 ' }),
    integer(-5, 99),
    boolean(),
    pick([null]),
  ]);
  const songGen = record({
    id: val, source: val, title: val, artist: val, duration: val, album: val, cover: val,
    extra: val,
  });
  property('normalizeSong 幂等与类型稳定', songGen, (input) => {
    const snapshot = { ...input };
    const once = normalizeSong(input);
    assert.deepEqual(input, snapshot, '不得修改入参');
    assert.equal(typeof once.id, 'string');
    assert.equal(typeof once.source, 'string');
    assert.equal(typeof once.title, 'string');
    assert.equal(typeof once.artist, 'string');
    assert.equal(typeof once.album, 'string');
    assert.equal(typeof once.cover, 'string');
    assert.equal(typeof once.duration, 'number');
    assert.deepEqual(normalizeSong(once), once, 'normalizeSong 应幂等');
    assert.equal(isSongLike(once), String(once.id) !== '' && String(once.source) !== '' && String(once.title) !== '');
  }, { seed: 20261282, runs: 250 });

  const resultGen = record({
    url: oneOf([string({ minLength: 0, maxLength: 8, alphabet: 'abc0123:/' }), pick([undefined, null, 0, false])]),
    ext: oneOf([string({ minLength: 0, maxLength: 4, alphabet: 'abc123/_' }), pick([undefined, null])]),
    error: oneOf([string({ minLength: 0, maxLength: 5, alphabet: 'abc ' }), pick([undefined, null])]),
    code: oneOf([string({ minLength: 0, maxLength: 5, alphabet: 'ABC_' }), pick([undefined, null])]),
    fatal: oneOf([boolean(), pick([undefined, null])]),
    source: string({ minLength: 0, maxLength: 5, alphabet: 'abc' }),
  });
  property('normalizeTrackResult 幂等', resultGen, (input) => {
    const snapshot = { ...input };
    const once = normalizeTrackResult(input);
    assert.deepEqual(input, snapshot, '不得修改入参');
    assert.deepEqual(normalizeTrackResult(once), once, 'normalizeTrackResult 应幂等');
    if (isTrackSuccess(once)) {
      assert.equal(typeof once.url, 'string');
      assert.ok(once.ext && typeof once.ext === 'string');
    } else {
      assert.equal(typeof once.error, 'string');
      assert.equal(typeof once.code, 'string');
      assert.equal(typeof once.fatal, 'boolean');
    }
  }, { seed: 20261283, runs: 250 });
});

test('性质：historySort 对任意输入都落回白名单字面量', () => {
  const raw = oneOf([
    string({ minLength: 0, maxLength: 16, alphabet: "abcdefXYZ0123 ';DROP TABLE--_" }),
    pick(['recent', 'oldest', 'title', 'artist', 'size', '__proto__', 'constructor', '', null, undefined, 0, {}, []]),
    integer(-5, 99),
  ]);
  property('historySort 白名单不变量', raw, (input) => {
    const key = normalizeHistorySort(input);
    assert.ok(HISTORY_SORT_KEYS.includes(key), `落到白名单外: ${key}`);
    assert.equal(normalizeHistorySort(key), key, '归一化应幂等');
    const order = resolveSortOrder(input);
    assert.ok(Object.values(HISTORY_SORTS).includes(order), `ORDER BY 不是模块内字面量: ${order}`);
  }, { seed: 20261284, runs: 250 });
});
