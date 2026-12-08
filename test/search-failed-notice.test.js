/**
 * 全部平台搜索：挂掉的源要能点名。
 * 不打网络，也不走 doSearch（那会发 IPC）。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { register } from 'node:module';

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

const { readFailedSources, failedSourceNotice } = await import('../src/renderer/app/stores/search.ts');

test('readFailedSources 只留非空平台 id，并去重', () => {
  assert.deepEqual(readFailedSources(null), []);
  assert.deepEqual(readFailedSources({}), []);
  assert.deepEqual(readFailedSources({ failed: 'qq' }), []);
  assert.deepEqual(readFailedSources({ failed: ['qq', '', 'qq', ' kugou '] }), ['qq', 'kugou']);
});

test('有失败源时文案点名，不把整次搜索写成失败', () => {
  const ids = readFailedSources({ failed: ['qq'] });
  const notice = failedSourceNotice(ids);
  assert.match(notice, /QQ|qq/);
  assert.doesNotMatch(notice, /^搜索失败$/);
  assert.equal(ids.length > 0 && notice.length > 0, true);
});


