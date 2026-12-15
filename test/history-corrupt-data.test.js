import test from 'node:test';
import assert from 'node:assert';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);

/**
 * 历史坏行容错（2026-12-12 评审 M-9）。
 *
 * data 列被截断/外部改写后，旧实现让 query() 直接抛错：历史页空白，
 * 「清空历史」也拿不到快照而失败 —— 一条坏数据同时废掉展示与唯一的手动恢复路径。
 * 现在坏行只跳过并记 warn；add 合并按「没有旧内容」处理；清空始终可用。
 */
const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const HISTORY = path.join(ROOT, 'src/utils/history.js');

function freshHistory() {
  delete require.cache[require.resolve(HISTORY)];
  return require(HISTORY);
}

function openDb(dir) {
  return new DatabaseSync(path.join(dir, 'history.db'));
}

test('坏 data 行：query 不抛错、坏行被跳过、好行照常返回', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hist-corrupt-'));
  const history = freshHistory();
  try {
    history.init(dir);
    history.add({ id: '1', source: 'qq', title: '好行', status: 'done', savePath: 'x.mp3' });
    const db = openDb(dir);
    db.prepare("UPDATE history SET data = '{broken' WHERE key_id = '1'").run();
    db.close();

    const r = history.query({ limit: 10 });
    assert.deepEqual(r.items, [], '坏行应被跳过而不是抛错');
  } finally {
    try { history.destroy(); } catch (_e) { /* 忽略 */ }
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('坏行存在时 add 仍能写入：按「无旧内容」合并，不中断', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hist-corrupt-add-'));
  const history = freshHistory();
  try {
    history.init(dir);
    history.add({ id: '2', source: 'qq', title: '旧', status: 'done', savePath: 'a.mp3' });
    const db = openDb(dir);
    db.prepare("UPDATE history SET data = 'not json' WHERE key_id = '2'").run();
    db.close();

    assert.doesNotThrow(() => history.add({ id: '2', source: 'qq', title: '新', status: 'done', savePath: 'a.mp3' }));
    const r = history.query({ limit: 10 });
    assert.equal(r.items.length, 1);
    assert.equal(r.items[0].title, '新', '新写入的数据必须完整落库');
  } finally {
    try { history.destroy(); } catch (_e) { /* 忽略 */ }
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('坏行存在时 findDownloaded 仍按 assets 索引返回最小形状', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hist-corrupt-find-'));
  const history = freshHistory();
  const file = path.join(dir, 'song.mp3');
  try {
    history.init(dir);
    fs.writeFileSync(file, 'x');
    history.add({ id: '3', source: 'qq', title: 'A', status: 'done', savePath: file });
    const db = openDb(dir);
    db.prepare("UPDATE history SET data = '[' WHERE key_id = '3'").run();
    db.close();

    const hit = history.findDownloaded('3', 'qq');
    assert.ok(hit, '坏历史行不该让去重判据失效');
    assert.equal(hit.savePath, file, '应由 assets 行合成最小形状');
  } finally {
    try { history.destroy(); } catch (_e) { /* 忽略 */ }
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('坏行存在时 clear 仍可执行（用户的手动恢复路径不能被废）', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hist-corrupt-clear-'));
  const history = freshHistory();
  try {
    history.init(dir);
    history.add({ id: '4', source: 'qq', title: 'A', status: 'done', savePath: 'x.mp3' });
    const db = openDb(dir);
    db.prepare("UPDATE history SET data = 'oops' WHERE key_id = '4'").run();
    db.close();

    assert.doesNotThrow(() => history.clear());
    assert.equal(history.query({ limit: 10 }).total, 0);
  } finally {
    try { history.destroy(); } catch (_e) { /* 忽略 */ }
    fs.rmSync(dir, { recursive: true, force: true });
  }
});