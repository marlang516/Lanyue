/**
 * 切歌前预热：后面三首、同一封面不重复解码、歌词缓存按最近使用丢掉最旧的。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { register } from 'node:module';

/**
 * node 的 ESM 加载器不认渲染层的无后缀 import（./core/skipPrep），
 * 也不认没有 import attribute 的 JSON（语言包）。挂一个只做这两件事的钩子，
 * 让新层 store 能在 node 里被测到；生产模块的引用写法一个字不改。
 */
const HOOK = `
export async function resolve(specifier, context, nextResolve) {
  if (specifier.endsWith('.json')) {
    const r = await nextResolve(specifier, context);
    return { ...r, format: 'module', shortCircuit: true };
  }
  const bare = specifier.startsWith('.') && !/\\.(?:js|mjs|cjs|ts|json|node)$/.test(specifier);
  if (!bare) return nextResolve(specifier, context);
  let lastErr;
  for (const ext of ['.ts', '.js', '.mjs']) {
    try { return await nextResolve(specifier + ext, context); } catch (e) { lastErr = e; }
  }
  throw lastErr;
}
export async function load(url, context, nextLoad) {
  if (url.endsWith('.json')) {
    const { readFile } = await import('node:fs/promises');
    const { fileURLToPath } = await import('node:url');
    const text = await readFile(fileURLToPath(url), 'utf8');
    return { format: 'module', shortCircuit: true, source: 'export default ' + text + ';' };
  }
  return nextLoad(url, context);
}
`;
register('data:text/javascript,' + encodeURIComponent(HOOK), { parentURL: import.meta.url });


const { upcomingIndexes, createCoverWarmer, createLru } = await import('../src/renderer/app/core/upcomingWarm.ts');

test('顺序模式只预热后面三首，到队尾就停', () => {
  assert.deepEqual(upcomingIndexes(6, 1, 'order', 3), [2, 3, 4]);
  assert.deepEqual(upcomingIndexes(3, 2, 'order', 3), []);
});

test('列表循环最多三首，不会把当前这首再算进去', () => {
  assert.deepEqual(upcomingIndexes(3, 1, 'list-loop', 3), [2, 0]);
});

test('随机和单曲循环不猜下一首', () => {
  assert.deepEqual(upcomingIndexes(5, 1, 'shuffle', 3), []);
  assert.deepEqual(upcomingIndexes(5, 1, 'single', 3), []);
});

test('同一封面只解码一次，超出上限丢掉最早的', () => {
  const decoded = [];
  const warmer = createCoverWarmer((url) => decoded.push(url), 2);
  warmer.warm(['a', 'a', '', 'b', 'c']);
  assert.deepEqual(decoded, ['a', 'b', 'c']);
  warmer.warm(['a']);
  assert.deepEqual(decoded, ['a', 'b', 'c', 'a']);
});

test('歌词缓存保留最近使用的，超过上限丢掉最久没用的', () => {
  const cache = createLru(2);
  cache.set('a', [1]);
  cache.set('b', [2]);
  assert.deepEqual(cache.get('a'), [1]);
  cache.set('c', [3]);
  assert.equal(cache.get('b'), undefined);
  assert.deepEqual(cache.get('a'), [1]);
  assert.deepEqual(cache.get('c'), [3]);
});
