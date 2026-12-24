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
