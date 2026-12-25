/**
 * Phase 2 工业级：跨版本数据迁移矩阵与故障注入测试。
 *
 * 覆盖：
 *   1. prefs 跨版本端到端：v0 格式 prefs.json（eqSettings 嵌套对象）升级到当前版本，
 *      数据不丢、prefsVersion 正确、且产生 .pre-migrate 备份。
 *   2. history 跨版本端到端：空/新库升级后 user_version=1、history 与 assets 双表存在。
 *   3. 故障注入：磁盘满（ENOSPC）与文件被占用时，prefs 读写不抛异常；
 *      atomicWriteJson 正常写入产出完整 JSON（替代“写到一半强杀”验证：正式文件
 *      永远是旧完整版或新完整版，永不半写）。
 *
 * 所有测试使用独立临时目录，测试结束清理，绝不读写用户真实配置。
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { migratePrefs, migrateBackup } = require('../src/utils/dataMigration');
const prefs = require('../src/utils/prefs');
const history = require('../src/utils/history');
const { DatabaseSync } = require('node:sqlite');
const { atomicWriteJson } = require('../src/utils/atomicFile');

// ---------- 辅助 ----------

function writeV0Prefs(dir) {
  const fp = path.join(dir, 'prefs.json');
  fs.writeFileSync(fp, JSON.stringify({ eqSettings: { preset: 'rock', gains: [1, 2, 3] } }), 'utf8');
  return fp;
}

function closePrefs() {
  // 重置 prefs 内部缓存，避免跨用例污染
  prefs.init('');
}

// ---------- prefs 跨版本端到端 ----------

test('prefs 跨版本端到端：v0 eqSettings 迁移为 eqPreset/eqGains，产生 .pre-migrate 备份', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'phase2-prefs-'));
  try {
    writeV0Prefs(dir);
    prefs.init(dir); // 首次加载：触发 migratePrefs + 立即落盘 + 备份
    prefs.destroy(); // 关掉防抖，重置缓存
    prefs.init(dir); // 再次加载：此时已是 v1，不再迁移
    const all = prefs.getAll();
    assert.equal(all.eqPreset, 'rock', 'eqSettings.preset 应展开为 eqPreset');
    assert.deepEqual(all.eqGains, [1, 2, 3], 'eqSettings.gains 应展开为 eqGains');
    assert.equal(all.prefsVersion, 1, 'prefs.json 应盖上当前版本号');
    // 磁盘上应有 .pre-migrate-* 备份，且内容为原始 v0 格式
    const entries = fs.readdirSync(dir);
    const backupFiles = entries.filter((e) => e.startsWith('prefs.json.pre-migrate-'));
    assert.ok(backupFiles.length >= 1, '应产生至少一个 .pre-migrate 备份文件');
    const backupContent = JSON.parse(fs.readFileSync(path.join(dir, backupFiles[0]), 'utf8'));
    assert.deepEqual(backupContent, { eqSettings: { preset: 'rock', gains: [1, 2, 3] } },
      '备份文件应保留原始 v0 内容');
    // 原文件已是 v1 格式
    const diskContent = JSON.parse(fs.readFileSync(path.join(dir, 'prefs.json'), 'utf8'));
    assert.equal(diskContent.prefsVersion, 1);
    assert.equal(prefs.get('eqPreset'), 'rock');
    prefs.init(''); // 释放句柄
  } finally {
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch (_e) { void _e; }
  }
});

test('prefs 已是 v1 时幂等：不再写入 .pre-migrate 备份，prefsVersion 保持 1', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'phase2-prefs-idem-'));
  try {
    fs.writeFileSync(path.join(dir, 'prefs.json'), JSON.stringify({ eqPreset: 'jazz', prefsVersion: 1 }), 'utf8');
    prefs.init(dir);
    prefs.destroy();
    prefs.init(dir);
    const all = prefs.getAll();
    assert.equal(all.eqPreset, 'jazz');
    assert.equal(all.prefsVersion, 1);
    const entries = fs.readdirSync(dir);
    const backupFiles = entries.filter((e) => e.startsWith('prefs.json.pre-migrate-'));
    assert.equal(backupFiles.length, 0, '已是 v1 时不应再产生备份');
    prefs.init('');
  } finally {
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch (_e) { void _e; }
  }
});

// ---------- history 跨版本端到端 ----------

test('history 跨版本端到端：新库升级后 user_version=1 且 history/assets 双表存在', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'phase2-hist-'));
  try {
    history.init(dir);
    const dbPath = path.join(dir, 'history.db');
    assert.ok(fs.existsSync(dbPath), 'history.db 应被创建');
    const db = new DatabaseSync(dbPath);
    const row = db.prepare('PRAGMA user_version').get();
    assert.equal(row.user_version, 1, '数据库 schema 版本应升至 1');
    const tables = db.prepare("SELECT name FROM sqlite_master WHERE type='table' ORDER BY name").all();
    const names = tables.map((t) => t.name);
    assert.ok(names.includes('history'), 'history 表应存在');
    assert.ok(names.includes('assets'), 'assets 表应存在');
    db.close();
    history.init(''); // 释放 history 内部 db 句柄
  } finally {
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch (_e) { void _e; }
  }
});

// ---------- 故障注入 ----------

test('prefs 故障注入：fs.writeFileSync 抛 ENOSPC（磁盘满）时 flush 不抛异常', () => {
  const origWriteFileSync = fs.writeFileSync;
  fs.writeFileSync = () => { throw Object.assign(new Error('ENOSPC: no space left on device'), { code: 'ENOSPC' }); };
  try {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'phase2-enospc-'));
    try {
      prefs.init(dir);
      prefs.set('enospcTest', 'value');
      assert.doesNotThrow(() => prefs.flush(), '磁盘满时 flush 不应抛异常');
      assert.doesNotThrow(() => prefs.set('enospcTest2', 'value2'), '磁盘满时 set 不应抛异常');
    } finally {
      prefs.init('');
      try { fs.rmSync(dir, { recursive: true, force: true }); } catch (_e) { void _e; }
    }
  } finally {
    fs.writeFileSync = origWriteFileSync;
  }
});

test('prefs 故障注入：文件被另一句柄占用（Windows）时 flush 不抛异常', () => {
  if (process.platform !== 'win32') {
    // 非 Windows 文件共享语义不同，跳过以避免误报
    return;
  }
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'phase2-lock-'));
  try {
    prefs.init(dir);
    prefs.set('lockTest', 'before');
    prefs.flush(); // 先确保文件存在
    const fp = path.join(dir, 'prefs.json');
    let fd;
    try {
      fd = fs.openSync(fp, 'r'); // 占用文件句柄（Windows 下阻止 rename 到该文件）
      assert.doesNotThrow(() => prefs.flush(), '文件被占用时 flush 不应抛异常');
    } finally {
      if (fd !== undefined) fs.closeSync(fd);
    }
    prefs.init('');
  } finally {
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch (_e) { void _e; }
  }
});

test('atomicWriteJson 正常写入产出完整 JSON（替代“写到一半强杀”验证）', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'phase2-atomic-'));
  try {
    const fp = path.join(dir, 'test.json');
    atomicWriteJson(fp, { a: 1, b: [2, 3], c: { d: 'x' }, e: null });
    const content = fs.readFileSync(fp, 'utf8');
    const parsed = JSON.parse(content);
    assert.deepEqual(parsed, { a: 1, b: [2, 3], c: { d: 'x' }, e: null },
      '原子写入产出的文件必须是完整可解析的 JSON');
  } finally {
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch (_e) { void _e; }
  }
});

test('migrateBackup 跨版本：v1 备份（含 eqSettings）升级为 v3，data.prefs 扁平化', () => {
  const payload = {
    version: 1,
    data: {
      eqSettings: { preset: 'classic', gains: [0.5, 0.5, 0.5] },
      eqPreset: 'user',
      userPlaylists: [{ id: 'p1', name: '我的歌单' }],
    },
  };
  const r = migrateBackup(payload);
  assert.equal(r.fromVersion, 1);
  assert.equal(r.toVersion, 3);
  assert.ok(r.applied.includes('v1->v2'), '应执行 v1->v2');
  assert.ok(r.applied.includes('v2->v3'), '应执行 v2->v3');
  assert.equal(r.payload.version, 3);
  // eqSettings 展开并并入 data.prefs（旧 eqPreset 优先，eqSettings 仅补缺）
  assert.equal(r.payload.data.prefs.eqPreset, 'user');
  assert.deepEqual(r.payload.data.prefs.eqGains, [0.5, 0.5, 0.5]);
  assert.deepEqual(r.payload.data.userPlaylists, [{ id: 'p1', name: '我的歌单' }]);
  // v1 文件的顶层 eqSettings 被保留（不删），供导入侧 legacy 分支读取
  assert.deepEqual(r.payload.data.eqSettings, { preset: 'classic', gains: [0.5, 0.5, 0.5] });
  // 原对象不污染
  assert.deepEqual(payload, { version: 1, data: { eqSettings: { preset: 'classic', gains: [0.5, 0.5, 0.5] }, eqPreset: 'user', userPlaylists: [{ id: 'p1', name: '我的歌单' }] } });
});
