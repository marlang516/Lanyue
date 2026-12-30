/**
 * 睡眠定时接线守卫：到点淡出 2 秒后暂停且不自动切下一首；「播完当前曲」在 ended 时停；
 * 取消 / 暂停中到点都不残留；选择落盘 prefs。断言在 player-sleep-timer.runner.js。
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const path = require('node:path');

test('睡眠定时：到点淡出后暂停、播完当前曲、取消与落盘', () => {
  const runner = path.join(__dirname, 'player-sleep-timer.runner.js');
  const r = spawnSync(process.execPath, ['--experimental-strip-types', runner], {
    encoding: 'utf8',
    cwd: path.join(__dirname, '..'),
  });
  assert.equal(r.status, 0, `${r.stdout || ''}\n${r.stderr || ''}`);
  assert.match(r.stdout, /player sleep timer runner ok/);
});
