'use strict';
// 内容级查重纯逻辑（src/utils/dupScan.js）
const { test } = require('node:test');
const assert = require('node:assert/strict');

const {
  SLICE_BYTES, bucketBySize, slicePlan, groupByHash, dupGroupView, wastedBytes,
} = require('../src/utils/dupScan.js');

test('bucketBySize：只保留 ≥2 文件的桶，脏条目剔除', () => {
  const files = [
    { filePath: 'a.mp3', fileSize: 100 },
    { filePath: 'b.mp3', fileSize: 100 },
    { filePath: 'c.mp3', fileSize: 200 },
    { filePath: 'd.mp3', fileSize: 0 },
    { filePath: 'e.mp3' },
    null,
  ];
  const buckets = bucketBySize(files);
  assert.equal(buckets.length, 1);
  assert.deepEqual(buckets[0].map(f => f.filePath), ['a.mp3', 'b.mp3']);
  assert.deepEqual(bucketBySize(null), []);
  assert.deepEqual(bucketBySize([]), []);
});

test('slicePlan：小文件整读，大文件头尾各 window，互不重叠', () => {
  assert.deepEqual(slicePlan(0), []);
  assert.deepEqual(slicePlan(-5), []);
  assert.deepEqual(slicePlan(NaN), []);
  // 恰好 2*window → 整读一段（不产生重复读）
  assert.deepEqual(slicePlan(SLICE_BYTES * 2), [{ start: 0, end: SLICE_BYTES * 2 }]);
  const big = slicePlan(1000000);
  assert.equal(big.length, 2);
  assert.deepEqual(big[0], { start: 0, end: SLICE_BYTES });
  assert.deepEqual(big[1], { start: 1000000 - SLICE_BYTES, end: 1000000 });
  assert.ok(big[0].end <= big[1].start, '头尾切片不得重叠');
  // 自定义 window 形参
  assert.deepEqual(slicePlan(10, 4), [{ start: 0, end: 4 }, { start: 6, end: 10 }]);
});

test('groupByHash：(大小,hash) 相同才成组，按可释放体积降序', () => {
  const files = [
    { filePath: 'x1', fileSize: 500, hash: 'h1' },
    { filePath: 'x2', fileSize: 500, hash: 'h1' },
    { filePath: 'y1', fileSize: 900, hash: 'h2' },
    { filePath: 'y2', fileSize: 900, hash: 'h2' },
    { filePath: 'y3', fileSize: 900, hash: 'h2' },
    { filePath: 'z1', fileSize: 500, hash: 'h9' }, // 大小同哈希不同 → 不成组
    { filePath: 'w1', fileSize: 700, hash: 'h1' }, // 哈希同大小不同 → 不成组
    { filePath: 'bad', fileSize: 1 },              // 无 hash → 剔除
  ];
  const groups = groupByHash(files);
  assert.equal(groups.length, 2);
  assert.deepEqual(groups[0].map(f => f.filePath), ['y1', 'y2', 'y3']); // 900*2 > 500*1
  assert.deepEqual(groups[1].map(f => f.filePath), ['x1', 'x2']);
  assert.deepEqual(groupByHash(null), []);
});

test('dupGroupView：路径字典序稳定排第一份为保留位，字段贴合查重弹层', () => {
  const files = [
    { filePath: 'D:\\Music\\zzz - 翻唱.mp3', fileSize: 123, hash: 'h' },
    { filePath: 'D:\\Music\\aaa - 原版.mp3', fileSize: 123, hash: 'h' },
  ];
  const view = dupGroupView(files);
  assert.equal(view.length, 2);
  assert.ok(view[0].title.startsWith('aaa'), '字典序小的排前作为保留位');
  assert.equal(view[0].fileSize, 123);
  assert.equal(view[0].ext, 'mp3');
  assert.ok(view[1].title.startsWith('zzz'));
  // 输入数组不被排序污染
  assert.equal(files[0].filePath.includes('zzz'), true);
});

test('wastedBytes：每组保留 1 份后其余体积之和', () => {
  const groups = [
    [{ fileSize: 100 }, { fileSize: 100 }, { fileSize: 100 }], // 200
    [{ fileSize: 50 }, { fileSize: 50 }],                       // 50
  ];
  assert.equal(wastedBytes(groups), 250);
  assert.equal(wastedBytes([]), 0);
  assert.equal(wastedBytes(null), 0);
});

// ── 内容查重域（src/main/ipc/library/domain/dupScan.js）A 行为测试 ──
// 注入的 fs / localLibrary 走真实临时文件，断言用户看到的查重结果。

const nodeFs = require('node:fs');
const nodePath = require('node:path');
const nodeOs = require('node:os');
const registerDupDomain = require('../src/main/ipc/library/domain/dupScan');
const dupUtil = require('../src/utils/dupScan.js');

function realFs(overrides = {}) {
  return {
    exists: async (p) => nodeFs.existsSync(p),
    statOrNull: async (p) => {
      try { return await nodeFs.promises.stat(p); } catch { return null; }
    },
    fsp: { open: (...args) => nodeFs.promises.open(...args) },
    ...overrides,
  };
}

function makeDomain({ files, fs: fsImpl = realFs(), probe } = {}) {
  return registerDupDomain({
    fs: fsImpl,
    localLibrary: { scanDirectory: async () => files || [] },
    dupScan: dupUtil,
    audioProbe: { probeAudioFile: probe || (async () => ({ ok: true })) },
  });
}

function tempLibrary(payloads) {
  const dir = nodeFs.mkdtempSync(nodePath.join(nodeOs.tmpdir(), 'lanyue-dup-domain-'));
  const files = [];
  for (const [name, buf] of Object.entries(payloads)) {
    const p = nodePath.join(dir, name);
    nodeFs.writeFileSync(p, buf);
    files.push(p);
  }
  return { dir, files };
}

test('findContentDuplicates：目录不存在时返回可读错误，不抛异常', async () => {
  const domain = makeDomain();
  const r = await domain.findContentDuplicates('Z:\\definitely-missing-dir');
  assert.deepEqual(r, { error: '目录不存在', groups: [] });
});

test('findContentDuplicates：同内容副本成组，同大小不同内容不误报，空文件不参与', async () => {
  const same = Buffer.alloc(512, 7);
  const other = Buffer.alloc(512, 9);
  const { dir, files } = tempLibrary({
    'aaa - 原版.mp3': same,
    'bbb - 副本.mp3': same,
    'ccc - 同名不同内容.mp3': other,
    'empty.mp3': Buffer.alloc(0),
  });
  const domain = makeDomain({ files });
  const r = await domain.findContentDuplicates(dir);

  assert.equal(r.groups.length, 1, '只有真正字节相同的两份成组');
  const group = r.groups[0];
  assert.equal(group.length, 2);
  assert.ok(group[0].title.startsWith('aaa'), '字典序第一份作为保留位');
  assert.ok(group[1].title.startsWith('bbb'));
  assert.equal(group[0].fileSize, 512);
  assert.equal(group[0].ext, 'mp3');
  assert.equal(r.wasted, 512, '可释放空间 = 每组保留 1 份后其余副本的体积');
  assert.equal(r.scanned, 4, '扫描数量含被忽略的空文件');
});

test('findContentDuplicates：单个文件读不开时跳过它，其余重复照常成组', async () => {
  const same = Buffer.alloc(256, 3);
  const { dir, files } = tempLibrary({ 'c1.mp3': same, 'c2.mp3': same, 'c3.mp3': same });
  const broken = files[1];
  const fsImpl = realFs({
    fsp: {
      open: async (...args) => {
        if (args[0] === broken) throw new Error('EBUSY: 文件被占用');
        return nodeFs.promises.open(...args);
      },
    },
  });
  const domain = makeDomain({ files, fs: fsImpl });
  const r = await domain.findContentDuplicates(dir);
  assert.equal(r.groups.length, 1);
  assert.deepEqual(
    r.groups[0].map((g) => g.title).sort(),
    ['c1.mp3', 'c3.mp3'],
    '占用中的文件不参与比较，也不拖垮整次查重',
  );
});

test('probeAudio 直接委托音频探测结果', async () => {
  const domain = makeDomain({ probe: async (p) => ({ path: p, duration: 123.4, ok: true }) });
  const r = await domain.probeAudio('D:\\Music\\a.flac');
  assert.deepEqual(r, { path: 'D:\\Music\\a.flac', duration: 123.4, ok: true });
});
