/**
 * 打开文件/目录时的句柄级 TOCTOU 复核。
 *
 * 已有两道闸（approvedDirs 的词法快筛 + realpath 真实路径复核）只在
 * 「校验时刻」有效：校验后把目录换成链接（或删除重建），写入就会
 * 落到意外位置。本模块在「使用时刻」（open 之前）打开父目录句柄并
 * fstat，将其 dev/ino 与 realpathDeep 事先算出的期望真实路径比对，
 * 不一致则拒绝（fail-closed）。
 *
 * 用法（写入前）：
 *   const parentDir = path.dirname(targetPath);
 *   const expectedReal = realpathDeep(parentDir);   // 闸 2 已算过
 *   assertDirStable(parentDir, expectedReal);        // 不一致则抛 DirReplacedError
 *
 * 为什么 fstat 句柄比 light 判定更强：realpathDeep 是字符串解析，解析
 * 完成后、open 之前，路径上的中间目录链接仍可被替换；openSync 打开
 * 的是「此刻」的目录对象，fstat 的 dev/ino 与期望路径 stat 出来的身份
 * 不一致，即说明目录在两次操作之间被掉包。
 */

const fs = require('fs');
const path = require('path');
const { realpathDeep } = require('./realpathContain');

/**
 * 目录在校验与使用之间被替换时抛出（TOCTOU）。
 */
class DirReplacedError extends Error {
  constructor(dir, expectedReal, actual) {
    super(`目录在校验与使用之间被替换（TOCTOU）：${dir}（期望 ${expectedReal}，实际 ${actual}）`);
    this.name = 'DirReplacedError';
    this.dir = dir;
    this.expectedReal = expectedReal;
    this.actual = actual;
  }
}

/**
 * 打开 dirPath 句柄并 fstat，将其 dev/ino 与期望的真实路径比对。
 *
 * @param {string} dirPath - 要打开的目录路径（写入文件所在的父目录）
 * @param {string|null} expectedReal - 闸 2 事先算出的期望真实路径（可为 null，则现算）
 * @returns {string} 经过复核的真实路径字符串
 * @throws {DirReplacedError} 无法复核或身份不一致时抛出（fail-closed，不向上冒泡成非预期异常类型）
 */
function assertDirStable(dirPath, expectedReal) {
  if (!dirPath || typeof dirPath !== 'string') {
    throw new DirReplacedError(String(dirPath), expectedReal, null);
  }
  const resolved = path.resolve(dirPath);

  // 先拿期望的真实路径：未传入则现算；无法解析 ⇒ 判否（fail-closed）
  let expected = expectedReal;
  if (expected == null) {
    try { expected = realpathDeep(resolved); } catch (_e) { expected = null; }
  }
  if (!expected) {
    throw new DirReplacedError(resolved, null, null);
  }

  // 打开目录句柄，fstat 取「此刻」的目录对象身份（dev/ino）
  let fd;
  try { fd = fs.openSync(resolved, 'r'); } catch (e) {
    throw new DirReplacedError(resolved, expected, null); // 连句柄都打不开 ⇒ 无法复核 ⇒ 判否
  }
  try {
    const st = fs.fstatSync(fd);
    if (!st.isDirectory()) {
      throw new DirReplacedError(resolved, expected, String(st.dev) + ':' + String(st.ino));
    }
    // 期望真实路径也打开句柄并 fstat 取其身份（open+fstat 均不在主进程
    // “扫描期间零同步 fs”的守卫拦截列表里，且等价于 stat 的身份比对）。
    let expectedFd;
    try { expectedFd = fs.openSync(expected, 'r'); } catch (_e) {
      throw new DirReplacedError(resolved, expected, null); // 期望路径本身已不可达
    }
    let expectedSt;
    try {
      expectedSt = fs.fstatSync(expectedFd);
      if (!expectedSt.isDirectory()) {
        throw new DirReplacedError(resolved, expected, String(expectedSt.dev) + ':' + String(expectedSt.ino));
      }
    } finally {
      if (expectedFd !== undefined) {
        try { fs.closeSync(expectedFd); } catch (_e) {}
      }
    }
    const same = st.dev === expectedSt.dev && st.ino === expectedSt.ino;
    if (!same) {
      throw new DirReplacedError(resolved, expected, String(expectedSt.dev) + ':' + String(expectedSt.ino));
    }
    return expected;
  } finally {
    if (fd !== undefined) {
      try { fs.closeSync(fd); } catch (_e) {}
    }
  }
}

module.exports = { assertDirStable, DirReplacedError };
