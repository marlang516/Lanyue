'use strict';
/**
 * 零依赖属性测试工具（确定性种子 + 反例收缩）。
 *
 * 仓库的测试只能靠 node --test 跑，不引入 fast-check 之类的额外依赖；
 * 这里用 ~150 行提供性质测试需要的最小能力：
 *   - 种子化伪随机数（mulberry32）：失败时能按 seed 精确复现；
 *   - 组合生成器：integer / boolean / pick / oneOf / string / array /
 *     tuple / record；
 *   - 反例收缩：失败后把输入缩到尽量小，报告里给最小反例与触发断言。
 *
 * 用法：
 *   const { property, integer, array } = require('./helpers/property');
 *   test('性质名', () => {
 *     property('性质名', array(integer(0, 9), { max: 5 }), (xs) => {
 *       // assert 不成立就抛错；失败时自动打印 seed / 最小反例
 *     }, { seed: 20261230, runs: 100 });
 *   });
 */

const { inspect } = require('node:util');

const DEFAULT_SEED = 0x5eed1234;
const DEFAULT_RUNS = 100;

/** 32 位确定性 PRNG（mulberry32），返回 [0, 1) 的浮点数。 */
function createRng(seed) {
  let state = (Number(seed) >>> 0) || 0x9e3779b9;
  return function next() {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** 把基础种子和运行序号混成互不相关的每轮种子。 */
function runSeed(baseSeed, index) {
  const x = Math.imul((baseSeed ^ (index + 0x9e3779b9)) | 0, 0x85ebca6b);
  const y = Math.imul(x ^ (x >>> 13), 0xc2b2ae35);
  return ((y ^ (y >>> 16)) >>> 0) || 1;
}

/** 生成器 = { sample(rng), shrink(value) }。shrink 返回更小的候选值数组。 */
function makeGen(sample, shrink) {
  return Object.freeze({ sample, shrink: shrink || (() => []) });
}

function uniqueCandidates(list) {
  const seen = new Set();
  const out = [];
  for (const value of list) {
    const key = inspect(value, { depth: 4, maxArrayLength: 20 });
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(value);
  }
  return out;
}

function integer(min, max) {
  if (!Number.isInteger(min) || !Number.isInteger(max) || min > max) {
    throw new Error(`integer 生成器参数非法: ${min}..${max}`);
  }
  const target = min <= 0 && max >= 0 ? 0 : min;
  return makeGen(
    (rng) => min + Math.floor(rng() * (max - min + 1)),
    (v) => {
      if (v === target) return [];
      const out = [target];
      if (v !== target && v - 1 !== v) {
        const next = v > target ? v - 1 : v + 1;
        if (next !== target) out.push(next);
      }
      return uniqueCandidates(out);
    }
  );
}

function boolean() {
  return makeGen((rng) => rng() < 0.5, (v) => (v ? [false] : []));
}

function constant(value) {
  return makeGen(() => value, () => []);
}

function pick(values) {
  if (!Array.isArray(values) || values.length === 0) {
    throw new Error('pick 需要非空数组');
  }
  const items = values.slice();
  return makeGen(
    (rng) => items[Math.floor(rng() * items.length)],
    (v) => {
      const i = items.indexOf(v);
      return i > 0 ? [items[0]] : [];
    }
  );
}

function oneOf(gens) {
  if (!Array.isArray(gens) || gens.length === 0) throw new Error('oneOf 需要非空数组');
  return makeGen(
    (rng) => gens[Math.floor(rng() * gens.length)].sample(rng),
    (v) => {
      const out = [];
      for (const g of gens) {
        try {
          out.push(...g.shrink(v));
        } catch (_e) {
          // 值形状不属于这个分支时跳过
        }
      }
      return uniqueCandidates(out);
    }
  );
}

const DEFAULT_ALPHABET = 'abcXYZ0123 -_.<>:"/\\|?*#%[](){}~!@$^&+=,;\'中文日本語\t\n';

function string({ minLength = 0, maxLength = 12, alphabet = DEFAULT_ALPHABET } = {}) {
  const chars = Array.from(alphabet);
  if (!chars.length) throw new Error('string 生成器的 alphabet 不能为空');
  const sample = (rng) => {
    const len = minLength + Math.floor(rng() * (maxLength - minLength + 1));
    let out = '';
    for (let i = 0; i < len; i++) out += chars[Math.floor(rng() * chars.length)];
    return out;
  };
  const shrink = (v) => {
    const arr = Array.from(v);
    if (arr.length <= minLength) return [];
    const out = [];
    const half = arr.slice(0, Math.max(minLength, Math.floor(arr.length / 2))).join('');
    if (half.length >= minLength) out.push(half);
    out.push(arr.slice(0, arr.length - 1).join(''));
    out.push(arr.slice(1).join(''));
    for (let i = 0; i < arr.length - minLength && i < 8; i++) {
      out.push(arr.slice(0, i).concat(arr.slice(i + 1)).join(''));
    }
    return uniqueCandidates(out).filter((s) => s.length >= minLength);
  };
  return makeGen(sample, shrink);
}

function array(elem, { min = 0, max = 5 } = {}) {
  if (min < 0 || max < min) throw new Error(`array 生成器参数非法: ${min}..${max}`);
  const sample = (rng) => {
    const len = min + Math.floor(rng() * (max - min + 1));
    const out = [];
    for (let i = 0; i < len; i++) out.push(elem.sample(rng));
    return out;
  };
  const shrink = (v) => {
    const out = [];
    if (v.length > min) {
      for (let i = 0; i < v.length && out.length < 12; i++) {
        out.push(v.slice(0, i).concat(v.slice(i + 1)));
      }
      if (v.length > min + 1) {
        out.push(v.slice(0, Math.max(min, Math.floor(v.length / 2))));
      }
    }
    for (let i = 0; i < v.length; i++) {
      for (const sx of elem.shrink(v[i])) {
        const next = v.slice();
        next[i] = sx;
        out.push(next);
      }
    }
    return uniqueCandidates(out);
  };
  return makeGen(sample, shrink);
}

function tuple(gens) {
  const sample = (rng) => gens.map((g) => g.sample(rng));
  const shrink = (v) => {
    const out = [];
    for (let i = 0; i < gens.length; i++) {
      for (const sx of gens[i].shrink(v[i])) {
        const next = v.slice();
        next[i] = sx;
        out.push(next);
      }
    }
    return uniqueCandidates(out);
  };
  return makeGen(sample, shrink);
}

function record(shape) {
  const keys = Object.keys(shape);
  const gens = keys.map((k) => shape[k]);
  const base = tuple(gens);
  const sample = (rng) => {
    const vals = base.sample(rng);
    const out = {};
    keys.forEach((k, i) => { out[k] = vals[i]; });
    return out;
  };
  const shrink = (v) => {
    const vals = keys.map((k) => v[k]);
    return base.shrink(vals).map((cand) => {
      const out = {};
      keys.forEach((k, i) => { out[k] = cand[i]; });
      return out;
    });
  };
  return makeGen(sample, shrink);
}

function map(gen, fn, shrinkFn) {
  return makeGen(
    (rng) => fn(gen.sample(rng)),
    shrinkFn ? (v) => shrinkFn(v, gen) : () => []
  );
}

/** 从生成器里抽 n 个样例（调试或构造固定夹具用）。 */
function sample(gen, n, seed = DEFAULT_SEED) {
  const rng = createRng(seed);
  const out = [];
  for (let i = 0; i < n; i++) out.push(gen.sample(rng));
  return out;
}

/**
 * 断言一条性质对生成器抽出的所有输入成立。
 * 失败时先收缩反例，再抛出带 seed / 最小反例 / 原始断言的错误。
 */
function property(name, gen, check, opts = {}) {
  const seed = opts.seed == null ? DEFAULT_SEED : (Number(opts.seed) >>> 0);
  const runs = opts.runs == null ? DEFAULT_RUNS : Number(opts.runs);
  if (!Number.isInteger(runs) || runs <= 0) throw new Error(`property runs 非法: ${runs}`);

  for (let i = 0; i < runs; i++) {
    const rSeed = runSeed(seed, i);
    const value = gen.sample(createRng(rSeed));
    try {
      check(value);
    } catch (firstErr) {
      let best = value;
      let bestErr = firstErr;
      for (let step = 0; step < 80; step++) {
        let improved = false;
        for (const cand of gen.shrink(best)) {
          try {
            check(cand);
          } catch (e2) {
            best = cand;
            bestErr = e2;
            improved = true;
            break;
          }
        }
        if (!improved) break;
      }
      const detail = bestErr && bestErr.message ? bestErr.message : String(bestErr);
      const err = new Error(
        `性质失败：${name}\n` +
        `  seed=${seed} run=${i}（子种子 ${rSeed}）\n` +
        `  最小反例：${inspect(best, { depth: 6, maxArrayLength: 30, breakLength: 120 })}\n` +
        `  原始断言：${detail}`
      );
      err.cause = bestErr;
      throw err;
    }
  }
}

/** 对象式 PRNG 兼容层：供既有 property-invariants.test.js 使用。 */
function makeRng(seed) {
  const next = createRng(seed);
  return {
    next,
    int(min, max) {
      return min + Math.floor(next() * (max - min + 1));
    },
    pick(arr) {
      return arr[Math.floor(next() * arr.length)];
    },
    bool() {
      return next() < 0.5;
    },
  };
}

/** 固定种子列表逐条运行；失败时在消息里附上 seed 便于重放。 */
function forAll(name, seeds, gen, check) {
  for (const seed of seeds) {
    const rng = makeRng(seed);
    const sample = gen(rng, seed);
    try {
      check(sample, rng, seed);
    } catch (e) {
      if (e && typeof e === 'object') {
        e.message = `[property ${name}] seed=${seed}: ${e.message}`;
      }
      throw e;
    }
  }
}

function seedList(n, base = 1) {
  return Array.from({ length: n }, (_, i) => base + i);
}

module.exports = {
  createRng,
  makeRng,
  forAll,
  seedList,
  DEFAULT_SEED,
  DEFAULT_RUNS,
  integer,
  boolean,
  constant,
  pick,
  oneOf,
  string,
  array,
  tuple,
  record,
  map,
  sample,
  property,
};
