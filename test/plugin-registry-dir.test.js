/**
 * 打包后的主进程在 dist/main/index.js 里，__dirname 不再是 src/api。
 * 平台文件由 postbuild 放到 dist/api/platforms。找错目录时安装包启动即崩。
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { resolvePlatformsDir, PLATFORMS_DIR } = require('../src/api/pluginRegistry');

test('源码加载时平台目录就在 src/api/platforms', () => {
  assert.equal(path.basename(PLATFORMS_DIR), 'platforms');
  assert.equal(fs.existsSync(path.join(PLATFORMS_DIR, 'netease.js')), true);
});

test('本文件旁边有 platforms 时优先用它', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ly-plat-'));
  const beside = path.join(root, 'platforms');
  fs.mkdirSync(beside);
  try {
    assert.equal(resolvePlatformsDir(root), beside);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('从 dist/main 找 dist/api/platforms', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ly-plat-'));
  const main = path.join(root, 'dist', 'main');
  const api = path.join(root, 'dist', 'api', 'platforms');
  fs.mkdirSync(main, { recursive: true });
  fs.mkdirSync(api, { recursive: true });
  try {
    assert.equal(resolvePlatformsDir(main), api);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('开发态没有 postbuild 产物时回退到 src/api/platforms', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ly-plat-'));
  const main = path.join(root, 'dist', 'main');
  const src = path.join(root, 'src', 'api', 'platforms');
  fs.mkdirSync(main, { recursive: true });
  fs.mkdirSync(src, { recursive: true });
  try {
    assert.equal(resolvePlatformsDir(main), src);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
