/**
 * 主窗口 file: 导航：realpath 后必须就是入口 HTML，且入口仍在应用根内。
 */
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { isAllowedMainFileNav } = require('../src/main/createWindow');

function linkDir(target, linkPath) {
  fs.symlinkSync(target, linkPath, process.platform === 'win32' ? 'junction' : 'dir');
}

test('只放行入口 HTML；包内其他文件、realpath 失败都拒绝', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ly-nav-'));
  const entry = path.join(root, 'dist', 'renderer', 'index.html');
  fs.mkdirSync(path.dirname(entry), { recursive: true });
  fs.writeFileSync(entry, '<html>ok</html>');
  const other = path.join(root, 'dist', 'renderer', 'other.html');
  fs.writeFileSync(other, '<html>no</html>');
  try {
    assert.equal(isAllowedMainFileNav(pathToFileURL(entry), root, entry), true);
    assert.equal(isAllowedMainFileNav(pathToFileURL(other), root, entry), false);
    assert.equal(isAllowedMainFileNav(pathToFileURL(path.join(root, 'missing.html')), root, entry), false);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('词法在应用根内但 realpath 指向根外的链接拒绝', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ly-nav-root-'));
  const outside = fs.mkdtempSync(path.join(os.tmpdir(), 'ly-nav-out-'));
  const entry = path.join(root, 'index.html');
  fs.writeFileSync(entry, '<html>ok</html>');
  fs.writeFileSync(path.join(outside, 'pwn.html'), '<html>pwn</html>');
  let linked = false;
  try {
    linkDir(outside, path.join(root, 'link'));
    linked = true;
  } catch (_e) {
    fs.rmSync(root, { recursive: true, force: true });
    fs.rmSync(outside, { recursive: true, force: true });
    return;
  }
  try {
    const via = path.join(root, 'link', 'pwn.html');
    assert.equal(isAllowedMainFileNav(pathToFileURL(via), root, entry), false);
    assert.equal(linked, true);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
    fs.rmSync(outside, { recursive: true, force: true });
  }
});

test('asar 路径 realpath 失败时按词法只放行入口', () => {
  const asarRoot = 'C:/FakeLanyue/resources/app.asar';
  const entry = 'C:/FakeLanyue/resources/app.asar/dist/renderer/index.html';
  const other = 'C:/FakeLanyue/resources/app.asar/dist/renderer/other.html';
  assert.equal(isAllowedMainFileNav(pathToFileURL(entry), asarRoot, entry), true);
  assert.equal(isAllowedMainFileNav(pathToFileURL(other), asarRoot, entry), false);
});
