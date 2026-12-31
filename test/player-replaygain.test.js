/**
 * ReplayGain 播放链路守卫：断言在 test/player-replaygain.runner.js
 * （带标签曲目增益生效、切换模式即时生效、无标签不调整、峰值钳制、与音量滑杆互不覆盖）。
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const path = require('node:path');

test('ReplayGain：带标签曲目增益生效、切换模式即时生效、无标签/峰值钳制正确', () => {
  const runner = path.join(__dirname, 'player-replaygain.runner.js');
  const r = spawnSync(process.execPath, ['--experimental-strip-types', runner], {
    encoding: 'utf8',
    cwd: path.join(__dirname, '..'),
  });
  assert.equal(r.status, 0, `${r.stdout || ''}\n${r.stderr || ''}`);
  assert.match(r.stdout, /player replaygain runner ok/);
});
