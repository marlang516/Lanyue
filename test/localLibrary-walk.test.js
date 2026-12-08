/**
 * 本地库扫描：目录环、符号链接、realpath 失败都不能把整次扫描拖死。
 */
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const fsp = fs.promises;
const os = require('os');
const path = require('path');
const { scanDirectory } = require('../src/utils/localLibrary');

function dirent(name, kind) {
  return {
    name,
    isDirectory: () => kind === 'dir',
    isFile: () => kind === 'file',
    isSymbolicLink: () => kind === 'link',
  };
}

test('scanDirectory: 已见过的 realpath 与符号链接都跳过，realpath 失败不中断', async () => {
  const root = await fsp.mkdtemp(path.join(os.tmpdir(), 'ly-walk-'));
  const realRoot = await fsp.realpath(root);
  const song = path.join(root, 'a.mp3');
  await fsp.writeFile(song, 'x');
  const origRead = fsp.readdir;
  const origReal = fsp.realpath;
  let walks = 0;
  fsp.readdir = async (dir, opts) => {
    walks += 1;
    if (walks > 8) throw new Error('扫描在打转');
    const resolved = path.resolve(dir);
    if (resolved === path.resolve(root) || resolved === realRoot) {
      return [
        dirent('a.mp3', 'file'),
        dirent('loop', 'dir'),
        dirent('sneak.mp3', 'link'),
        dirent('broken', 'dir'),
        dirent('extra', 'dir'),
      ];
    }
    if (String(dir).endsWith(`${path.sep}extra`)) {
      return [dirent('b.mp3', 'file')];
    }
    return origRead(dir, opts);
  };
  fsp.realpath = async (dir) => {
    if (String(dir).endsWith(`${path.sep}loop`)) return realRoot;
    if (String(dir).endsWith(`${path.sep}broken`)) {
      const err = new Error('EPERM');
      err.code = 'EPERM';
      throw err;
    }
    if (String(dir).endsWith(`${path.sep}extra`)) return path.join(realRoot, 'extra-real');
    return origReal(dir);
  };
  try {
    const found = await Promise.race([
      scanDirectory(root),
      new Promise((_, reject) => setTimeout(() => reject(new Error('scan hung')), 1500)),
    ]);
    const names = found.map((p) => path.basename(p)).sort();
    assert.deepStrictEqual(names, ['a.mp3', 'b.mp3']);
  } finally {
    fsp.readdir = origRead;
    fsp.realpath = origReal;
    await fsp.rm(root, { recursive: true, force: true });
  }
});

test('scanDirectory: 真实 junction 环不会递归爆栈', async () => {
  const root = await fsp.mkdtemp(path.join(os.tmpdir(), 'ly-junc-'));
  await fsp.writeFile(path.join(root, 'a.mp3'), 'x');
  try {
    fs.symlinkSync(root, path.join(root, 'sub'), 'junction');
  } catch (e) {
    await fsp.rm(root, { recursive: true, force: true });
    if (e && (e.code === 'EPERM' || e.code === 'ENOTSUP')) return;
    throw e;
  }
  try {
    const found = await Promise.race([
      scanDirectory(root),
      new Promise((_, reject) => setTimeout(() => reject(new Error('junction hung')), 1500)),
    ]);
    assert.deepStrictEqual(found.map((p) => path.basename(p)), ['a.mp3']);
  } finally {
    await fsp.rm(root, { recursive: true, force: true });
  }
});
