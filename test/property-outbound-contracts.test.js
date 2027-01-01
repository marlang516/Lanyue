/**
 * 性质测试：DTO 归一化 / 历史排序白名单的不变量。
 *
 * 对应历史修复：异常字段污染下载队列（1.1.2）、历史排序 SQL 注入面
 * （historySort 字面量白名单）。
 *   P3 normalizeSong / normalizeTrackResult：幂等、返回类型稳定、不改入参；
 *   P4 historySort：任意垃圾输入都落回白名单内的字面量，且归一化幂等。
 */

const test = require('node:test');
const assert = require('node:assert/strict');

const { property, integer, pick, string, record, boolean, oneOf } = require('./helpers/property');
const { isSongLike, normalizeSong, isTrackSuccess, normalizeTrackResult } = require('../src/shared/dto');
const {
  HISTORY_SORTS,
  HISTORY_SORT_KEYS,
  normalizeHistorySort,
  resolveSortOrder,
} = require('../src/shared/historySort');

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
