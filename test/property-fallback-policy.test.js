/**
 * 性质测试：换源排除策略（src/api/services/fallbackPolicy.js）的纯函数不变量。
 *
 * 对应历史修复：用户可勾选「不参与换源的平台」（prefs 可能被旧备份/手改写成
 * 对象映射或垃圾值），以及「本源取流永远不受排除清单影响」的边界。
 *   P1 normalizeDisabledPlatforms：任意输入不抛错，结果只含非空去空白字符串，且幂等；
 *   P2 filterDisabledCandidates：不修改入参、保持顺序，只滤掉命中禁用集合的平台，
 *      缺 source 的畸形候选原样保留交由主循环处理。
 */

const test = require('node:test');
const assert = require('node:assert/strict');

const { property, array, pick, string, oneOf, record } = require('./helpers/property');
const {
  normalizeDisabledPlatforms,
  filterDisabledCandidates,
} = require('../src/api/services/fallbackPolicy');

test('性质：normalizeDisabledPlatforms 对任意脏输入安全、收敛为 Set<string> 且幂等', () => {
  const value = oneOf([
    array(string({ minLength: 0, maxLength: 8, alphabet: 'abcXYZ0123 -_' }), { max: 5 }),
    pick([null, undefined, 0, 'str', true]),
    record({ qq: pick([true, false, 1, 0, null]), kugou: pick([true, false]) }),
    array(array(string({ minLength: 1, maxLength: 3, alphabet: 'abc' }), { max: 2 }), { max: 2 }),
  ]);
  property('normalizeDisabledPlatforms 不变量', value, (raw) => {
    const set = normalizeDisabledPlatforms(raw);
    assert.ok(set instanceof Set);
    for (const item of set) {
      assert.equal(typeof item, 'string');
      assert.ok(item.length > 0 && item === item.trim(), `非法平台 id: ${JSON.stringify(item)}`);
    }
    const again = normalizeDisabledPlatforms([...set]);
    assert.deepEqual([...again].sort(), [...set].sort(), '从集合再归一化应得到同一集合');
  }, { seed: 20261300, runs: 250 });
});

test('性质：filterDisabledCandidates 只过滤禁用源、保序且不修改入参', () => {
  const candGen = record({
    source: pick(['qq', 'netease', 'kugou', 'kuwo', '', undefined]),
    id: string({ minLength: 0, maxLength: 4, alphabet: 'abc012' }),
  });
  property('filterDisabledCandidates 不变量', array(candGen, { min: 0, max: 6 }), (cands) => {
    const disabled = new Set(['qq', 'kugou']);
    const snapshot = cands.map((c) => ({ ...c }));
    const out = filterDisabledCandidates(cands, disabled);
    assert.deepEqual(cands, snapshot, '不得修改入参');
    const expected = cands.filter((c) => !c || !c.source || !disabled.has(c.source));
    assert.deepEqual(out, expected, '过滤结果与模型不一致');
    for (const c of out) {
      if (c && c.source) assert.equal(disabled.has(c.source), false, `禁用平台漏过: ${c.source}`);
    }
    const empty = filterDisabledCandidates(cands, new Set());
    assert.equal(empty, cands, '空禁用集合应原引用返回');
  }, { seed: 20261301, runs: 200 });
});
