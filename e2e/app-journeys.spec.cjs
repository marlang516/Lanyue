'use strict';

/**
 * 首批 P0 用户旅程 E2E（真实 Electron + Vue 界面，全程本地离线数据）
 *
 * 覆盖：
 *  J1 冷启动非白屏 + 六导航/设置切换 + 交叉死档位不再暴露
 *  J2 中/英界面语言切换即时生效
 *  J3 原生选目录授权 → 本地曲库扫描 → 行内点播真实本地 WAV 出声 → 暂停
 *  J4 播放队列与单源交接开关重启持久化（重启不自动发声）
 *  J5 导出诊断包 UI 全链路（确认弹窗 → 原生保存拦截 → 真实写盘与脱敏）
 *  J6 新建歌单（应用内输入弹窗）→ 本地保存 → 跨视图回来仍在
 *  J7 播放控制与队列边界：暂停/续播、下一首/上一首、队列清空停声
 *  J8 本地曲库关键词过滤与空态（离线数据）
 *  J9 歌单重命名 → 删除进回收站 → 恢复 → 重启持久化（CRUD）
 *  J10 设置 → 高级 WebDAV 云同步面板：保存配置（密码密文）+ 立即同步失败提示
 */

const { test, expect } = require('@playwright/test');
const fs = require('node:fs');
const path = require('node:path');
const { launchApp, writeSineWav, mockOpenDirectory, mockSaveDialog } = require('./helpers.cjs');

const zh = require('../src/renderer/app/core/lang/zh.json');

async function openNav(ctx, label) {
  await ctx.page.locator('nav.rail').getByTitle(label, { exact: true }).click();
}

test('J1 冷启动渲染非白屏，七个视图切换无 pageerror，交叉死档位不在界面露出', async () => {
  const ctx = await launchApp();
  try {
    await expect(ctx.page.locator('#lanyue-app')).toBeVisible();
    await expect(ctx.page.locator('nav.rail')).toBeVisible();

    for (const label of ['搜索', '曲库', '最近', '下载', '歌单', '发现']) {
      await openNav(ctx, label);
      await expect(ctx.page.locator('nav.rail').getByTitle(label, { exact: true })).toHaveAttribute('aria-current', 'page');
    }

    await openNav(ctx, '设置');
    await expect(ctx.page.locator('button.navb', { hasText: '播放' })).toBeVisible();
    await ctx.page.locator('button.navb', { hasText: '播放' }).click();
    await expect(ctx.page.locator('.body').getByText('单源交接', { exact: true })).toBeVisible();
    // Phase 0 R-01：生产恒硬切，交叉时长档位按钮不得出现在界面上误导用户
    await expect(ctx.page.locator('.body').getByText('无缝交叉', { exact: true })).toHaveCount(0);

    expect(ctx.pageErrors, `页面运行时报错：${ctx.pageErrors.join('; ')}`).toEqual([]);
  } finally {
    await ctx.close();
    ctx.cleanupSandbox();
  }
});

test('J2 设置页切换 English / 简体中文，侧边导航文案实时跟随', async () => {
  const ctx = await launchApp();
  try {
    await openNav(ctx, '设置');
    await ctx.page.getByRole('button', { name: 'English', exact: true }).click();
    await expect(ctx.page.locator('nav.rail').getByTitle('Search', { exact: true })).toBeVisible();
    await expect(ctx.page.locator('nav.rail').getByTitle('Settings', { exact: true })).toBeVisible();

    await ctx.page.getByRole('button', { name: 'Simplified Chinese', exact: true }).click();
    await expect(ctx.page.locator('nav.rail').getByTitle('搜索', { exact: true })).toBeVisible();
    await expect(ctx.page.locator('nav.rail').getByTitle('设置', { exact: true })).toBeVisible();
  } finally {
    await ctx.close();
    ctx.cleanupSandbox();
  }
});

test('J3 本地选目录经原生授权登记后扫描出 WAV，点播放真实出声并可暂停', async () => {
  const ctx = await launchApp();
  try {
    writeSineWav(path.join(ctx.sandbox.musicDir, 'E2ETrackAlpha.wav'), 440, 8);
    writeSineWav(path.join(ctx.sandbox.musicDir, 'E2ETrackBeta.wav'), 660, 8);
    fs.writeFileSync(path.join(ctx.sandbox.musicDir, 'readme-noise.txt'), 'not audio');

    await mockOpenDirectory(ctx.electronApp, ctx.sandbox.musicDir);
    await openNav(ctx, '曲库');
    await ctx.page.getByRole('button', { name: zh['local.chooseDir'] }).click();

    await expect(ctx.page.getByText('E2ETrackAlpha', { exact: false }).first()).toBeVisible({ timeout: 30_000 });
    await expect(ctx.page.getByText('E2ETrackBeta', { exact: false }).first()).toBeVisible();
    await expect(ctx.page.getByText('readme-noise', { exact: false })).toHaveCount(0);

    // 点第一行的播放按钮（aria-label 为「播放」）
    await ctx.page.getByRole('button', { name: zh['pl.row.play'], exact: true }).first().click();
    const pauseBtn = ctx.page.getByRole('button', { name: zh['player.pause'], exact: true });
    await expect(pauseBtn).toBeVisible({ timeout: 30_000 });
    await expect(ctx.page.locator('body')).toContainText('E2ETrack');

    await ctx.page.waitForTimeout(1200);
    await pauseBtn.click();
    await expect(ctx.page.locator('button.pp')).toHaveAttribute('aria-label', zh['player.play']);
    expect(ctx.pageErrors).toEqual([]);
  } finally {
    await ctx.close();
    ctx.cleanupSandbox();
  }
});

test('J4 单源交接开关与播放队列在重启后恢复，且重启后不自动播放', async () => {
  const ctx1 = await launchApp();
  const sb = ctx1.sandbox;
  try {
    writeSineWav(path.join(ctx1.sandbox.musicDir, 'RestartQueueSong.wav'), 523, 8);
    await mockOpenDirectory(ctx1.electronApp, ctx1.sandbox.musicDir);
    await openNav(ctx1, '曲库');
    await ctx1.page.getByRole('button', { name: zh['local.chooseDir'] }).click();
    await expect(ctx1.page.getByText('RestartQueueSong', { exact: false }).first()).toBeVisible({ timeout: 30_000 });
    await ctx1.page.getByRole('button', { name: zh['pl.row.play'], exact: true }).first().click();
    await expect(ctx1.page.getByRole('button', { name: zh['player.pause'], exact: true })).toBeVisible({ timeout: 30_000 });
    // 暂停后再退出，确保进度/队列落盘且不自动播放
    await ctx1.page.getByRole('button', { name: zh['player.pause'], exact: true }).click();

    await openNav(ctx1, '设置');
    await ctx1.page.locator('button.navb', { hasText: '播放' }).click();
    const handoffGroup = ctx1.page.locator('.group', { hasText: zh['settings.playback.handoff'] });
    await handoffGroup.getByRole('button', { name: zh['settings.playback.on'], exact: true }).click();
    await expect(handoffGroup.getByRole('button', { name: zh['settings.playback.on'], exact: true })).toHaveAttribute('aria-pressed', 'true');
    // 切回曲库确保队列落盘完成后退出
    await openNav(ctx1, '曲库');
    await ctx1.close();
  } catch (e) {
    await ctx1.close();
    throw e;
  }

  const ctx2 = await launchApp(sb);
  try {
    await expect(ctx2.page.locator('nav.rail')).toBeVisible();
    await expect(ctx2.page.locator('button.pp')).toHaveAttribute('aria-label', zh['player.play']);
    await expect(ctx2.page.locator('body')).toContainText('RestartQueueSong');

    await openNav(ctx2, '设置');
    await ctx2.page.locator('button.navb', { hasText: '播放' }).click();
    const handoffGroup2 = ctx2.page.locator('.group', { hasText: zh['settings.playback.handoff'] });
    await expect(handoffGroup2.getByRole('button', { name: zh['settings.playback.on'], exact: true })).toHaveAttribute('aria-pressed', 'true');
  } finally {
    await ctx2.close();
    ctx2.cleanupSandbox();
  }
});

test('J5 导出诊断包：确认弹窗后写出真实脱敏文件', async () => {
  const ctx = await launchApp();
  try {
    const outFile = path.join(ctx.sandbox.root, 'e2e-diagnostics.txt');
    await mockSaveDialog(ctx.electronApp, outFile);

    await openNav(ctx, '设置');
    await ctx.page.locator('button.navb', { hasText: '高级' }).click();
    await ctx.page.getByRole('button', { name: zh['settings.advanced.exportDiagnostics'], exact: true }).click();

    // 应用内确认弹窗：点 okText（common.confirm = 确定）
    const okBtn = ctx.page.getByRole('button', { name: zh['common.confirm'], exact: true });
    await expect(okBtn).toBeVisible();
    await okBtn.click();

    await expect.poll(() => (fs.existsSync(outFile) ? fs.statSync(outFile).size : 0), { timeout: 20_000 }).toBeGreaterThan(500);
    const text = fs.readFileSync(outFile, 'utf8');
    expect(text).toContain('揽乐 Lanyue 诊断包');
    expect(text).toContain('运行环境');
    expect(text).toContain('设置摘要');
  } finally {
    await ctx.close();
    ctx.cleanupSandbox();
  }
});

test('J6 新建歌单经应用内弹窗落库，切换视图返回后仍存在', async () => {
  const ctx = await launchApp();
  try {
    await openNav(ctx, '歌单');
    await ctx.page.getByRole('button', { name: zh['pl.newTitle'], exact: true }).first().click();

    const targetInput = ctx.page.getByPlaceholder(zh['pl.namePlaceholder'], { exact: true });
    await targetInput.fill('E2E 深夜歌单');
    await ctx.page.locator('button.ly-btn-primary', { hasText: zh['pl.create'] }).last().click();

    await expect(ctx.page.getByText('E2E 深夜歌单', { exact: true }).first()).toBeVisible({ timeout: 15_000 });
    await openNav(ctx, '发现');
    await openNav(ctx, '歌单');
    await expect(ctx.page.getByText('E2E 深夜歌单', { exact: true }).first()).toBeVisible();
    expect(ctx.pageErrors).toEqual([]);
  } finally {
    await ctx.close();
    ctx.cleanupSandbox();
  }
});

test('J7 播放控制与队列边界：暂停/续播、下一首/上一首、清空队列停声', async () => {
  const ctx = await launchApp();
  try {
    writeSineWav(path.join(ctx.sandbox.musicDir, 'BoundaryOne.wav'), 440, 8);
    writeSineWav(path.join(ctx.sandbox.musicDir, 'BoundaryTwo.wav'), 550, 8);
    writeSineWav(path.join(ctx.sandbox.musicDir, 'BoundaryThree.wav'), 660, 8);
    await mockOpenDirectory(ctx.electronApp, ctx.sandbox.musicDir);
    await openNav(ctx, '曲库');
    await ctx.page.getByRole('button', { name: zh['local.chooseDir'] }).click();
    await expect(ctx.page.getByText('BoundaryOne', { exact: false }).first()).toBeVisible({ timeout: 30_000 });

    const firstTitle = (await ctx.page.locator('.body .row .t').first().innerText()).trim();
    expect(firstTitle).toContain('Boundary');

    await ctx.page.getByRole('button', { name: zh['pl.row.play'], exact: true }).first().click();
    await expect(ctx.page.locator('button.pp')).toHaveAttribute('aria-label', zh['player.pause'], { timeout: 30_000 });
    await expect(ctx.page.locator('.pb')).toContainText(firstTitle, { timeout: 15_000 });

    await ctx.page.locator('button.pp').click();
    await expect(ctx.page.locator('button.pp')).toHaveAttribute('aria-label', zh['player.play']);
    await ctx.page.locator('button.pp').click();
    await expect(ctx.page.locator('button.pp')).toHaveAttribute('aria-label', zh['player.pause']);

    // 下一首切走再上一首回来（按实际歌名判定，避免曲库排序差异）
    await ctx.page.getByRole('button', { name: zh['player.nextSong'], exact: true }).click();
    await expect(ctx.page.locator('.pb')).not.toContainText(firstTitle, { timeout: 15_000 });
    await ctx.page.getByRole('button', { name: zh['player.prevSong'], exact: true }).click();
    await expect(ctx.page.locator('.pb')).toContainText(firstTitle, { timeout: 15_000 });

    await ctx.page.getByRole('button', { name: zh['player.playQueue'], exact: true }).click();
    await expect(ctx.page.getByRole('dialog', { name: zh['player.queue.title'] })).toBeVisible();
    await ctx.page.getByRole('button', { name: zh['player.queue.clearAll'], exact: true }).click();
    await expect(ctx.page.getByText(zh['player.queue.emptyBrief'])).toBeVisible();
    await expect(ctx.page.locator('button.pp')).toHaveAttribute('aria-label', zh['player.play']);
    expect(ctx.pageErrors).toEqual([]);
  } finally {
    await ctx.close();
    ctx.cleanupSandbox();
  }
});

test('J8 本地曲库关键词过滤：命中保留未命中隐藏，无结果给空态', async () => {
  const ctx = await launchApp();
  try {
    writeSineWav(path.join(ctx.sandbox.musicDir, 'FilterAlpha.wav'), 440, 4);
    writeSineWav(path.join(ctx.sandbox.musicDir, 'FilterBeta.wav'), 660, 4);
    await mockOpenDirectory(ctx.electronApp, ctx.sandbox.musicDir);
    await openNav(ctx, '曲库');
    await ctx.page.getByRole('button', { name: zh['local.chooseDir'] }).click();
    await expect(ctx.page.getByText('FilterAlpha', { exact: false }).first()).toBeVisible({ timeout: 30_000 });

    const filterInput = ctx.page.getByPlaceholder(zh['local.filterPh'], { exact: true });
    await filterInput.fill('Alpha');
    await expect(ctx.page.getByText('FilterAlpha', { exact: false }).first()).toBeVisible();
    await expect(ctx.page.getByText('FilterBeta', { exact: false })).toHaveCount(0);

    await filterInput.fill('NoSuchSongXYZ');
    await expect(ctx.page.getByText('FilterAlpha', { exact: false })).toHaveCount(0);
    await expect(ctx.page.locator('.ly-empty')).toBeVisible();

    await filterInput.fill('');
    await expect(ctx.page.getByText('FilterBeta', { exact: false }).first()).toBeVisible();
    expect(ctx.pageErrors).toEqual([]);
  } finally {
    await ctx.close();
    ctx.cleanupSandbox();
  }
});

test('J9 歌单 CRUD：重命名 → 删除进回收站 → 恢复 → 重启后仍在', async () => {
  const ctx1 = await launchApp();
  const sb = ctx1.sandbox;
  let ctx = ctx1;
  try {
    await openNav(ctx, '歌单');
    await ctx.page.getByRole('button', { name: zh['pl.newTitle'], exact: true }).first().click();
    await ctx.page.getByPlaceholder(zh['pl.namePlaceholder'], { exact: true }).fill('E2E 原歌单');
    await ctx.page.locator('.dlg button.ly-btn-primary').click();
    await expect(ctx.page.getByText('E2E 原歌单', { exact: true }).first()).toBeVisible({ timeout: 15_000 });

    // 选中该歌单 → 重命名
    await ctx.page.locator('button.plitem', { hasText: 'E2E 原歌单' }).click();
    await ctx.page.locator('.hacts button[aria-label="' + zh['pl.moreActions'] + '"]').click();
    await ctx.page.locator('.hmore button', { hasText: zh['pl.rename'] }).click();
    const renameInput = ctx.page.locator('.dlg input.ly-input');
    await expect(renameInput).toBeVisible();
    await renameInput.fill('E2E 已重命名');
    await ctx.page.locator('.dlg button.ly-btn-primary').click();
    await expect(ctx.page.getByText('E2E 已重命名', { exact: true }).first()).toBeVisible({ timeout: 15_000 });

    // 删除 → 进回收站 → 恢复
    await ctx.page.locator('.hacts button[aria-label="' + zh['pl.moreActions'] + '"]').click();
    await ctx.page.locator('.hmore button[aria-label="' + zh['pl.deleteLabel'].replace('{name}', 'E2E 已重命名') + '"]').click();
    await ctx.page.locator('.dlg button.ly-btn-danger').click();
    await expect(ctx.page.getByText('E2E 已重命名', { exact: true })).toHaveCount(0);
    await ctx.page.locator('button.plitem.trash').click();
    await expect(ctx.page.getByText('E2E 已重命名', { exact: true }).first()).toBeVisible({ timeout: 15_000 });
    await ctx.page.getByRole('button', { name: zh['pl.restore'], exact: true }).click();
    await ctx.page.locator('.pv .side').getByText('E2E 已重命名', { exact: true }).first().waitFor({ timeout: 15_000 });

    await ctx.close();
    ctx = null;
  } catch (e) {
    await ctx1.close();
    ctx1.cleanupSandbox();
    throw e;
  }

  const ctx2 = await launchApp(sb);
  try {
    await openNav(ctx2, '歌单');
    await expect(ctx2.page.getByText('E2E 已重命名', { exact: true }).first()).toBeVisible({ timeout: 15_000 });
    expect(ctx2.pageErrors).toEqual([]);
  } finally {
    await ctx2.close();
    ctx2.cleanupSandbox();
  }
});

test('J10 设置 → 高级 WebDAV 面板：保存配置（密码不落明文）并触发立即同步', async () => {
  const ctx = await launchApp();
  try {
    await openNav(ctx, '设置');
    await ctx.page.locator('button.navb', { hasText: zh['settings.advanced'] }).click();
    const group = ctx.page.locator('.group', { hasText: zh['settings.advanced.webdavTitle'] });
    await expect(group).toBeVisible();

    await group.getByLabel(zh['settings.advanced.webdavUrl']).fill('http://127.0.0.1:9/dav');
    await group.getByLabel(zh['settings.advanced.webdavUser']).fill('e2e-user');
    await group.getByLabel(zh['settings.advanced.webdavPass']).fill('{{SECRET_x9k2m4q7}}');
    await group.getByRole('button', { name: zh['settings.playback.on'], exact: true }).click();
    await group.getByRole('button', { name: zh['settings.advanced.webdavSave'], exact: true }).click();

    await expect(group.getByText(zh['settings.advanced.webdavSaved'])).toBeVisible({ timeout: 15_000 });
    await expect(group.getByLabel(zh['settings.advanced.webdavPass'])).toHaveAttribute('placeholder', zh['settings.advanced.webdavPassSaved']);

    // 密码必须走密文存储：prefs.json 里不得出现明文
    await ctx.page.waitForTimeout(900);
    const prefsPath = path.join(ctx.sandbox.userData, 'prefs.json');
    if (fs.existsSync(prefsPath)) {
      const raw = fs.readFileSync(prefsPath, 'utf8');
      expect(raw).toContain('http://127.0.0.1:9/dav');
      expect(raw).not.toContain('{{SECRET_x9k2m4q7}}');
    }

    // 立即同步指向不可达端口：应给出「同步失败：…」可读提示（不崩、不白屏）
    await group.getByRole('button', { name: zh['settings.advanced.webdavSyncNow'], exact: true }).click();
    await expect(group).toContainText('同步失败', { timeout: 20_000 });
    expect(ctx.pageErrors).toEqual([]);
  } finally {
    await ctx.close();
    ctx.cleanupSandbox();
  }
});
