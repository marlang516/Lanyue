/**
 * 听歌记录接线守卫：tracker 行为 runner、播放器桥接、设置页与主进程接线。
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const ROOT = path.join(__dirname, '..');
const { readSettingsStore } = require('./helpers/settingsStoreSource.js');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

function runRunner(name, marker) {
  const r = spawnSync(process.execPath, ['--experimental-strip-types', path.join(__dirname, name)], {
    encoding: 'utf8',
    cwd: ROOT,
  });
  assert.equal(r.status, 0, `${r.stdout || ''}\n${r.stderr || ''}`);
  assert.match(r.stdout, new RegExp(marker));
}

test('scrobble tracker：阈值 / 跳进度 / 暂停 / 单曲循环 / 短曲', () => {
  runRunner('scrobble-tracker.runner.js', 'scrobble tracker runner ok');
});

test('player store 真正把播放事件转成 scrobbleTrack 调给主进程', () => {
  runRunner('player-scrobble.runner.js', 'player scrobble runner ok');
});

test('设置页与 store 接上听歌记录面板，凭证草稿不写进持久化偏好', () => {
  const store = readSettingsStore();
  const view = read('src/renderer/app/views/SettingsView.vue');
  for (const fn of ['saveScrobble', 'changeScrobbleEnabled', 'connectLastfm', 'finishLastfmAuth',
    'disconnectLastfm', 'connectListenbrainz', 'disconnectListenbrainz', 'openScrobbleLink']) {
    assert.match(store, new RegExp(`export async function ${fn}|export async function ${fn}\\b`), `缺少 ${fn}`);
    assert.match(view, new RegExp(fn), `设置页未调用 ${fn}`);
  }
  assert.match(view, /settings\.tab === 'scrobble'/);
  assert.match(store, /id: 'scrobble'/);
  // 界面只走 scrobble-* 专用通道读状态，不用通用 getPref 读凭证
  assert.doesNotMatch(store, /getPref\([^)]*lastfm|getPref\([^)]*listenbrainz/);
});

test('主进程 IPC 已装配且凭证键在 SECRET_KEYS', () => {
  assert.match(read('src/main/ipc/index.js'), /require\('\.\/scrobble'\)\.register\(\)/);
  const schema = require('../src/shared/prefSchema.mjs');
  for (const k of ['lastfmApiSecret', 'lastfmSessionKey', 'listenbrainzToken']) {
    assert.ok(schema.SECRET_PREF_KEYS.has(k), `${k} 必须是 schema 里的凭证键`);
  }
  assert.match(read('src/utils/prefs.js'), /SECRET_KEYS = SECRET_PREF_KEYS/, '凭证键清单必须从 schema 派生');
  const { CHANNELS, METHODS } = require('../src/shared/ipcContract');
  for (const ch of ['scrobble-status', 'scrobble-save', 'scrobble-lastfm-auth-start',
    'scrobble-lastfm-auth-finish', 'scrobble-lastfm-disconnect',
    'scrobble-listenbrainz-connect', 'scrobble-listenbrainz-disconnect', 'scrobble-track']) {
    assert.ok((CHANNELS[ch] && CHANNELS[ch].invoke || []).includes('main'), `${ch} 未声明 invoke:main`);
  }
  assert.equal(METHODS.scrobbleTrack, 'scrobble-track');
});
