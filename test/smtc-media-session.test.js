/**
 * 系统媒体控制（SMTC / 音量 OSD / 锁屏媒体卡）+ 任务栏缩略图按钮接线守卫。
 *
 * 行为断言在 smtc-media-session.runner.js；这里拉起它，并钉住主进程和
 * 渲染层的关键接线，防止以后重构时把已接好的系统集成删掉。
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const ROOT = path.join(__dirname, '..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

test('SMTC 纯判据：进度、幂等动作、seek 夹取、推送节流', () => {
  const runner = path.join(__dirname, 'smtc-media-session.runner.js');
  const r = spawnSync(process.execPath, ['--experimental-strip-types', runner], {
    encoding: 'utf8',
    cwd: ROOT,
  });
  assert.equal(r.status, 0, `${r.stdout || ''}\n${r.stderr || ''}`);
  assert.match(r.stdout, /smtc media session runner ok/);
  assert.match(r.stdout, /smtc artwork runner ok/);
});

test('outputSync 把进度、seek 与幂等动作接到 navigator.mediaSession', () => {
  const src = read('src/renderer/app/core/outputSync.ts');
  assert.match(src, /setPositionState\(/, '需要把播放进度推给系统媒体卡');
  assert.match(src, /resolveMediaAction\(action, player\.playing\)/, 'play/pause 必须按当前状态判意图');
  assert.match(src, /set\('seekbackward'/, '系统媒体卡快退按钮');
  assert.match(src, /set\('seekforward'/, '系统媒体卡快进按钮');
  assert.match(src, /set\('stop'/, 'stop 动作');
  assert.match(src, /buildPositionState\(/, '进度状态要先过合法性判据');
  assert.match(src, /clampSeekTarget\(/, 'seek 目标要夹在曲目范围内');
});

test('Windows AUMID 与安装包 appId 一致（SMTC 身份）', () => {
  const cfg = read('build/config.cjs');
  const appId = cfg.match(/appId:\s*'([^']+)'/)?.[1];
  assert.ok(appId, 'build/config.cjs 缺 appId');
  const main = read('src/main/index.js');
  assert.match(main, new RegExp(`setAppUserModelId\\('${appId.replace(/\./g, '\\.')}'\\)`),
    'main/index.js 的 setAppUserModelId 必须与打包 appId 一致');
});

test('任务栏缩略图按钮接线：主进程初始化 + IPC 播放态驱动', () => {
  const main = read('src/main/index.js');
  assert.match(main, /thumbar\.init\(\{[\s\S]*?getMainWindow:/);
  assert.match(main, /taskbarControls:\s*thumbar/);
  const ipc = read('src/main/ipc/index.js');
  assert.match(ipc, /thumbar\.update\(playState\)/, 'tray-update-play-state 应同时刷新缩略图按钮');
});

test('Windows 上媒体键不抢注 globalShortcut，让 SMTC 接管', () => {
  const gs = read('src/main/globalShortcuts.js');
  assert.match(gs, /registerableBindings\(/, 'globalShortcuts 必须按平台过滤媒体键');
  const acc = require('../src/shared/accelerators.js');
  assert.ok(typeof acc.registerableBindings === 'function');
  for (const key of ['MediaPlayPause', 'MediaPreviousTrack', 'MediaNextTrack', 'MediaStop']) {
    assert.ok(acc.MEDIA_KEY_ACCELERATORS.has(key), `缺少媒体键 ${key}`);
  }
});
