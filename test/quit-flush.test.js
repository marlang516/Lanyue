/**
 * 退出路径的落盘守卫。
 *
 * 主窗口关闭只是藏到托盘，真正的退出走 app.quit()（托盘「退出」、quitAndInstall）。
 * Electron 在 app.quit() 自行关窗时不发 window-all-closed，所以落盘逻辑必须挂在
 * will-quit 上；同时 before-quit 要先标记「正在退出」，否则窗口 close 被拦下，
 * 退出直接被取消（更新后「重启并安装」点了没反应）。
 */
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const SRC = fs.readFileSync(path.join(__dirname, '..', 'src', 'main', 'index.js'), 'utf8')
  .replace(/\/\*[\s\S]*?\*\//g, '')
  .replace(/^\s*\/\/.*$/gm, '');

function body(name) {
  const start = SRC.indexOf(`function ${name}(`);
  assert.ok(start >= 0, `缺少 ${name}()`);
  let depth = 0;
  for (let i = SRC.indexOf('{', start); i < SRC.length; i++) {
    if (SRC[i] === '{') depth++;
    else if (SRC[i] === '}' && --depth === 0) return SRC.slice(start, i + 1);
  }
  throw new Error('括号不配对');
}

test('落盘集中在 flushBeforeExit，覆盖队列 / 播放队列 / 偏好 / 历史 / 日志', () => {
  const fn = body('flushBeforeExit');
  for (const needle of ['downloadQueueEngine.dispose()', 'flushPlayQueueNow()', 'prefs.flush()', 'history.flush()', 'logger.flushSyncOnExit()']) {
    assert.ok(fn.includes(needle), `flushBeforeExit 里缺 ${needle}`);
  }
});

test('will-quit 执行落盘（app.quit() 不发 window-all-closed）', () => {
  assert.match(SRC, /app\.on\('will-quit',\s*\(\)\s*=>\s*\{\s*flushBeforeExit\(\);/);
});

test('before-quit 先标记正在退出，窗口 close 不再把退出拦成藏到托盘', () => {
  assert.match(SRC, /app\.on\('before-quit',\s*\(\)\s*=>\s*\{\s*trayMod\.markQuitting\(\);/);
});

test('window-all-closed 仍然落盘，并保留 macOS 不退出的约定', () => {
  const i = SRC.indexOf("app.on('window-all-closed'");
  assert.ok(i >= 0);
  const seg = SRC.slice(i, i + 200);
  assert.match(seg, /flushBeforeExit\(\);/);
  assert.match(seg, /process\.platform !== 'darwin'\) app\.quit\(\)/);
});

test('SIGINT / SIGTERM 走 app.quit()，而不是直接退出进程', () => {
  assert.match(SRC, /\['SIGINT', 'SIGTERM'\]/);
  assert.match(SRC, /process\.on\(sig,\s*\(\)\s*=>\s*\{\s*app\.quit\(\);/);
});
