/**
 * 历史库写路径守卫（P0-1）
 *
 * 实测背景：默认 synchronous=FULL + 逐语句 autocommit 时，一次 add 阻塞主进程
 * UI 线程约 128–141ms，importEntries(300) 要 38 秒、1000 条超 90 秒；改成
 * WAL + synchronous=NORMAL + 事务包裹 + 预编译语句缓存后同机实测
 * add 100 次 < 10ms、importEntries(5000) 约 23ms。
 *
 * 这里钉四件事，防止回归：
 *   1. 源码必须显式设置 PRAGMA synchronous = NORMAL 且写路径走事务助手；
 *   2. importEntries 整批是原子的：中途抛错时已写入的前半批必须回滚（旧无事务实现会残留）；
 *   3. 回滚后计数缓存仍与库内一致，后续 add/query 正常；
 *   4. 宽松耗时上限：旧实现 importEntries(200) 约 20 秒 / add 100 次约 13 秒，
 *      新实现同机约 10–30ms；上限取 5 秒只拦「退回逐条 autocommit」级退化，不误伤慢 CI。
 */

const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const HISTORY_FILE = path.join(ROOT, 'src/utils/history.js');

function freshHistory() {
  delete require.cache[require.resolve(HISTORY_FILE)];
  return require(HISTORY_FILE);
}

function tmpDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'hist-tx-guard-'));
}

test('P0-1（源码钉）：显式 synchronous=NORMAL、写路径走事务助手', () => {
  const src = fs.readFileSync(HISTORY_FILE, 'utf8');
  assert.match(src, /PRAGMA synchronous = NORMAL/, 'WAL 连接必须显式设 synchronous=NORMAL');
  assert.match(src, /PRAGMA wal_autocheckpoint = 0/, '必须关闭自动 checkpoint，否则每 ~140 次 add 出现 270–290ms 主线程尖峰');
  for (const fn of ['function add(', 'function importEntries(', 'function remove(', 'function relinkPath(', 'function clear(']) {
    const at = src.indexOf(fn);
    assert.ok(at >= 0, `找不到 ${fn}`);
    const body = src.slice(at, at + 2600);
    assert.match(body, /_writeTx\(/, `${fn} 写路径必须包在事务里`);
  }
});

test('P0-1（行为钉）：importEntries 中途抛错整批回滚，不残留半截导入', () => {
  const dir = tmpDir();
  const history = freshHistory();
  try {
    history.init(dir);
    const entries = [
      { id: 'ok', source: 'qq', title: '正常条目', artist: '甲', status: 'done' },
      {
        id: 'bad',
        source: 'qq',
        status: 'done',
        get title() { throw new Error('boom mid-batch'); },
      },
    ];
    assert.throws(() => history.importEntries(entries), /boom mid-batch/);
    assert.strictEqual(history.query({ limit: 10 }).total, 0,
      '旧实现无事务会把第一条留在库里；整批回滚后必须为 0 条');

    // 回滚后 _count 已重新对齐：再 add 一条总数应为 1
    history.add({ id: 'after', source: 'qq', title: '后续写入', status: 'done' });
    assert.strictEqual(history.query({ limit: 10 }).total, 1, '回滚后计数缓存必须与库内一致');
  } finally {
    try { history.destroy(); } catch (_e) { /* 忽略 */ }
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('P0-1（收敛钉）：关闭自动 checkpoint 后 flush() 必须截断 WAL 且数据完好', () => {
  const dir = tmpDir();
  const history = freshHistory();
  try {
    history.init(dir);
    for (let i = 0; i < 200; i++) {
      history.add({ id: `wal_${i}`, source: 'qq', title: `条目 ${i}`, status: 'done', savePath: `C:/m/${i}.mp3`, finishedAt: i });
    }
    const wal = path.join(dir, 'history.db-wal');
    assert.ok(fs.existsSync(wal) && fs.statSync(wal).size > 0, '关闭自动 checkpoint 后写入应留在 WAL 中等待 flush 收敛');
    history.flush();
    assert.ok(!fs.existsSync(wal) || fs.statSync(wal).size === 0, 'flush() 后 WAL 必须被截断（大小为 0 或删除）');
    assert.strictEqual(history.query({ limit: 10 }).total, 200, 'flush 后数据必须完整可查');
  } finally {
    try { history.destroy(); } catch (_e) { /* 忽略 */ }
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('P0-1（宽松上限）：importEntries(200) < 5s，add 100 次 < 5s（旧实现约 20s / 13s）', () => {
  const dir = tmpDir();
  const history = freshHistory();
  try {
    history.init(dir);
    const entries = Array.from({ length: 200 }, (_, i) => ({
      id: `imp_${i}`, source: 'qq', title: `导入 ${i}`, status: 'done', finishedAt: i,
    }));
    const t0 = process.hrtime.bigint();
    const added = history.importEntries(entries);
    const importMs = Number(process.hrtime.bigint() - t0) / 1e6;
    assert.strictEqual(added, 200);
    assert.ok(importMs < 5000, `importEntries(200) 耗时 ${importMs.toFixed(1)}ms ≥ 5000ms，疑似退回逐条 autocommit`);

    const t1 = process.hrtime.bigint();
    for (let i = 0; i < 100; i++) {
      history.add({ id: `add_${i}`, source: 'qq', title: `新增 ${i}`, status: 'done', finishedAt: i });
    }
    const addMs = Number(process.hrtime.bigint() - t1) / 1e6;
    assert.ok(addMs < 5000, `add 100 次耗时 ${addMs.toFixed(1)}ms ≥ 5000ms，疑似逐条 fsync`);
  } finally {
    try { history.destroy(); } catch (_e) { /* 忽略 */ }
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
