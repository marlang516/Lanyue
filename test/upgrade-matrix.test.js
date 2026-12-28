'use strict';

/**
 * FR-D1 / FR-D2：跨版本真实结构升级矩阵 + 升级前备份与故障注入验收
 *
 * 夹具来源见 test/fixtures/upgrade/README.md（v1.0.38 / v1.1.6 / v1.2.1 三个真实 tag
 * 的源码结构脱敏构造；history.db.sql 为 history.js v1 双表 SQL 快照）。
 *
 * 判据（PRD §六 G4 / Phase 2 Exit Gate 第 1 条）：
 *   1. 歌单数/曲目数/红心数不丢、不错序，SQLite 历史行与完成文件路径保持、迁移幂等；
 *   2. 废弃偏好键被清理或忽略且不阻塞启动；
 *   3. 高版本快照被安全忽略，原文件字节哈希不变；
 *   4. 故障注入（ENOSPC / EPERM / EBUSY / kill -9）下原文件哈希不变、tmp 清理、可恢复；
 *   5. 升级前备份最多保留最近 2 代，不覆盖最后一份完好备份。
 *
 * 所有用例使用独立临时目录与注入式 fs，不真实塞满磁盘、不读写用户真实配置。
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { DatabaseSync } = require('node:sqlite');

const prefs = require('../src/utils/prefs');
const history = require('../src/utils/history');
const { migrateBackup, DEPRECATED_PREF_KEYS, PREF_SCHEMA_VERSION } = require('../src/utils/dataMigration');
const {
  atomicWriteJson, cleanupOrphanTemps, prunePreUpgradeBackups,
} = require('../src/utils/atomicFile');

const FIXTURES = path.join(__dirname, 'fixtures', 'upgrade');
const GENERATIONS = ['v1.0.38', 'v1.1.6', 'v1.2.1'];
const sha256 = (file) => crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');

function copyFixture(gen, dir) {
  const src = path.join(FIXTURES, gen);
  for (const name of fs.readdirSync(src)) {
    if (name.endsWith('.db.sql')) continue;
    fs.copyFileSync(path.join(src, name), path.join(dir, name));
  }
  // 用真实 v1 schema 建 SQLite 库（避免二进制 db 入库不可审）；future 对照只含 prefs.json
  const sqlFile = path.join(src, 'history.db.sql');
  if (fs.existsSync(sqlFile)) {
    const db = new DatabaseSync(path.join(dir, 'history.db'));
    db.exec(fs.readFileSync(sqlFile, 'utf8'));
    db.close();
  }
}

function sqliteSnapshot(dbPath) {
  const db = new DatabaseSync(dbPath);
  const row = db.prepare('PRAGMA user_version').get();
  const rows = db.prepare('SELECT key_id, key_source, title, status, save_path, finished_at FROM history ORDER BY seq').all();
  const assets = db.prepare('SELECT key_id, key_source, save_path, finished_at FROM assets ORDER BY key_id, key_source').all();
  db.close();
  return { userVersion: row.user_version, rows, assets };
}

function mkTmp(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function cleanTmp(dir) {
  try { prefs.destroy(); } catch (_e) { void _e; }
  try { history.init(''); } catch (_e) { void _e; }
  try { fs.rmSync(dir, { recursive: true, force: true }); } catch (_e) { void _e; }
}

// ---------- FR-D1：三代际升级矩阵 ----------

for (const gen of GENERATIONS) {
  test(`升级矩阵 ${gen} → 当前：歌单/红心/历史/队列/模板/WebDAV 零丢失，废弃键清理`, () => {
    const dir = mkTmp(`upgrade-${gen}-`);
    try {
      const originPrefs = JSON.parse(fs.readFileSync(path.join(FIXTURES, gen, 'prefs.json'), 'utf8'));
      const originPlayQueue = JSON.parse(fs.readFileSync(path.join(FIXTURES, gen, 'play-queue.json'), 'utf8'));
      const originQueue = JSON.parse(fs.readFileSync(path.join(FIXTURES, gen, 'queue.json'), 'utf8'));
      copyFixture(gen, dir);
      const beforeDb = sqliteSnapshot(path.join(dir, 'history.db'));

      prefs.init(dir); // 模拟新版首次启动加载
      const after = prefs.getAll();
      prefs.destroy();
      prefs.init(dir); // 二次加载：迁移幂等，不再产生新备份
      const after2 = prefs.getAll();

      assert.deepEqual(after2.userPlaylists, originPrefs.userPlaylists,
        `${gen}: 歌单数量/顺序/曲目顺序必须逐条一致`);
      const fav = after2.userPlaylists.find((p) => p.id === 'favorites');
      const originFav = originPrefs.userPlaylists.find((p) => p.id === 'favorites');
      assert.ok(fav && originFav, `${gen}: 红心歌单必须存在`);
      assert.equal(fav.songs.length, originFav.songs.length, `${gen}: 红心曲目数不丢`);
      assert.equal(after2.prefsVersion, PREF_SCHEMA_VERSION, `${gen}: 偏好 schema 升至当前版本`);
      assert.deepEqual(after2.downloadTemplates, originPrefs.downloadTemplates, `${gen}: 下载模板不丢`);
      assert.deepEqual(after2.playlistTrash, originPrefs.playlistTrash || [], `${gen}: 回收站条目不丢`);
      assert.deepEqual(after2.playProgressMap, originPrefs.playProgressMap, `${gen}: 播放进度不丢`);
      assert.deepEqual(after2.searchHistory, originPrefs.searchHistory, `${gen}: 搜索历史不丢`);
      assert.equal(after2.webdavUrl, originPrefs.webdavUrl, `${gen}: WebDAV 配置不丢`);
      for (const key of DEPRECATED_PREF_KEYS) {
        assert.ok(!(key in after2), `${gen}: 废弃键 ${key} 应被清理`);
      }
      assert.deepEqual(after, after2, `${gen}: 重复加载迁移幂等`);

      // SQLite 下载历史：重复 init 不报错、行数与完成文件路径保持
      history.init(dir);
      history.init('');
      history.init(dir);
      const afterDb = sqliteSnapshot(path.join(dir, 'history.db'));
      assert.equal(afterDb.userVersion, 1, `${gen}: sqlite user_version=1`);
      assert.deepEqual(afterDb.rows, beforeDb.rows, `${gen}: 历史行与 save_path 保持`);
      assert.deepEqual(afterDb.assets, beforeDb.assets, `${gen}: assets 表保持`);
      history.init('');

      // 播放队列与下载队列
      assert.deepEqual(JSON.parse(fs.readFileSync(path.join(dir, 'play-queue.json'), 'utf8')), originPlayQueue,
        `${gen}: 播放队列持久化保持`);
      assert.deepEqual(JSON.parse(fs.readFileSync(path.join(dir, 'queue.json'), 'utf8')), originQueue,
        `${gen}: 下载队列持久化保持`);
    } finally {
      cleanTmp(dir);
    }
  });
}

test('升级矩阵 future：高版本 prefsVersion=99 快照被安全忽略，原文件字节哈希不变', () => {
  const dir = mkTmp('upgrade-future-');
  try {
    copyFixture('future', dir);
    const fp = path.join(dir, 'prefs.json');
    const before = sha256(fp);
    prefs.init(dir);
    const all = prefs.getAll();
    assert.equal(all.futureOnlyFlag, 'do-not-downgrade-or-clear', '高版本内容在内存中可读，不被清空');
    assert.equal(all.prefsVersion, 99, '不得把高版本版本号降级改写为 1');
    prefs.destroy();
    assert.equal(sha256(fp), before, '原文件哈希未变 / 成功回滚：高版本快照不写盘覆盖');
    assert.equal(fs.readdirSync(dir).filter((n) => n.startsWith('prefs.json.pre-migrate-')).length, 0,
      '高版本快照不触发迁移备份');
  } finally {
    cleanTmp(dir);
  }
});

test('备份迁移矩阵：v1/v2/v3 歌单·红心·历史零丢失，v3 幂等，future 被拒绝', () => {
  for (const ver of ['v1', 'v2', 'v3']) {
    const file = path.join(FIXTURES, 'backups', `backup-${ver}.json`);
    const raw = fs.readFileSync(file, 'utf8');
    const r = migrateBackup(JSON.parse(raw));
    assert.equal(r.toVersion, 3, `${ver}: 升到当前备份 schema`);
    assert.equal(r.skipped, false);
    const data = r.payload.data;
    assert.ok(Array.isArray(data.userPlaylists) && data.userPlaylists.length >= 2, `${ver}: 歌单条数不丢`);
    assert.ok(data.userPlaylists.some((p) => p.id === 'favorites'), `${ver}: 红心歌单不丢`);
    assert.ok(Array.isArray(data.downloadHistory) && data.downloadHistory.length >= 1, `${ver}: 下载历史不丢`);
    assert.ok(Array.isArray(data.downloadTemplates) && data.downloadTemplates.length >= 1, `${ver}: 模板不丢`);
    const again = migrateBackup(r.payload);
    assert.deepEqual(again.applied, [], `${ver}: 重复迁移幂等`);
    assert.deepEqual(again.payload, r.payload, `${ver}: 幂等不改内容`);
  }
  const futureRaw = fs.readFileSync(path.join(FIXTURES, 'backups', 'backup-future.json'), 'utf8');
  const future = migrateBackup(JSON.parse(futureRaw));
  assert.equal(future.skipped, true, 'version 99 必须拒绝');
  assert.equal(future.toVersion, 99, '不得降级改写高版本备份');
  assert.equal(JSON.stringify(future.payload), JSON.stringify(JSON.parse(futureRaw)), '原备份内容逐字不变');
});

// ---------- FR-D2：故障注入（注入式 fs，零真实磁盘故障） ----------

/** 构造注入式 fs 存根：在真实临时目录上转发，按脚本注入错误码 */
function makeFaultFs(dir, plan) {
  const calls = { writes: 0, unlinks: 0, waits: [] };
  const io = {
    readdirSync: (d) => fs.readdirSync(d),
    unlinkSync: (f) => { calls.unlinks++; return fs.unlinkSync(f); },
    writeFileSync: (f, content, enc) => {
      calls.writes++;
      const err = plan.onWrite && plan.onWrite(calls.writes, f);
      if (err) throw err;
      if (!plan.skipRealWrite) return fs.writeFileSync(f, content, enc);
      return undefined;
    },
    renameSync: (a, b) => {
      const err = plan.onRename && plan.onRename(calls.writes, a, b);
      if (err) throw err;
      return fs.renameSync(a, b);
    },
  };
  const wait = (ms) => { calls.waits.push(ms); };
  return { io, wait, calls, dir };
}

test('故障注入 ENOSPC：原文件哈希未变 / 临时文件已清理 / 报错入调用方', () => {
  const dir = mkTmp('fault-enospc-');
  try {
    const fp = path.join(dir, 'prefs.json');
    fs.writeFileSync(fp, JSON.stringify({ userPlaylists: ['keep-me'], prefsVersion: 1 }), 'utf8');
    const before = sha256(fp);
    const { io, calls } = makeFaultFs(dir, {
      onWrite: () => Object.assign(new Error('ENOSPC: no space left on device'), { code: 'ENOSPC' }),
    });
    assert.throws(() => atomicWriteJson(fp, { userPlaylists: [] }, 2, { fs: io, wait: () => {} }), /ENOSPC/);
    assert.equal(calls.writes, 1, 'ENOSPC 不重试');
    assert.equal(calls.unlinks, 1, '半截 .tmp 必须清理');
    assert.equal(sha256(fp), before, '原文件哈希未变 / 成功回滚');
    assert.ok(!fs.existsSync(fp + '.tmp'), '无孤儿临时文件');
  } finally {
    cleanTmp(dir);
  }
});

test('故障注入 EPERM/EBUSY：有上限退避重试后成功，等待序列有界', () => {
  const dir = mkTmp('fault-retry-ok-');
  try {
    const fp = path.join(dir, 'prefs.json');
    fs.writeFileSync(fp, JSON.stringify({ v: 0 }), 'utf8');
    const codes = ['EPERM', 'EBUSY'];
    const { io, wait, calls } = makeFaultFs(dir, {
      onWrite: (n) => n <= codes.length ? Object.assign(new Error(codes[n - 1]), { code: codes[n - 1] }) : null,
    });
    atomicWriteJson(fp, { v: 1 }, 2, { fs: io, wait });
    assert.deepEqual(calls.waits, [200, 500], '退避序列按 200/500ms 注入，未真实 sleep');
    assert.deepEqual(JSON.parse(fs.readFileSync(fp, 'utf8')), { v: 1 }, '重试后写入完整新内容');
    assert.ok(!fs.existsSync(fp + '.tmp'), '无孤儿临时文件');
  } finally {
    cleanTmp(dir);
  }
});

test('故障注入 EPERM/EBUSY 耗尽：最多重试 3 次，原文件哈希未变', () => {
  const dir = mkTmp('fault-retry-exhaust-');
  try {
    const fp = path.join(dir, 'prefs.json');
    fs.writeFileSync(fp, JSON.stringify({ v: 'original' }), 'utf8');
    const before = sha256(fp);
    const { io, wait, calls } = makeFaultFs(dir, {
      onWrite: () => Object.assign(new Error('EBUSY'), { code: 'EBUSY' }),
    });
    assert.throws(() => atomicWriteJson(fp, { v: 'new' }, 2, { fs: io, wait }), /EBUSY/);
    assert.equal(calls.writes, 4, '首次 + 最多 3 次重试');
    assert.deepEqual(calls.waits, [200, 500, 1000], '退避总耗时有界 1.7s');
    assert.equal(sha256(fp), before, '原文件哈希未变 / 成功回滚');
    assert.equal(calls.unlinks, 4, '每次失败都清理 .tmp');
  } finally {
    cleanTmp(dir);
  }
});

test('故障注入 kill -9（写 tmp 后 rename 前）：原文件完好，启动清理回收孤儿 tmp', () => {
  const dir = mkTmp('fault-kill9-');
  try {
    const fp = path.join(dir, 'prefs.json');
    fs.writeFileSync(fp, JSON.stringify({ userPlaylists: ['survivor'], prefsVersion: 1 }), 'utf8');
    const before = sha256(fp);
    fs.writeFileSync(fp + '.tmp', '{"userPlaylists":', 'utf8'); // 半截临时文件
    const removed = cleanupOrphanTemps(dir);
    assert.deepEqual(removed, ['prefs.json.tmp'], '启动清理回收孤儿临时文件');
    assert.equal(sha256(fp), before, '原文件哈希未变 / 成功回滚');
    prefs.init(dir);
    assert.deepEqual(prefs.getAll().userPlaylists, ['survivor'], '重启后原配置完好可读');
  } finally {
    cleanTmp(dir);
  }
});

test('升级前备份最多保留 2 代：不覆盖最后一份完好备份', () => {
  const dir = mkTmp('fault-backups-');
  try {
    const fp = path.join(dir, 'prefs.json');
    fs.writeFileSync(fp, '{"prefsVersion":0}', 'utf8');
    for (const ts of [1000, 2000, 3000, 4000]) {
      fs.copyFileSync(fp, `${fp}.pre-migrate-${ts}`);
    }
    const kept = prunePreUpgradeBackups(fp, { keep: 2 });
    assert.deepEqual(kept, ['prefs.json.pre-migrate-3000', 'prefs.json.pre-migrate-4000']);
    assert.ok(fs.existsSync(`${fp}.pre-migrate-4000`), '最后一份完好备份必须保留');
    assert.ok(!fs.existsSync(`${fp}.pre-migrate-1000`) && !fs.existsSync(`${fp}.pre-migrate-2000`));
  } finally {
    cleanTmp(dir);
  }
});
