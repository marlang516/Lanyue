'use strict';

/**
 * verify-release-assets.cjs 单测（FR-C1 离线验收）
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const {
  parseLatestYml, sha512Base64, sha256Hex, verifyReleaseDir, runCli,
} = require('../scripts/verify-release-assets.cjs');

function makeTempDir(t) {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'lanyue-rel-assets-'));
  t.after(() => { try { fs.rmSync(d, { recursive: true, force: true }); } catch (_e) { /* ignore */ } });
  return d;
}

function seedRelease(dir, exeName = 'Lanyue Setup 1.2.0.exe', content = Buffer.from('fake installer bytes')) {
  fs.writeFileSync(path.join(dir, exeName), content);
  const sha512 = sha512Base64(content);
  const yml = [
    'version: 1.2.0',
    'files:',
    `  - url: ${exeName}`,
    `    sha512: ${sha512}`,
    `    size: ${content.length}`,
    `path: "${exeName}"`,
    `sha512: ${sha512}`,
    `size: ${content.length}`,
    "releaseDate: '2026-12-24T00:00:00.000Z'",
    '',
  ].join('\n');
  fs.writeFileSync(path.join(dir, 'latest.yml'), yml);
  fs.writeFileSync(path.join(dir, `${exeName}.blockmap`), Buffer.from('blockmap'));
  return { exeName, sha512 };
}

test('parseLatestYml 只取顶层字段并去引号，不被 files 列表项干扰', () => {
  const parsed = parseLatestYml('version: 1.2.0\nfiles:\n  - url: a.exe\npath: "Lanyue Setup.exe" # comment\nsha512: abc==\nsize: 123\n');
  assert.deepEqual(parsed, { version: '1.2.0', path: 'Lanyue Setup.exe', sha512: 'abc==', size: '123' });
});

test('一致产物：runCli 退出 0 并生成 sha256sum 标准格式清单（不含自身）', (t) => {
  const dir = makeTempDir(t);
  const { exeName } = seedRelease(dir);
  const rc = runCli(['--dir', dir]);
  assert.equal(rc, 0);

  const sums = fs.readFileSync(path.join(dir, 'SHA256SUMS.txt'), 'utf8');
  const lines = sums.trim().split('\n');
  assert.equal(lines.length, 3, 'exe + blockmap + latest.yml 共 3 项');
  assert.deepEqual(lines.map((l) => l.split('  ')[1]), [...lines.map((l) => l.split('  ')[1])].sort());
  for (const l of lines) assert.match(l, /^[0-9a-f]{64} {2}.+$/);
  assert.ok(!sums.includes('SHA256SUMS.txt  ') && !lines.some((l) => l.endsWith('SHA256SUMS.txt')));
  assert.ok(lines.some((l) => l.startsWith(sha256Hex(Buffer.from('fake installer bytes')) + '  ' + exeName)));
});

test('安装包被篡改（sha512 不符）：退出非 0 且不写 SHA256SUMS.txt', (t) => {
  const dir = makeTempDir(t);
  const { exeName } = seedRelease(dir);
  fs.appendFileSync(path.join(dir, exeName), 'TAMPER');
  const r = verifyReleaseDir(dir);
  assert.equal(r.ok, false);
  assert.ok(r.errors.some((e) => e.includes('sha512')));
  assert.equal(runCli(['--dir', dir]), 1);
  assert.equal(fs.existsSync(path.join(dir, 'SHA256SUMS.txt')), false);
});

test('声明 size 与实际不符、缺文件、缺 latest.yml 均 fail-closed', (t) => {
  const dir = makeTempDir(t);
  const { exeName, sha512 } = seedRelease(dir);
  fs.writeFileSync(path.join(dir, 'latest.yml'), `version: 1.2.0\npath: "${exeName}"\nsha512: ${sha512}\nsize: 999999\n`);
  assert.equal(runCli(['--dir', dir]), 1);

  fs.unlinkSync(path.join(dir, exeName));
  assert.equal(runCli(['--dir', dir]), 1);

  fs.unlinkSync(path.join(dir, 'latest.yml'));
  assert.equal(runCli(['--dir', dir]), 1);
});

test('latest.yml path 目录穿越被拒绝，绝不读取产物目录外文件', (t) => {
  const dir = makeTempDir(t);
  fs.writeFileSync(path.join(path.dirname(dir), 'outside-secret.exe'), 'outside');
  const secret = fs.readFileSync(path.join(path.dirname(dir), 'outside-secret.exe'));
  fs.writeFileSync(path.join(dir, 'latest.yml'), `version: 1.2.0\npath: ../outside-secret.exe\nsha512: ${sha512Base64(secret)}\n`);
  try {
    const r = verifyReleaseDir(dir);
    assert.equal(r.ok, false);
    assert.ok(r.errors.some((e) => e.includes('目录穿越') || e.includes('不存在')));
  } finally {
    try { fs.rmSync(path.join(path.dirname(dir), 'outside-secret.exe'), { force: true }); } catch (_e) { /* ignore */ }
  }
});
