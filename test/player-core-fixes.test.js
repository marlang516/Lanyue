/**
 * 播放核心竞态回归。行为在 player-core-fixes.runner.js；这里只负责拉起，并钉住队列抽屉的调用方式。
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { spawnSync } = require('node:child_process');
const path = require('node:path');

test('队尾、冷切、音质、换列表、换源、清空输出、歌词预热、超时文案', () => {
  const drawer = fs.readFileSync(
    path.join(__dirname, '../src/renderer/app/components/player/PlayQueueDrawer.vue'),
    'utf8',
  );
  assert.match(drawer, /void playSong\(song,\s*\{\s*index:\s*i\s*\}\)/);
  assert.match(drawer, /reorderQueue\(from,\s*i\)/);
  assert.doesNotMatch(drawer, /player\.queueIdx\s*=\s*i/);

  const runner = path.join(__dirname, 'player-core-fixes.runner.js');
  const r = spawnSync(process.execPath, ['--experimental-strip-types', runner], {
    encoding: 'utf8',
    cwd: path.join(__dirname, '..'),
  });
  assert.equal(r.status, 0, `${r.stdout || ''}\n${r.stderr || ''}`);
  assert.match(r.stdout || '', /player core fixes runner ok/);
});
