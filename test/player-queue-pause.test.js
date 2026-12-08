/**
 * 播放核心回归：取流中暂停、删当前曲 / 清空队列、换音质后进度、换源失败留原路、
 * 列表循环单曲、续播进度、恢复播放清错误。断言在带类型剥离的 player-queue-pause.runner.js。
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const path = require('node:path');

test('暂停作废在飞的切歌；删当前曲和清空队列后不再响旧歌；换源失败原路继续', () => {
  const runner = path.join(__dirname, 'player-queue-pause.runner.js');
  const r = spawnSync(process.execPath, ['--experimental-strip-types', runner], {
    encoding: 'utf8',
    cwd: path.join(__dirname, '..'),
  });
  assert.equal(r.status, 0, `${r.stdout || ''}\n${r.stderr || ''}`);
  assert.match(r.stdout, /player queue pause runner ok/);
});
