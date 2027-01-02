'use strict';

/**
 * LGPL-3.0-only 合规守卫（LANY-78）：
 *   - THIRD-PARTY-NOTICES.md 必须存在并写明组件、许可证、上游、可替换性声明；
 *   - build/config.cjs 必须把该组件 asarUnpack 出 asar，并把声明文件打进产物；
 *   - 上游包的 COPYING / COPYING.LESSER 必须随依赖安装存在，供 asarUnpack 一起分发；
 *   - scripts/smoke-asar.js 必须在真实打包产物里复核这三件事。
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');
const LGPL_PKG = '@unblockneteasemusic/server';
const LGPL_PKG_DIR = path.join(ROOT, 'node_modules', ...LGPL_PKG.split('/'));

test('THIRD-PARTY-NOTICES.md 写明 LGPL 组件、许可证、上游与可替换性', () => {
  const doc = read('THIRD-PARTY-NOTICES.md');
  assert.match(doc, new RegExp(LGPL_PKG.replace('/', '\\/')));
  assert.match(doc, /LGPL-3\.0-only/);
  assert.match(doc, /github\.com\/UnblockNeteaseMusic\/server/);
  assert.match(doc, /app\.asar\.unpacked/);
  assert.match(doc, /替换/);
  assert.match(doc, /COPYING\.LESSER/);
});

test('package-lock.json 中该组件仍为 LGPL-3.0-only（换版本或换包时本守卫提醒复核声明）', () => {
  const lock = JSON.parse(read('package-lock.json'));
  const entry = lock.packages[`node_modules/${LGPL_PKG}`];
  assert.ok(entry, 'lock 中找不到 LGPL 组件 —— 依赖树变化，请复核 THIRD-PARTY-NOTICES.md');
  assert.equal(entry.version, '0.28.0');
  assert.equal(entry.license, 'LGPL-3.0-only');
});

test('build/config.cjs：asarUnpack 解出 LGPL 包，声明文件进入文件清单与 extraResources', () => {
  const cfg = require(path.join(ROOT, 'build', 'config.cjs'));
  const unpack = Array.isArray(cfg.asarUnpack) ? cfg.asarUnpack : [cfg.asarUnpack];
  assert.ok(unpack.includes(`node_modules/${LGPL_PKG}/**`),
    `asarUnpack 必须包含 node_modules/${LGPL_PKG}/**，否则 LGPL 包会被封进 asar 无法替换`);
  assert.ok(unpack.includes('**/*.node'), '原生模块的 asarUnpack 规则不得被替换掉');
  assert.ok(cfg.files.includes('THIRD-PARTY-NOTICES.md'), '声明文件必须打进应用包');
  assert.ok(
    (cfg.extraResources || []).some((r) => r && r.from === 'THIRD-PARTY-NOTICES.md'),
    '安装目录 resources/ 下应直接可见 THIRD-PARTY-NOTICES.md',
  );
});

test('上游包许可证文本随依赖存在（会随 asarUnpack 一起分发）', () => {
  assert.ok(fs.existsSync(path.join(LGPL_PKG_DIR, 'package.json')), '依赖未安装，请先 npm ci');
  for (const f of ['COPYING', 'COPYING.LESSER']) {
    assert.ok(fs.existsSync(path.join(LGPL_PKG_DIR, f)), `缺少上游许可证文本 ${f}`);
  }
});

test('scripts/smoke-asar.js 在打包产物里复核声明文件、解包目录与许可证文本', () => {
  const script = read('scripts/smoke-asar.js');
  assert.match(script, /THIRD-PARTY-NOTICES\.md/);
  assert.match(script, /asar\.unpacked/);
  assert.match(script, /COPYING\.LESSER/);
});
