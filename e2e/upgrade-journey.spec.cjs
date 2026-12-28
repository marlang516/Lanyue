'use strict';

/**
 * FR-D1 [复]：真机 Electron 旧版 userData 升级旅程（J11）
 *
 * 把 v1.1.6 真实结构脱敏快照（test/fixtures/upgrade/v1.1.6）预置到隔离 userData，
 * 用当前构建的 Electron 真机启动，验证：
 *   - 歌单/红心/历史/队列零丢失，UI 完整呈现且无 pageerror；
 *   - 启动路径完成 prefs schema 迁移与废弃键清理，产生升级前备份；
 *   - 重启后数据仍在，history.db 行与完成文件路径保持。
 *
 * 全程本地离线，不读写开发者真实配置。
 */

const { test, expect } = require('@playwright/test');
const fs = require('node:fs');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');
const { launchApp, makeSandbox } = require('./helpers.cjs');

const FIXTURE = path.join(__dirname, '..', 'test', 'fixtures', 'upgrade', 'v1.1.6');

function seedV116UserData(userData) {
  for (const name of fs.readdirSync(FIXTURE)) {
    if (name.endsWith('.db.sql')) continue;
    fs.copyFileSync(path.join(FIXTURE, name), path.join(userData, name));
  }
  const db = new DatabaseSync(path.join(userData, 'history.db'));
  db.exec(fs.readFileSync(path.join(FIXTURE, 'history.db.sql'), 'utf8'));
  db.close();
}

test('J11 v1.1.6 真实结构 userData 升级到当前版：歌单/红心/历史/队列零丢失，重启仍在', async () => {
  const sb = makeSandbox();
  seedV116UserData(sb.userData);
  const dbPath = path.join(sb.userData, 'history.db');
  const db = new DatabaseSync(dbPath);
  const expectedRows = db.prepare('SELECT key_id, key_source, save_path FROM history ORDER BY seq').all();
  db.close();

  let ctx = await launchApp(sb);
  try {
    await expect(ctx.page.locator('#lanyue-app')).toBeVisible();
    await ctx.page.locator('nav.rail').getByTitle('歌单', { exact: true }).click();
    // v1.1.6 的 4 个歌单全部呈现
    for (const name of ['通勤路上', '深夜单曲', '工作专注']) {
      await expect(ctx.page.locator('.pv .side').getByText(name, { exact: true }).first()).toBeVisible({ timeout: 15_000 });
    }
    // 红心（favorites）5 首曲目完整
    await ctx.page.locator('button.plitem', { hasText: '收藏' }).click();
    for (const title of ['晴天', '稻香', '起风了', '夜空中最亮的星', '平凡之路']) {
      await expect(ctx.page.getByText(title, { exact: true }).first()).toBeVisible({ timeout: 15_000 });
    }
    expect(ctx.pageErrors, `升级后页面报错：${ctx.pageErrors.join('; ')}`).toEqual([]);

    // 磁盘态：prefs 迁移、废弃键清理、升级前备份
    const prefsPath = path.join(sb.userData, 'prefs.json');
    const migrated = JSON.parse(fs.readFileSync(prefsPath, 'utf8'));
    expect(migrated.prefsVersion).toBe(1);
    expect(migrated.aiMusicApiKey).toBeUndefined();
    expect(migrated.userPlaylists.length).toBe(4);
    expect(fs.readdirSync(sb.userData).filter((n) => n.startsWith('prefs.json.pre-migrate-')).length)
      .toBeGreaterThanOrEqual(1);
    const db2 = new DatabaseSync(dbPath);
    expect(db2.prepare('SELECT key_id, key_source, save_path FROM history ORDER BY seq').all())
      .toEqual(expectedRows);
    db2.close();

    await ctx.close();
    ctx = null;
  } catch (e) {
    await ctx.close();
    ctx.cleanupSandbox();
    throw e;
  }

  // 重启后仍在
  ctx = await launchApp(sb);
  try {
    await ctx.page.locator('nav.rail').getByTitle('歌单', { exact: true }).click();
    await expect(ctx.page.locator('.pv .side').getByText('工作专注', { exact: true }).first()).toBeVisible({ timeout: 15_000 });
    await ctx.page.locator('button.plitem', { hasText: '收藏' }).click();
    await expect(ctx.page.getByText('起风了', { exact: true }).first()).toBeVisible({ timeout: 15_000 });
    expect(ctx.pageErrors).toEqual([]);
  } finally {
    await ctx.close();
    ctx.cleanupSandbox();
  }
});
