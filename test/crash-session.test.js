/**
 * FR-E2 会话标记单测：区分正常退出与非预期退出（崩溃/强杀/断电）。
 * 纯逻辑 + 注入式 fs，不需要 electron 与真实磁盘。
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const marker = require('../src/main/sessionMarker');

/** 极简内存 fs：只实现 sessionMarker 用到的方法 */
function memFs(initial = {}) {
  const files = new Map(Object.entries(initial));
  return {
    files,
    readFileSync(p) {
      if (!files.has(p)) { const e = new Error('ENOENT'); e.code = 'ENOENT'; throw e; }
      return files.get(p);
    },
    writeFileSync(p, data) { files.set(p, String(data)); },
    renameSync(from, to) {
      if (!files.has(from)) { const e = new Error('ENOENT'); e.code = 'ENOENT'; throw e; }
      files.set(to, files.get(from));
      files.delete(from);
    },
  };
}

test('首次启动：无状态文件时按全新安装处理，不误记崩溃', () => {
  const fs = memFs();
  const r = marker.beginSession(fs, '/u/session-state.json', '2026-12-25T10:00:00Z');
  assert.equal(r.previousUnclean, false);
  assert.equal(r.state.unexpectedExits, 0);
  assert.equal(r.state.sessions, 1);
  assert.equal(r.state.open, true);
});

test('正常退出后再次启动：不计非预期退出', () => {
  const fs = memFs();
  marker.beginSession(fs, '/u/s.json', '2026-12-25T10:00:00Z');
  marker.markCleanExit(fs, '/u/s.json', '2026-12-25T10:05:00Z');
  const r = marker.beginSession(fs, '/u/s.json', '2026-12-25T11:00:00Z');
  assert.equal(r.previousUnclean, false);
  assert.equal(r.state.unexpectedExits, 0);
  assert.equal(r.state.lastCleanExitAt, '2026-12-25T10:05:00.000Z');
});

test('上次未写正常退出标记（崩溃/强杀）：计数 +1 并记录时间', () => {
  const fs = memFs();
  marker.beginSession(fs, '/u/s.json', '2026-12-25T10:00:00Z');
  // 模拟进程直接消失：不调用 markCleanExit
  const r = marker.beginSession(fs, '/u/s.json', '2026-12-25T11:00:00Z');
  assert.equal(r.previousUnclean, true);
  assert.equal(r.state.unexpectedExits, 1);
  assert.equal(r.state.lastUncleanAt, '2026-12-25T11:00:00.000Z');
});

test('连续两次异常退出：计数累加，不因重启清零', () => {
  const fs = memFs();
  marker.beginSession(fs, '/u/s.json', '2026-12-25T10:00:00Z');
  marker.beginSession(fs, '/u/s.json', '2026-12-25T11:00:00Z');
  const r = marker.beginSession(fs, '/u/s.json', '2026-12-25T12:00:00Z');
  assert.equal(r.state.unexpectedExits, 2);
  assert.equal(r.state.sessions, 3);
});

test('状态文件损坏：按空状态处理，不抛异常、不误记计数', () => {
  const fs = memFs({ '/u/s.json': '{not json' });
  const r = marker.beginSession(fs, '/u/s.json', '2026-12-25T10:00:00Z');
  assert.equal(r.previousUnclean, false);
  assert.equal(r.state.unexpectedExits, 0);
});

test('脏值收敛：负数/字符串计数归零，非法时间归 null', () => {
  const s = marker.sanitizeState({ sessions: -5, unexpectedExits: 'abc', lastUncleanAt: 'x', open: 'yes' });
  assert.equal(s.sessions, 0);
  assert.equal(s.unexpectedExits, 0);
  assert.equal(s.lastUncleanAt, null);
  assert.equal(s.open, false);
});

test('readSummaryAsync：只暴露计数与时间，不含任何路径字段', async () => {
  const fs = memFs();
  marker.beginSession(fs, '/u/s.json', '2026-12-25T10:00:00Z');
  // 运行期诊断包走异步端口：只实现 readFile（Promise），不得触碰 *Sync
  const asyncPort = { readFile: async (p) => fs.readFileSync(p) };
  const sum = await marker.readSummaryAsync(asyncPort, '/u/s.json');
  assert.deepEqual(Object.keys(sum).sort(), ['bootCount', 'lastCleanExitAt', 'lastUncleanAt', 'unexpectedExits']);
  assert.equal(JSON.stringify(sum).includes('/u/'), false);
});

test('readSummaryAsync：文件缺失/损坏按空摘要返回，不抛', async () => {
  const asyncPort = { readFile: async () => { const e = new Error('ENOENT'); e.code = 'ENOENT'; throw e; } };
  const sum = await marker.readSummaryAsync(asyncPort, '/u/nope.json');
  assert.equal(sum.bootCount, 0);
  assert.equal(sum.unexpectedExits, 0);
});

test('listCrashDumpsAsync：递归 Crashpad 的 reports 子目录，只收 .dmp/.meta，默认最多 10 条', async () => {
  const dirent = (name, dir = false) => ({ name, isDirectory: () => dir, isFile: () => !dir });
  const top = [dirent('metadata'), dirent('settings.dat'), dirent('attachments', true), dirent('reports', true)];
  const reports = [];
  for (let i = 0; i < 14; i++) reports.push(dirent(`r${i}.dmp`));
  const asyncPort = {
    readdir: async (dir) => {
      if (String(dir).endsWith('reports')) return reports;
      if (String(dir).endsWith('attachments')) return [];
      return top;
    },
    stat: async (p) => ({ size: 100, mtime: new Date(`2026-12-25T10:${String(p.match(/r(\d+)/)[1] % 60).padStart(2, '0')}:00Z`) }),
  };
  const r = await marker.listCrashDumpsAsync(asyncPort, 'C:/u/CrashDumps');
  assert.equal(r.total, 14);
  assert.equal(r.dumps.length, 10);
  assert.ok(r.dumps.every((d) => d.name.endsWith('.dmp')));
  assert.ok(r.dumps.every((d) => d.name.startsWith('reports/')), '名字应为相对路径 reports/xxx.dmp');
  assert.ok(r.dumps.every((d) => !d.name.includes('C:/')), '不得出现绝对路径');
});

test('listCrashDumpsAsync：目录不存在时按 0 条报，不抛', async () => {
  const asyncPort = { readdir: async () => { const e = new Error('ENOENT'); e.code = 'ENOENT'; throw e; }, stat: async () => ({}) };
  assert.deepEqual(await marker.listCrashDumpsAsync(asyncPort, 'C:/nope'), { total: 0, dumps: [] });
});

test('isPersistableDir：拒绝空/相对/cwd 路径，避免把观测文件写进仓库', () => {
  const path = require('node:path');
  assert.equal(marker.isPersistableDir('', '/repo'), false);
  assert.equal(marker.isPersistableDir('userData', '/repo'), false);
  assert.equal(marker.isPersistableDir('/repo', '/repo'), false);
  assert.equal(marker.isPersistableDir(path.join('/repo', 'userData'), '/repo'), true);
});
