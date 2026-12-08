/**
 * 第二实例不得走 app.quit()。
 *
 * quit 是异步的：会发出 will-quit / window-all-closed，模块末尾注册的
 * flushBeforeExit 仍会在没拿到单实例锁的进程里跑，抢写 queue.json /
 * play-queue.json / prefs。没拿到锁必须 app.exit(0)，并且 whenReady 初始化
 * 与退出落盘只在持锁进程登记/执行。
 */
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const SRC = fs.readFileSync(path.join(__dirname, '..', 'src', 'main', 'index.js'), 'utf8')
  .replace(/\/\*[\s\S]*?\*\//g, '')
  .replace(/^\s*\/\/.*$/gm, '');

test('没拿到单实例锁时立即 app.exit(0)，而不是 app.quit()', () => {
  const start = SRC.indexOf('requestSingleInstanceLock');
  const end = SRC.indexOf('second-instance');
  assert.ok(start >= 0 && end > start);
  const branch = SRC.slice(start, end);
  assert.match(branch, /gotSingleInstanceLock/);
  assert.match(branch, /app\.exit\(0\)/);
  assert.doesNotMatch(branch, /app\.quit\(/);
});

test('whenReady 初始化在未持锁时直接返回', () => {
  assert.match(
    SRC,
    /app\.whenReady\(\)\.then\(async \(\) => \{\s*if \(!gotSingleInstanceLock\) return;/,
  );
});

test('will-quit 与 window-all-closed 的落盘只在持锁分支登记', () => {
  const guard = SRC.lastIndexOf('if (gotSingleInstanceLock)');
  assert.ok(guard >= 0, '缺少持锁守卫');
  const will = SRC.indexOf("app.on('will-quit'");
  const closed = SRC.indexOf("app.on('window-all-closed'");
  assert.ok(will > guard, 'will-quit 必须写在持锁分支内');
  assert.ok(closed > guard, 'window-all-closed 必须写在持锁分支内');
  const tail = SRC.slice(guard);
  assert.match(tail, /flushBeforeExit\(\)/);
});
