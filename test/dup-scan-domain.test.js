'use strict';
// 本地音乐库 domain · 查重域（src/main/ipc/library/domain/dupScan.js）
// 用真实的 src/utils/dupScan.js 纯函数，只伪造注入的 fs / localLibrary / audioProbe。
const { test } = require('node:test');
const assert = require('node:assert/strict');
const os = require('node:os');
const path = require('node:path');
const fs = require('node:fs');

const register = require('../src/main/ipc/library/domain/dupScan.js');
const dupScanUtils = require('../src/utils/dupScan.js');

const fsp = fs.promises;

function fakeFileHandle(content, maxChunk = Infinity) {
  return {
    async read(buf, offset, length, position) {
      const start = position == null || position < 0 ? 0 : position;
      if (start >= content.length) return { bytesRead: 0 };
      const take = Math.min(length, content.length - start, maxChunk);
      content.copy(buf, offset, start, start + take);
      return { bytesRead: take };
    },
    async close() {},
  };
}

function makeFakeDomain({ files, exists = true, maxChunk = Infinity, audioProbe, dupScan }) {
  const byPath = new Map(files.map(f => [f.filePath, f]));
  const opened = [];
  const scanCalls = [];
  const fsDep = {
    exists: async () => exists,
    statOrNull: async fp => {
      const f = byPath.get(fp);
      if (!f || f.noStat) return null;
      return { size: f.size, isFile: f.isFile || (() => true) };
    },
    fsp: {
      open: async fp => {
        opened.push(fp);
        const f = byPath.get(fp);
        const content = Buffer.isBuffer(f.content) ? f.content : Buffer.from(f.content || '');
        return fakeFileHandle(content, f.maxChunk || maxChunk);
      },
    },
  };
  const localLibrary = {
    scanDirectory: async dir => {
      scanCalls.push(dir);
      return files.map(f => f.filePath);
    },
  };
  const probe = audioProbe || { probeAudioFile: async fp => ({ filePath: fp }) };
  const domain = register({
    fs: fsDep,
    localLibrary,
    dupScan: dupScan || dupScanUtils,
    audioProbe: probe,
  });
  return { domain, opened, scanCalls };
}

test('findContentDuplicates：切片短读未读满时跳过该文件，不把零字节算进哈希', async () => {
  const content = Buffer.alloc(50, 0x41); // 实际 50 字节，声明 size=100
  const { domain, opened } = makeFakeDomain({
    files: [
      { filePath: 'D:/music/a.mp3', size: 100, content },
      { filePath: 'D:/music/b.mp3', size: 100, content },
    ],
  });
  const res = await domain.findContentDuplicates('D:/music');
  assert.equal(opened.length, 2, '两个候选都进入哈希');
  assert.deepEqual(res.groups, []);
  assert.equal(res.wasted, 0);
  assert.equal(res.scanned, 2);
});

test('findContentDuplicates：fh.read 每次只返回部分字节时循环读满整个切片', async () => {
  const size = 20;
  const head = Buffer.from('AAAAAAA');
  const files = [
    { filePath: 'D:/music/a.mp3', size, content: Buffer.concat([head, Buffer.alloc(13, 0x42)]), maxChunk: 7 },
    { filePath: 'D:/music/b.mp3', size, content: Buffer.concat([head, Buffer.alloc(13, 0x43)]), maxChunk: 7 },
    { filePath: 'D:/music/c.mp3', size, content: Buffer.concat([head, Buffer.alloc(13, 0x42)]), maxChunk: 7 },
  ];
  const { domain } = makeFakeDomain({ files });
  const res = await domain.findContentDuplicates('D:/music');
  assert.equal(res.groups.length, 1, '只有完整字节一致才成组');
  assert.deepEqual(res.groups[0].map(g => g.filePath), ['D:/music/a.mp3', 'D:/music/c.mp3']);
  assert.equal(res.wasted, size);
});

test('findContentDuplicates：完整读相同内容成组、不同内容不误判，返回形态不变', async () => {
  const same = Buffer.from('same-content'); // 12 字节
  const diff = Buffer.from('diff-content'); // 12 字节
  const files = [
    { filePath: 'D:/music/b.mp3', size: same.length, content: same },
    { filePath: 'D:/music/a.mp3', size: same.length, content: same },
    { filePath: 'D:/music/c.mp3', size: diff.length, content: diff },
    { filePath: 'D:/music/solo.flac', size: 6, content: Buffer.from('unique') },
  ];
  const { domain, opened } = makeFakeDomain({ files });
  const res = await domain.findContentDuplicates('D:/music');
  assert.equal(opened.length, 3, '单文件桶不进哈希');
  assert.equal(res.groups.length, 1);
  const group = res.groups[0];
  assert.deepEqual(group.map(g => g.filePath), ['D:/music/a.mp3', 'D:/music/b.mp3']);
  assert.deepEqual(group.map(g => g.title), ['a.mp3', 'b.mp3']);
  assert.equal(group[0].fileSize, 12);
  assert.equal(group[0].ext, 'mp3');
  assert.equal(res.wasted, 12);
  assert.equal(res.scanned, 4);
});

test('findContentDuplicates：真实临时文件完整读成组；实际字节不足声明大小时跳过（截断）', async t => {
  const dir = await fsp.mkdtemp(path.join(os.tmpdir(), 'lanyue-dup-scan-'));
  t.after(async () => { await fsp.rm(dir, { recursive: true, force: true }); });
  const p = name => path.join(dir, name);
  const same = Buffer.alloc(16, 0x11);
  const diff = Buffer.alloc(16, 0x22);
  const short = Buffer.from('hello'); // 5 字节
  await Promise.all([
    fsp.writeFile(p('a.mp3'), same),
    fsp.writeFile(p('b.mp3'), same),
    fsp.writeFile(p('c.mp3'), diff),
    fsp.writeFile(p('d.mp3'), short),
    fsp.writeFile(p('e.mp3'), short),
  ]);
  const paths = ['a.mp3', 'b.mp3', 'c.mp3', 'd.mp3', 'e.mp3'].map(p);
  const deps = {
    fs: {
      exists: async () => true,
      statOrNull: async fp => {
        const st = await fsp.stat(fp);
        // d/e 模拟 stat 记录的旧大小大于实际字节数（读时短读）
        if (fp === p('d.mp3') || fp === p('e.mp3')) return { size: 12, isFile: () => true };
        return st;
      },
      fsp,
    },
    localLibrary: { scanDirectory: async () => paths },
    dupScan: dupScanUtils,
    audioProbe: { probeAudioFile: async () => null },
  };
  const domain = register(deps);
  const res = await domain.findContentDuplicates(dir);
  assert.equal(res.groups.length, 1, '截断文件不得与同前缀文件误判成组');
  assert.deepEqual(res.groups[0].map(g => g.filePath), [p('a.mp3'), p('b.mp3')]);
  assert.equal(res.wasted, 16);
  assert.equal(res.scanned, 5);
});

test('findContentDuplicates：哈希预算封顶 5000，耗尽后跳出桶循环且不再为后续桶 setImmediate', async () => {
  const files = [];
  for (let i = 0; i < 5001; i++) {
    const content = i < 2
      ? Buffer.alloc(100, 0x41)
      : Buffer.from(String(i).padStart(100, 'x'));
    files.push({ filePath: `D:/music/big/f${String(i).padStart(4, '0')}.mp3`, size: 100, content });
  }
  for (const [size, tag] of [[200, 'b2'], [300, 'b3']]) {
    for (const n of ['a', 'b']) {
      files.push({ filePath: `D:/music/${tag}/${n}.mp3`, size, content: Buffer.alloc(size, size % 256) });
    }
  }
  let immediateCalls = 0;
  const realSetImmediate = global.setImmediate;
  global.setImmediate = function (fn, ...args) {
    immediateCalls++;
    return realSetImmediate(fn, ...args);
  };
  let res;
  let opened;
  try {
    const made = makeFakeDomain({ files });
    opened = made.opened;
    res = await made.domain.findContentDuplicates('D:/music');
  } finally {
    global.setImmediate = realSetImmediate;
  }
  // 5005 个文件按 50 一批扫描 = 101 批 setImmediate；哈希预算在第 5001 个候选处耗尽后
  // 外层桶循环直接结束：后两个桶（b2/b3）不哈希、也不再 setImmediate。
  assert.equal(opened.length, 5000, '哈希候选封顶 5000');
  assert.equal(immediateCalls, 101, '只保留扫描批次的让出，预算耗尽后不再 setImmediate');
  assert.equal(res.scanned, 5005);
  assert.equal(res.groups.length, 1);
  assert.deepEqual(res.groups[0].map(g => g.filePath), ['D:/music/big/f0000.mp3', 'D:/music/big/f0001.mp3']);
  assert.equal(res.wasted, 100);
});

test('findContentDuplicates：空桶不产生 setImmediate，正常桶仍让出事件循环', async () => {
  const same = Buffer.alloc(8, 0x33);
  const files = [
    { filePath: 'D:/music/a.mp3', size: 8, content: same },
    { filePath: 'D:/music/b.mp3', size: 8, content: same },
  ];
  const pair = files.map(f => ({ filePath: f.filePath, fileSize: f.size }));
  const fakeDupScan = { ...dupScanUtils, bucketBySize: () => [[], pair] };
  let immediateCalls = 0;
  const realSetImmediate = global.setImmediate;
  global.setImmediate = function (fn, ...args) {
    immediateCalls++;
    return realSetImmediate(fn, ...args);
  };
  try {
    const { domain } = makeFakeDomain({ files, dupScan: fakeDupScan });
    const res = await domain.findContentDuplicates('D:/music');
    assert.equal(res.groups.length, 1);
    assert.equal(res.wasted, 8);
  } finally {
    global.setImmediate = realSetImmediate;
  }
  // 扫描 1 批 + 非空桶 1 次 = 2；空桶不再空转 setImmediate（旧实现是 3）
  assert.equal(immediateCalls, 2);
});

test('findContentDuplicates：目录不存在返回 {error, groups} 且不扫描', async () => {
  const { domain, scanCalls } = makeFakeDomain({ exists: false, files: [] });
  const res = await domain.findContentDuplicates('D:/missing');
  assert.deepEqual(res, { error: '目录不存在', groups: [] });
  assert.equal(scanCalls.length, 0);
});

test('findContentDuplicates：0 字节、非文件、stat 为空均过滤，scanned 仍按扫描总数', async () => {
  const same = Buffer.alloc(100, 0x5a);
  const files = [
    { filePath: 'D:/music/zero.mp3', size: 0, content: Buffer.alloc(0) },
    { filePath: 'D:/music/dir', size: 100, content: same, isFile: () => false },
    { filePath: 'D:/music/ghost.mp3', size: 100, content: same, noStat: true },
    { filePath: 'D:/music/d.mp3', size: 100, content: same },
    { filePath: 'D:/music/e.mp3', size: 100, content: same },
  ];
  const { domain, opened } = makeFakeDomain({ files });
  const res = await domain.findContentDuplicates('D:/music');
  assert.equal(res.scanned, 5);
  assert.deepEqual(opened, ['D:/music/d.mp3', 'D:/music/e.mp3']);
  assert.equal(res.groups.length, 1);
  assert.deepEqual(res.groups[0].map(g => g.filePath), ['D:/music/d.mp3', 'D:/music/e.mp3']);
  assert.equal(res.wasted, 100);
});

test('probeAudio：直通注入的 audioProbe.probeAudioFile，原样返回', async () => {
  const calls = [];
  const payload = { ok: true, durationMs: 1234, bitrate: 320000 };
  const audioProbe = {
    probeAudioFile: async fp => {
      calls.push(fp);
      return payload;
    },
  };
  const { domain } = makeFakeDomain({ files: [], audioProbe });
  const out = await domain.probeAudio('D:/music/x.flac');
  assert.equal(out, payload);
  assert.deepEqual(calls, ['D:/music/x.flac']);
});
