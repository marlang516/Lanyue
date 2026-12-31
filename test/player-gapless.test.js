/**
 * 生产播放器（Vue）无缝播放。
 * player.ts 是 TypeScript，断言在带类型剥离的 player-gapless.runner.js。
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const path = require('node:path');

test('无缝播放：曲末提前静音预热下一首、交界点单路交换，关掉后不抢跑', () => {
  const runner = path.join(__dirname, 'player-gapless.runner.js');
  const r = spawnSync(process.execPath, ['--experimental-strip-types', runner], {
    encoding: 'utf8',
    cwd: path.join(__dirname, '..'),
  });
  assert.equal(r.status, 0, `${r.stdout || ''}\n${r.stderr || ''}`);
  assert.match(r.stdout, /player gapless runner ok/);
});
