/**
 * atomicFile 单测：原子写 + 损坏备份读取
 */
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const os = require('os');
const { atomicWriteJson, safeReadJson } = require('../src/utils/atomicFile');

const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'atomictest-'));

test.after(() => {
  fs.rmSync(tmpRoot, { recursive: true, force: true });
});

test('atomicWriteJson: 写入后可读回，无 .tmp 残留', () => {
  const fp = path.join(tmpRoot, 'a.json');
  atomicWriteJson(fp, { x: 1 });
  assert.strictEqual(JSON.parse(fs.readFileSync(fp, 'utf8')).x, 1);
  assert.ok(!fs.existsSync(fp + '.tmp'), '不应残留 tmp 文件');
});

test('atomicWriteJson: 覆盖旧内容完整替换', () => {
  const fp = path.join(tmpRoot, 'b.json');
  atomicWriteJson(fp, { v: 1 });
  atomicWriteJson(fp, { v: 2, extra: true });
  const back = JSON.parse(fs.readFileSync(fp, 'utf8'));
  assert.strictEqual(back.v, 2);
  assert.strictEqual(back.extra, true);
});

test('safeReadJson: 不存在返回 empty', () => {
  const r = safeReadJson(path.join(tmpRoot, 'missing.json'));
  assert.strictEqual(r.ok, true);
  assert.strictEqual(r.empty, true);
});

test('safeReadJson: 空白文件返回 empty', () => {
  const fp = path.join(tmpRoot, 'blank.json');
  fs.writeFileSync(fp, '   \n', 'utf8');
  const r = safeReadJson(fp);
  assert.strictEqual(r.ok, true);
  assert.strictEqual(r.empty, true);
});

test('safeReadJson: 损坏 JSON 备份 .bak 并返回 ok=false', () => {
  const fp = path.join(tmpRoot, 'corrupt.json');
  fs.writeFileSync(fp, '{"half": ', 'utf8'); // 半写状态
  const r = safeReadJson(fp);
  assert.strictEqual(r.ok, false);
  assert.strictEqual(r.empty, false);
  assert.ok(fs.existsSync(fp + '.bak'), '应生成 .bak 备份');
  assert.strictEqual(fs.readFileSync(fp + '.bak', 'utf8'), '{"half": ');
  // 原文件保持不动（等下次原子写覆盖）
  assert.strictEqual(fs.readFileSync(fp, 'utf8'), '{"half": ');
});

test('safeReadJson: 正常 JSON 返回数据', () => {
  const fp = path.join(tmpRoot, 'good.json');
  atomicWriteJson(fp, [1, 2, 3]);
  const r = safeReadJson(fp);
  assert.strictEqual(r.ok, true);
  assert.deepStrictEqual(r.data, [1, 2, 3]);
});

test('端到端：损坏 → 备份 → 原子写覆盖 → 可正常读取', () => {
  const fp = path.join(tmpRoot, 'e2e.json');
  fs.writeFileSync(fp, 'garbage{', 'utf8');
  let r = safeReadJson(fp);
  assert.strictEqual(r.ok, false);
  assert.ok(fs.existsSync(fp + '.bak'));
  // 模拟调用方行为：拿到 null 后走默认值，下次写入覆盖损坏文件
  atomicWriteJson(fp, { recovered: true });
  r = safeReadJson(fp);
  assert.strictEqual(r.ok, true);
  assert.deepStrictEqual(r.data, { recovered: true });
});

// ── 异步路径（atomicWriteJsonAsync）与同步版同口径的回归 ──────────────
const { atomicWriteJsonAsync, safeReadJsonAsync, DEFAULT_RETRY_DELAYS } = require('../src/utils/atomicFile');

/** 构造可注入故障的异步 fs.promises 替身（仅覆盖写/重命名/删除） */
function makeAsyncFaultFs(plan) {
  const calls = { writes: 0, renames: 0, unlinks: 0, waits: [] };
  const real = fs.promises;
  const io = {
    writeFile: async (p, data, enc) => {
      calls.writes += 1;
      const err = plan.onWrite && plan.onWrite(calls.writes, p);
      if (err) throw err;
      return real.writeFile(p, data, enc);
    },
    rename: async (a, b) => {
      calls.renames += 1;
      const err = plan.onRename && plan.onRename(calls.renames, a, b);
      if (err) throw err;
      return real.rename(a, b);
    },
    unlink: async (p) => {
      calls.unlinks += 1;
      return real.unlink(p);
    },
  };
  const wait = (ms) => { calls.waits.push(ms); };
  return { io, wait, calls };
}

test('atomicWriteJsonAsync: 正常写入后可读回，无 .tmp 残留', async () => {
  const fp = path.join(tmpRoot, 'async-ok.json');
  await atomicWriteJsonAsync(fp, { x: 2 });
  assert.strictEqual(JSON.parse(fs.readFileSync(fp, 'utf8')).x, 2);
  assert.ok(!fs.existsSync(fp + '.tmp'), '不应残留 tmp 文件');
});

test('atomicWriteJsonAsync: EPERM/EBUSY 退避重试后成功（与同步版同口径）', async () => {
  const dir = fs.mkdtempSync(path.join(tmpRoot, 'async-retry-'));
  const fp = path.join(dir, 'q.json');
  fs.writeFileSync(fp, JSON.stringify({ v: 0 }), 'utf8');
  const codes = ['EPERM', 'EBUSY'];
  const { io, wait, calls } = makeAsyncFaultFs({
    onWrite: (n) => (n <= codes.length ? Object.assign(new Error(codes[n - 1]), { code: codes[n - 1] }) : null),
  });
  await atomicWriteJsonAsync(fp, { v: 1 }, 2, { fs: io, wait });
  assert.deepEqual(calls.waits, [200, 500], '退避序列按 200/500ms，未真实 sleep');
  assert.deepEqual(JSON.parse(fs.readFileSync(fp, 'utf8')), { v: 1 }, '重试后写入完整新内容');
  assert.ok(!fs.existsSync(fp + '.tmp'), '无孤儿临时文件');
});

test('atomicWriteJsonAsync: EPERM/EBUSY 耗尽 → 4 次尝试后抛出，原文件不变', async () => {
  const dir = fs.mkdtempSync(path.join(tmpRoot, 'async-exhaust-'));
  const fp = path.join(dir, 'q.json');
  fs.writeFileSync(fp, JSON.stringify({ v: 'original' }), 'utf8');
  const before = fs.readFileSync(fp, 'utf8');
  const { io, wait, calls } = makeAsyncFaultFs({
    onWrite: () => Object.assign(new Error('EBUSY'), { code: 'EBUSY' }),
  });
  await assert.rejects(() => atomicWriteJsonAsync(fp, { v: 'new' }, 2, { fs: io, wait }), /EBUSY/);
  assert.strictEqual(calls.writes, 4, '首次 + 最多 3 次重试');
  assert.deepEqual(calls.waits, [200, 500, 1000], '退避总耗时有界 1.7s');
  assert.strictEqual(fs.readFileSync(fp, 'utf8'), before, '原文件哈希未变');
  assert.strictEqual(calls.unlinks, 4, '每次失败都清理 .tmp');
});

test('atomicWriteJsonAsync: ENOSPC 不重试、清理 .tmp 且原文件不变', async () => {
  const dir = fs.mkdtempSync(path.join(tmpRoot, 'async-enospc-'));
  const fp = path.join(dir, 'q.json');
  fs.writeFileSync(fp, JSON.stringify({ v: 'keep' }), 'utf8');
  const before = fs.readFileSync(fp, 'utf8');
  const { io, wait, calls } = makeAsyncFaultFs({
    onWrite: () => Object.assign(new Error('ENOSPC'), { code: 'ENOSPC' }),
  });
  await assert.rejects(() => atomicWriteJsonAsync(fp, { v: 'x' }, 2, { fs: io, wait }), /ENOSPC/);
  assert.strictEqual(calls.writes, 1, 'ENOSPC 不重试');
  assert.strictEqual(calls.unlinks, 1, '半截 .tmp 必须清理');
  assert.strictEqual(fs.readFileSync(fp, 'utf8'), before, '原文件哈希未变');
  assert.ok(!fs.existsSync(fp + '.tmp'), '无孤儿临时文件');
});

test('atomicWriteJsonAsync 与 atomicWriteJson 在相同故障序列下等待序列一致', async () => {
  const dir = fs.mkdtempSync(path.join(tmpRoot, 'async-parity-'));
  const codes = ['EPERM', 'EBUSY'];
  const syncWaits = [];
  const syncFs = {
    writeFileSync: (() => { let n = 0; return (p, c, e) => {
      n += 1;
      if (n <= codes.length) throw Object.assign(new Error(codes[n - 1]), { code: codes[n - 1] });
      fs.writeFileSync(p, c, e);
    }; })(),
    renameSync: (a, b) => fs.renameSync(a, b),
    unlinkSync: (p) => { try { fs.unlinkSync(p); } catch (_) { /* 清理失败不阻断 */ } },
  };
  const fpSync = path.join(dir, 'sync.json');
  atomicWriteJson(fpSync, { v: 1 }, 2, { fs: syncFs, wait: (ms) => syncWaits.push(ms) });
  const { io, wait, calls } = makeAsyncFaultFs({
    onWrite: (n) => (n <= codes.length ? Object.assign(new Error(codes[n - 1]), { code: codes[n - 1] }) : null),
  });
  const fpAsync = path.join(dir, 'async.json');
  await atomicWriteJsonAsync(fpAsync, { v: 1 }, 2, { fs: io, wait });
  assert.deepEqual(calls.waits, syncWaits, '两条路径的等待序列必须逐项一致');
  assert.deepEqual(JSON.parse(fs.readFileSync(fpAsync, 'utf8')), { v: 1 });
  assert.deepEqual(DEFAULT_RETRY_DELAYS, [200, 500, 1000]);
});

test('safeReadJsonAsync: 不存在返回 empty，损坏返回 ok=false', async () => {
  const dir = fs.mkdtempSync(path.join(tmpRoot, 'async-read-'));
  const missing = await safeReadJsonAsync(path.join(dir, 'none.json'));
  assert.strictEqual(missing.ok, true);
  assert.strictEqual(missing.empty, true);
  const corrupt = path.join(dir, 'bad.json');
  fs.writeFileSync(corrupt, '{"half": ', 'utf8');
  const r = await safeReadJsonAsync(corrupt);
  assert.strictEqual(r.ok, false);
  assert.ok(fs.existsSync(corrupt + '.bak'));
});
