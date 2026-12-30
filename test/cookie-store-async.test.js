/**
 * cookieStore 运行期异步落盘回归（P3）
 *
 * 同步 fs 审计发现 set/clear 曾在运行期同步 writeFileSync+renameSync；
 * 改为 atomicWriteJsonAsync 串行写链后，用行为测试钉死：
 *   - set 返回 Promise<boolean>，await 后磁盘已是密文原子写结果；
 *   - clear 同样异步落盘并删除键；
 *   - 连续 set 并排队列时串行写入，不互相覆盖 / 不抢同一个 .tmp。
 */

const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const Module = require('node:module');

const originalLoad = Module._load;
Module._load = function interceptedLoad(request) {
  if (request === 'electron') {
    return {
      app: { getPath: () => os.tmpdir() },
      safeStorage: {
        isEncryptionAvailable: () => true,
        encryptString: (s) => Buffer.from(s, 'utf8'),
        decryptString: (b) => b.toString('utf8'),
      },
    };
  }
  return originalLoad.apply(this, arguments);
};

const cookieStore = require('../src/utils/cookieStore');

test.after(() => {
  Module._load = originalLoad;
});

test('cookieStore: set/clear 运行期异步原子落盘，密文写入且并发 set 串行不互盖', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cookie-store-async-'));
  const fp = path.join(dir, 'cookies.json');
  try {
    cookieStore.init(dir);
    assert.strictEqual(await cookieStore.set('qq', 'uin=123; qqmusic_key=secret'), true);

    const onDisk = JSON.parse(fs.readFileSync(fp, 'utf8'));
    assert.ok(onDisk.qq, '应写入 qq 键');
    assert.ok(!String(onDisk.qq).includes('qqmusic_key=secret'), '落盘必须是密文，不能含明文 cookie');

    cookieStore.reload();
    assert.strictEqual(cookieStore.get('qq'), 'uin=123; qqmusic_key=secret');

    const [neOk, kgOk] = await Promise.all([
      cookieStore.set('netease', 'NMTID=ne'),
      cookieStore.set('kugou', 'kg_mid=kg'),
    ]);
    assert.strictEqual(neOk, true);
    assert.strictEqual(kgOk, true);
    cookieStore.reload();
    assert.strictEqual(cookieStore.get('netease'), 'NMTID=ne');
    assert.strictEqual(cookieStore.get('kugou'), 'kg_mid=kg');

    assert.strictEqual(await cookieStore.clear('qq'), true);
    cookieStore.reload();
    assert.strictEqual(cookieStore.get('qq'), '');
    const afterClear = JSON.parse(fs.readFileSync(fp, 'utf8'));
    assert.strictEqual(afterClear.qq, undefined);
    assert.ok(afterClear.netease, '清一个平台不能把其他平台写丢');
  } finally {
    cookieStore.init('');
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
