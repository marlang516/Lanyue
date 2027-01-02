/**
 * 全部平台搜索：挂掉的源要能点名。
 * 不打网络，也不走 doSearch（那会发 IPC）。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { registerEsmHook } from './helpers/esmHook.mjs';

registerEsmHook(import.meta.url);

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


