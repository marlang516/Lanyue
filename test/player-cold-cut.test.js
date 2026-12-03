/**
 * 生产播放器（Vue）冷切歌：邻居还没预热好时不掐掉正在听的那首。
 * 断言在带类型剥离的 player-cold-cut.runner.js。
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const path = require('node:path');

test('冷切歌：新流 play() 成功前不换当前元素的 src，失败则标题与声音留在当前这首', () => {
  const runner = path.join(__dirname, 'player-cold-cut.runner.js');
  const r = spawnSync(process.execPath, ['--experimental-strip-types', runner], {
    encoding: 'utf8',
    cwd: path.join(__dirname, '..'),
  });
  assert.equal(r.status, 0, `${r.stdout || ''}\n${r.stderr || ''}`);
  assert.match(r.stdout, /player cold cut runner ok/);
});
