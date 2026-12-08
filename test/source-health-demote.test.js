/**
 * 换源排序只看真实取流样本。
 * 设置页主动探测失败不得重排候选：弱网下点一次「源可用性」会把所有源一起打失败，
 * 若探测进排序窗口，用户会把还能下的源全部垫底。见 sourceHealth.js 文件头。
 */
const test = require('node:test');
const assert = require('node:assert');
const health = require('../src/utils/sourceHealth');

test('真实取流失败会把该源排到无样本源后面；探测失败不会', () => {
  health._resetForTest();
  const items = [
    { source: 'a', id: '1' },
    { source: 'b', id: '2' },
  ];

  health.recordProbeResult('a', false);
  const afterProbe = health.rankByHealth(items).map((it) => it.source);
  assert.deepStrictEqual(afterProbe, ['a', 'b']);

  health.recordResult('a', false);
  const afterDownload = health.rankByHealth(items).map((it) => it.source);
  assert.deepStrictEqual(afterDownload, ['b', 'a']);
});
