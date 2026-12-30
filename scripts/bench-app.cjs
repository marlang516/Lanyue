#!/usr/bin/env node
/**
 * 真机 Electron 性能基准（scripts/bench-app.cjs）
 *
 * 度量用户能感知的端到端耗时：
 *   1. 冷启动到主窗口可见（含 Electron 进程启动 + 主进程初始化 + 首屏）
 *   2. 渲染进程 navigation timing、JS 堆与主进程各进程内存（app.getAppMetrics）
 *   3. 1000 / 5000 首歌单点击 → 虚拟列表首屏更新（页面内 rAF 计时，多轮取中位数）
 *
 * 先 npm run build，再 node scripts/bench-app.cjs [--json]
 * 仅供同机前后对比，跨机器没有意义。
 */
'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { launchApp } = require('../e2e/helpers.cjs');

const ROOT = path.join(__dirname, '..');

function median(xs) {
  const s = xs.slice().sort((a, b) => a - b);
  return s[Math.floor(s.length / 2)];
}

async function measureColdStart() {
  const t0 = Date.now();
  const ctx = await launchApp();
  try {
    await ctx.page.locator('#lanyue-app').waitFor({ state: 'visible', timeout: 45000 });
    const coldMs = Date.now() - t0;
    const nav = await ctx.page.evaluate(() => {
      const n = performance.getEntriesByType('navigation')[0];
      const mem = performance.memory || null;
      return {
        domContentLoadedMs: n ? n.domContentLoadedEventEnd : null,
        loadMs: n ? n.loadEventEnd : null,
        nowMs: performance.now(),
        heapUsedMb: mem ? mem.usedJSHeapSize / 1048576 : null,
        heapTotalMb: mem ? mem.totalJSHeapSize / 1048576 : null,
      };
    });
    await ctx.page.waitForTimeout(500);
    const metrics = await ctx.electronApp.evaluate(({ app }) => app.getAppMetrics().map((m) => ({
      type: m.type,
      workingSetMb: m.memory.workingSetSize / 1024,
      peakWorkingSetMb: m.memory.peakWorkingSetSize / 1024,
      privateBytesMb: m.memory.privateBytes / 1024,
    })));
    return { coldMs, nav, metrics };
  } finally {
    await ctx.close();
    ctx.cleanupSandbox();
  }
}

async function seedPlaylists(ctx, counts) {
  await ctx.page.evaluate(async (counts) => {
    for (const count of counts) {
      const songs = Array.from({ length: count }, (_, i) => ({
        id: 'perf' + count + '_' + i,
        source: 'netease',
        title: '性能基准歌曲 ' + i,
        artist: '歌手 ' + (i % 20),
        album: '专辑 ' + (i % 10),
        duration: 180000 + i,
      }));
      await window.musicAPI.saveUserPlaylist({ name: 'Perf ' + count, songs });
    }
  }, counts);
}

async function measureLargePlaylist(ctx, count) {
  const name = 'Perf ' + count;
  const result = await ctx.page.evaluate(async ({ name, count }) => {
    const items = Array.from(document.querySelectorAll('.plitem'));
    const item = items.find((el) => el.textContent.includes(name));
    if (!item) return { error: 'playlist item not found' };
    const t0 = performance.now();
    item.click();
    // 等两帧：Vue flush + 浏览器绘制
    await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    const ms = performance.now() - t0;
    const rows = document.querySelectorAll('.song-table .row').length;
    const vbody = document.querySelector('.song-table .vbody');
    const header = (document.querySelector('.detail .head h2') || {}).textContent || '';
    return { ms, count, renderedRows: rows, totalHeight: vbody ? vbody.style.height : null, header };
  }, { name, count });
  await ctx.page.waitForTimeout(100);
  return result;
}

async function main() {
  const args = process.argv.slice(2);
  if (!fs.existsSync(path.join(ROOT, 'dist', 'main', 'index.js'))) {
    console.error('缺少 dist/main/index.js —— 请先运行 npm run build');
    process.exit(2);
  }

  const coldRuns = [];
  for (let i = 0; i < 3; i++) coldRuns.push(await measureColdStart());
  const cold = {
    coldMs: median(coldRuns.map((r) => r.coldMs)),
    coldAll: coldRuns.map((r) => r.coldMs),
    nav: coldRuns[0].nav,
    metrics: coldRuns[0].metrics,
  };

  const ctx = await launchApp();
  const samples = { 1000: [], 5000: [] };
  try {
    await ctx.page.locator('#lanyue-app').waitFor({ state: 'visible', timeout: 45000 });
    const counts = [1000, 5000];
    await seedPlaylists(ctx, counts);
    await ctx.page.locator('nav.rail').getByTitle('歌单', { exact: true }).click();
    await ctx.page.waitForTimeout(400);
    // 预热一次（首次进入歌单页有 IPC 装载/组件挂载），之后交替点击取 5 轮中位数
    await measureLargePlaylist(ctx, 1000);
    for (let round = 0; round < 5; round++) {
      for (const count of counts) {
        const r = await measureLargePlaylist(ctx, count);
        if (r && !r.error) samples[count].push(r);
      }
    }
    await ctx.page.waitForTimeout(200);
  } finally {
    await ctx.close();
    ctx.cleanupSandbox();
  }

  const largePlaylist = [1000, 5000].map((count) => {
    const rs = samples[count];
    return {
      count,
      msMedian: median(rs.map((r) => r.ms)),
      msAll: rs.map((r) => Number(r.ms.toFixed(1))),
      renderedRows: rs.length ? rs[rs.length - 1].renderedRows : 0,
      totalHeight: rs.length ? rs[rs.length - 1].totalHeight : null,
      header: rs.length ? rs[rs.length - 1].header : '',
    };
  });

  const out = { at: new Date().toISOString(), coldStart: cold, largePlaylist };
  if (args.includes('--json')) {
    process.stdout.write(JSON.stringify(out, null, 2) + '\n');
  } else {
    console.log('冷启动到主窗口可见: ' + cold.coldMs + 'ms（3 次: ' + cold.coldAll.join(', ') + '）');
    console.log('  渲染 navigation: ' + JSON.stringify(cold.nav));
    console.log('  进程内存: ' + JSON.stringify(cold.metrics));
    for (const l of largePlaylist) {
      console.log(l.count + ' 首歌单点击 → 首屏渲染: ' + l.msMedian.toFixed(1) + 'ms（5 轮: '
        + l.msAll.join(', ') + '；渲染行 ' + l.renderedRows + '，vbody 高度 ' + l.totalHeight + '）');
    }
  }
}

main().catch((e) => {
  console.error(e && e.stack || e);
  process.exit(1);
});
