/**
 * version-bump.js：beta/rc 预发布能晋升正式版，且 package.json 与 lock 同步。
 * 背景：1.2.3-beta.1 这类版本过去会直接让脚本退出 1，而 README / RELEASING 把
 * 预发布晋升指向它 —— 文档与工具口径不一致。
 */
'use strict';

const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { nextVersion, bumpRepository, parseArgs } = require('../scripts/version-bump.js');

test('nextVersion: 稳定版 bump patch', () => {
  assert.strictEqual(nextVersion('1.2.3'), '1.2.4');
});

test('nextVersion: beta / rc 预发布默认晋升为同版本正式版', () => {
  assert.strictEqual(nextVersion('1.2.3-beta.1'), '1.2.3');
  assert.strictEqual(nextVersion('1.2.3-rc.2'), '1.2.3');
});

test('nextVersion: --beta / --rc 继续预发布序列', () => {
  assert.strictEqual(nextVersion('1.2.3-beta.1', { channel: 'beta' }), '1.2.3-beta.2');
  assert.strictEqual(nextVersion('1.2.3-rc.2', { channel: 'rc' }), '1.2.3-rc.3');
  assert.strictEqual(nextVersion('1.2.3', { channel: 'beta' }), '1.2.4-beta.1');
});

test('nextVersion: 非法版本与未知通道抛出明确错误', () => {
  assert.throws(() => nextVersion('1.2'), /版本格式不合法/);
  assert.throws(() => nextVersion('1.2.3-beta.1', { channel: 'nightly' }), /未知预发布通道/);
});

test('parseArgs: 解析 --beta / --rc / --set，未知参数报错', () => {
  assert.deepStrictEqual(parseArgs(['--beta']), { channel: 'beta' });
  assert.deepStrictEqual(parseArgs(['--set', '1.3.0-beta.1']), { set: '1.3.0-beta.1' });
  assert.throws(() => parseArgs(['--wtf']), /未知参数/);
});

test('bumpRepository: beta 晋升时同步 package.json 与 package-lock.json', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'version-bump-'));
  try {
    fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ name: 'x', version: '1.2.3-beta.1' }, null, 2) + '\n');
    fs.writeFileSync(path.join(dir, 'package-lock.json'), JSON.stringify({
      name: 'x',
      version: '1.2.3-beta.1',
      packages: { '': { name: 'x', version: '1.2.3-beta.1' } },
    }, null, 2) + '\n');

    const result = bumpRepository(dir);
    assert.strictEqual(result.newVersion, '1.2.3');
    assert.strictEqual(result.lockSynced, true);

    const pkg = JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf8'));
    const lock = JSON.parse(fs.readFileSync(path.join(dir, 'package-lock.json'), 'utf8'));
    assert.strictEqual(pkg.version, '1.2.3');
    assert.strictEqual(lock.version, '1.2.3');
    assert.strictEqual(lock.packages[''].version, '1.2.3');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
