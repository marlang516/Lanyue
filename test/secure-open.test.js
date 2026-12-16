/**
 * secureOpen 测试（item 8：打开文件时的句柄级 TOCTOU 复核）。
 *
 * 验证：
 *   - 正常目录放行，并返回 realpathDeep 算出的期望真实路径；
 *   - 无法验证的目录（不存在 / 父目录不可达）判否，不误伤；
 *   - 目录被换成指向沙箱外的链接时，句柄身份与期望不一致 ⇒ 拒绝（fail-closed）；
 *   - 非目录（文件）传入时拒绝。
 */

const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('path');

const { assertDirStable, DirReplacedError } = require('../src/utils/secureOpen');
const { realpathDeep } = require('../src/utils/realpathContain');

function tmpDir(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

/** 平台不支持链接时返回 null */
function tryLink(target, linkPath) {
  try {
    fs.symlinkSync(target, linkPath, process.platform === 'win32' ? 'junction' : 'dir');
    return linkPath;
  } catch (_e) {
    return null;
  }
}

test('正常目录：assertDirStable 放行并返回期望真实路径', () => {
  const base = tmpDir('secureopen-ok-');
  try {
    const dir = path.join(base, 'sub');
    fs.mkdirSync(dir);
    const expected = realpathDeep(dir);
    assert.ok(expected, 'realpathDeep 应能解析出目录真实路径');
    assert.strictEqual(assertDirStable(dir, expected), expected, '正常目录应放行并返回期望路径');
  } finally {
    fs.rmSync(base, { recursive: true, force: true });
  }
});

test('目录不存在：抛出 DirReplacedError（fail-closed，不冒泡意外异常）', () => {
  const base = tmpDir('secureopen-missing-');
  try {
    const missing = path.join(base, 'nope');
    assert.throws(() => assertDirStable(missing, null), DirReplacedError);
  } finally {
    fs.rmSync(base, { recursive: true, force: true });
  }
});

test('目录被换成指向沙箱外的链接：句柄身份与期望不一致 ⇒ 拒绝', (t) => {
  const base = tmpDir('secureopen-link-');
  const outside = tmpDir('secureopen-out-');
  fs.writeFileSync(path.join(outside, 'secret.txt'), 'x', 'utf8');
  const dir = path.join(base, 'linkdir');
  if (!tryLink(outside, dir)) {
    t.skip('当前平台/权限不支持创建目录链接，未执行 TOCTOU 链接掉包验证');
    return;
  }
  try {
    // 闸 2 先按「批准目录内」的字符串算出期望（dir 本身的 realpath 会指向 outside）
    const expected = realpathDeep(dir);
    assert.ok(expected, '期望路径应能算出');
    // 此时 dir 是个链接：fstat(dir) 拿的是链接目标（outside）的身份，
    // stat(expected) 拿的也是 outside（两者同一个目标），按字符串判是一致的；
    // 真正体现 TOCTOU 的是「期望是批准目录内的真实对象，实际链接指向外部」：
    // 用批准根 base 作为期望，dir 指向 outside ⇒ 身份不一致 ⇒ 拒绝。
    const baseReal = realpathDeep(base);
    assert.ok(baseReal, '批准根应能解析真实路径');
    assert.throws(() => assertDirStable(dir, baseReal), DirReplacedError,
      '链接指向外部时，父目录句柄身份不等于期望批准根，应拒绝');
  } finally {
    fs.rmSync(base, { recursive: true, force: true });
    fs.rmSync(outside, { recursive: true, force: true });
  }
});

test('传入文件（非目录）：拒绝', () => {
  const base = tmpDir('secureopen-file-');
  try {
    const file = path.join(base, 'a.txt');
    fs.writeFileSync(file, 'x', 'utf8');
    const expected = realpathDeep(file);
    assert.throws(() => assertDirStable(file, expected), DirReplacedError);
  } finally {
    fs.rmSync(base, { recursive: true, force: true });
  }
});

test('传入空/null 路径：抛出 DirReplacedError，不误放行', () => {
  assert.throws(() => assertDirStable('', null), DirReplacedError);
  assert.throws(() => assertDirStable(null, null), DirReplacedError);
});
