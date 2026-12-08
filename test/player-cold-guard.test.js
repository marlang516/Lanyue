/**
 * 冷切保护回归。行为在 player-cold-guard.runner.js，这里只负责拉起。
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const path = require('node:path');

test('冷切等新流时不自动交接；后台节能暂停静音备用元素后仍切到点的那首', () => {
  const runner = path.join(__dirname, 'player-cold-guard.runner.js');
  const r = spawnSync(process.execPath, ['--experimental-strip-types', runner], {
    encoding: 'utf8',
    cwd: path.join(__dirname, '..'),
  });
  assert.equal(r.status, 0, `${r.stdout || ''}\n${r.stderr || ''}`);
  assert.match(r.stdout || '', /player cold guard runner ok/);
});
