#!/usr/bin/env node
'use strict';
/* global window, document */

/**
 * 长稳 Soak 测试（FR-F3，scripts/soak-player.cjs）
 *
 * 与 e2e/app-journeys.spec.cjs 同构：真实 Electron + Vite 构建产物 + 独立临时 userData +
 * 本地正弦波 WAV（零公网依赖），但在数分钟内持续驱动「自动连播 / 随机切歌 / 歌词全屏页开关」，
 * 按固定间隔采样主进程 RSS、渲染进程 JS heap、<audio> 元素池、活动定时器与事件监听数，
 * 输出 CSV / JSON / Markdown 报告，并按稳态增长阈值给出可机读的判定。
 *
 * 用法
 *   npm run soak:smoke            # 5 分钟 / 30 秒采样（CI 门禁与发版前必跑）
 *   npm run soak                  # 2 小时 / 5 分钟采样（nightly 完整模式）
 *   npm run soak -- --mode nightly  # 4 小时 / 5 分钟采样
 *   npm run soak -- --duration 10 --interval 20 --out .preview/soak
 *
 * 判定口径（computeVerdict，纯函数可单测）
 *   1. 进程 0 崩溃且 0 个未捕获 pageerror；
 *   2. <audio> 元素池峰值 ≤ 8（切歌次数增长不得带来元素无限堆积）；
 *   3. 稳态内存无持续单调增长：去掉首个热身样本后，末段 1/3 均值相对中段 1/3 均值增长 ≤ 30%；
 *      样本不足 4 条时只判 1/2 并显式标注 insufficientSamples（短冒烟诚实报告，不假装已证长稳）。
 *
 * 诚实说明：离线 Mock 音源无法覆盖真实 8 个平台的换源链路，因此本脚本模拟的是
 * 「本地曲库随机切歌 + 歌词页反复进出」的播放器生命周期压力，不替代真实源每日巡检。
 */

const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');
const zh = require(path.join(ROOT, 'src', 'renderer', 'app', 'core', 'lang', 'zh.json'));

const AUDIO_POOL_CAP = 8;
const GROWTH_RATIO_CAP = 0.30;
const MIN_SAMPLES_FOR_GROWTH = 4;

const MODES = {
  smoke: { durationMin: 5, intervalSec: 30 },
  full: { durationMin: 120, intervalSec: 300 },
  nightly: { durationMin: 240, intervalSec: 300 },
};

function parseArgs(argv) {
  const args = {
    mode: 'full',
    durationMin: null,
    intervalSec: null,
    out: path.join(ROOT, '.preview', 'soak'),
    keepSandbox: false,
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--mode' && argv[i + 1]) args.mode = argv[++i];
    else if (a === '--duration' && argv[i + 1]) args.durationMin = Number(argv[++i]);
    else if (a === '--interval' && argv[i + 1]) args.intervalSec = Number(argv[++i]);
    else if (a === '--out' && argv[i + 1]) args.out = path.resolve(argv[++i]);
    else if (a === '--keep-sandbox') args.keepSandbox = true;
    else if (a === '--help' || a === '-h') args.help = true;
  }
  if (!MODES[args.mode]) throw new Error(`未知 --mode: ${args.mode}（可选 ${Object.keys(MODES).join('/')}）`);
  const preset = MODES[args.mode];
  args.durationMin = args.durationMin !== null && Number.isFinite(args.durationMin) && args.durationMin > 0
    ? args.durationMin : preset.durationMin;
  args.intervalSec = args.intervalSec !== null && Number.isFinite(args.intervalSec) && args.intervalSec > 0
    ? args.intervalSec : preset.intervalSec;
  return args;
}

function mean(nums) {
  return nums.length ? nums.reduce((a, b) => a + b, 0) / nums.length : 0;
}

/**
 * 纯函数判定：按稳态内存增长、audio 池上限与崩溃数给出结论。
 * @param {Array<Record<string, any>>} samples
 * @param {{audioCap?:number, growthCap?:number, minSamples?:number, pageErrors?:number}} [opts]
 */
function computeVerdict(samples, opts = {}) {
  const audioCap = opts.audioCap ?? AUDIO_POOL_CAP;
  const growthCap = opts.growthCap ?? GROWTH_RATIO_CAP;
  const minSamples = opts.minSamples ?? MIN_SAMPLES_FOR_GROWTH;
  const pageErrors = opts.pageErrors ?? 0;
  const reasons = [];

  const maxAudio = samples.reduce((m, s) => Math.max(m, Number(s.audioElements) || 0), 0);
  const maxRss = samples.reduce((m, s) => Math.max(m, Number(s.mainRss) || 0), 0);
  const maxHeap = samples.reduce((m, s) => Math.max(m, Number(s.rendererHeap) || 0), 0);

  if (pageErrors > 0) reasons.push(`渲染进程未捕获异常 ${pageErrors} 次`);
  if (maxAudio > audioCap) reasons.push(`<audio> 元素池峰值 ${maxAudio} > 上限 ${audioCap}`);

  // 去掉第 1 条热身样本后，把剩余样本按时间分三段取中段与末段均值
  const steady = samples.slice(1);
  let growthRatio = null;
  let insufficientSamples = false;
  if (steady.length < minSamples) {
    insufficientSamples = true;
  } else {
    const third = Math.max(1, Math.floor(steady.length / 3));
    const mid = steady.slice(third, third * 2);
    const tail = steady.slice(-third);
    const midMean = mean(mid.map((s) => Number(s.mainRss) || 0));
    const tailMean = mean(tail.map((s) => Number(s.mainRss) || 0));
    growthRatio = midMean > 0 ? (tailMean - midMean) / midMean : 0;
    if (growthRatio > growthCap) {
      reasons.push(`主进程 RSS 稳态增长 ${(growthRatio * 100).toFixed(1)}% > ${(growthCap * 100).toFixed(0)}%`);
    }
  }

  return {
    ok: reasons.length === 0,
    reasons,
    insufficientSamples,
    sampleCount: samples.length,
    maxAudio,
    maxRss,
    maxHeap,
    growthRatio,
    pageErrors,
  };
}

const CSV_COLUMNS = [
  'tSec', 'mainRss', 'rendererHeap', 'audioElements', 'audioCreated', 'activeTimers', 'listenerAdds',
  'pageErrors', 'switches', 'fullscreenToggles',
];

function formatCsv(samples) {
  return [CSV_COLUMNS.join(',')].concat(
    samples.map((s) => CSV_COLUMNS.map((c) => s[c] ?? '').join(','))
  ).join('\n') + '\n';
}

function formatReport(args, verdict, samples) {
  return [
    '# 长稳 Soak 报告（FR-F3）',
    '',
    `- 模式：${args.mode}（设定 ${args.durationMin} 分钟 / 每 ${args.intervalSec} 秒采样）`,
    `- 实际耗时：${samples.length ? samples[samples.length - 1].tSec : 0}s，采样 ${samples.length} 次`,
    `- 判定：**${verdict.ok ? 'PASS' : 'FAIL'}**${verdict.insufficientSamples ? '（样本不足，未验证稳态增长）' : ''}`,
    `- 主进程 RSS 峰值：${(verdict.maxRss / 1048576).toFixed(1)} MB`,
    `- 渲染 JS heap 峰值：${(verdict.maxHeap / 1048576).toFixed(1)} MB`,
    `- <audio> 元素池峰值：${verdict.maxAudio}（上限 ${AUDIO_POOL_CAP}）`,
    `- 主进程 RSS 稳态增长：${verdict.growthRatio === null ? '—' : (verdict.growthRatio * 100).toFixed(1) + '%'}`,
    `- 采样末段活动定时器：${samples.length ? samples[samples.length - 1].activeTimers : 0}（listenerAdds 为累计挂载次数，非存活数）`,
    `- 未捕获 pageerror：${verdict.pageErrors}`,
    verdict.reasons.length ? `- 失败原因：${verdict.reasons.join('；')}` : '- 失败原因：无',
    '',
    '> 采样明细见 `soak-samples.csv`，机器可读结论见 `soak-report.json`。',
  ].join('\n') + '\n';
}

/** 在渲染进程装轻量计数器（只统计不改行为） */
async function installMetrics(page) {
  await page.evaluate(() => {
    if (window.__soakInstrumented) return;
    window.__soakInstrumented = true;
    window.__soakMetrics = { timers: 0, listenerAdds: 0, audioCreated: 0 };
    // 播放器用 new Audio() 创建隐藏音频实例（不挂 DOM），因此 DOM querySelectorAll('audio') 恒为 0；
    // 这里计数构造次数，采样时再结合 CDP Runtime.queryObjects 拿到真实存活实例数。
    const NativeAudio = window.Audio;
    window.Audio = function SoakAudio(...a) {
      window.__soakMetrics.audioCreated++;
      return new NativeAudio(...a);
    };
    window.Audio.prototype = NativeAudio.prototype;
    const st = window.setTimeout.bind(window);
    const si = window.setInterval.bind(window);
    const ct = window.clearTimeout.bind(window);
    const ci = window.clearInterval.bind(window);
    // 一次性 setTimeout 触发后不会再走 clearTimeout，必须在回调里减计数；
    // 用 Set 记录 id 避免「触发后又被 clear」重复减。
    const timeouts = new Set();
    window.setTimeout = (fn, ms, ...rest) => {
      const id = st((...a) => {
        if (timeouts.delete(id)) window.__soakMetrics.timers = Math.max(0, window.__soakMetrics.timers - 1);
        if (typeof fn === 'function') fn(...a);
      }, ms, ...rest);
      timeouts.add(id);
      window.__soakMetrics.timers++;
      return id;
    };
    window.clearTimeout = (id) => {
      if (timeouts.delete(id)) window.__soakMetrics.timers = Math.max(0, window.__soakMetrics.timers - 1);
      return ct(id);
    };
    window.setInterval = (...a) => { window.__soakMetrics.timers++; return si(...a); };
    window.clearInterval = (id) => { window.__soakMetrics.timers = Math.max(0, window.__soakMetrics.timers - 1); return ci(id); };
    // 监听器只统计累计挂载次数（元素被 GC 时未必显式 remove，存活数无法靠计数准确表达）
    const add = EventTarget.prototype.addEventListener;
    EventTarget.prototype.addEventListener = function (...a) { window.__soakMetrics.listenerAdds++; return add.apply(this, a); };
  });
}

/**
 * 用 CDP Runtime.queryObjects 统计渲染堆里所有存活的 HTMLAudioElement（含未挂 DOM 的 new Audio()），
 * 这是 audioPool 是否随切歌无限堆积的直接证据；失败时退回 DOM 查询 + 构造计数。
 */
async function queryLiveAudioCount(cdp) {
  try {
    // 先强制 GC：Runtime.queryObjects 会把「已脱离引用但尚未回收」的 Audio 一并算进来，
    // 不 GC 会把 GC 节奏误判成元素泄漏（或反过来漏掉真泄漏）。
    await cdp.send('HeapProfiler.enable');
    await cdp.send('HeapProfiler.collectGarbage');
    const proto = await cdp.send('Runtime.evaluate', { expression: 'HTMLAudioElement.prototype' });
    if (!proto.result || !proto.result.objectId) return null;
    const objs = await cdp.send('Runtime.queryObjects', { prototypeObjectId: proto.result.objectId });
    // queryObjects 返回的是「数组对象」的 RemoteObject，不是 JS 数组本身，须 callFunctionOn 取 length
    if (!objs.objects || !objs.objects.objectId) return null;
    const len = await cdp.send('Runtime.callFunctionOn', {
      objectId: objs.objects.objectId,
      functionDeclaration: 'function() { return this.length; }',
      returnByValue: true,
    });
    return typeof len.result.value === 'number' ? len.result.value : null;
  } catch (_e) {
    return null;
  }
}

async function sampleOnce(ctx, cdp, sample) {
  const mainRss = await ctx.electronApp.evaluate(() => process.memoryUsage().rss);
  const renderer = await ctx.page.evaluate(() => ({
    heap: performance.memory ? performance.memory.usedJSHeapSize : 0,
    domAudio: document.querySelectorAll('audio').length,
    audioCreated: window.__soakMetrics ? window.__soakMetrics.audioCreated : 0,
    timers: window.__soakMetrics ? window.__soakMetrics.timers : 0,
    listenerAdds: window.__soakMetrics ? window.__soakMetrics.listenerAdds : 0,
  }));
  const liveAudio = await queryLiveAudioCount(cdp);
  return {
    ...sample,
    mainRss,
    rendererHeap: renderer.heap,
    audioElements: liveAudio !== null ? liveAudio : renderer.domAudio,
    audioCreated: renderer.audioCreated,
    activeTimers: renderer.timers,
    listenerAdds: renderer.listenerAdds,
    pageErrors: ctx.pageErrors.length,
  };
}

async function runSoak(args) {
  const { launchApp, writeSineWav, mockOpenDirectory } = require(path.join(ROOT, 'e2e', 'helpers.cjs'));
  const ctx = await launchApp();
  const started = Date.now();
  const samples = [];
  let switches = 0;
  let fullscreenToggles = 0;

  try {
    for (let i = 0; i < 4; i++) {
      writeSineWav(path.join(ctx.sandbox.musicDir, `SoakTrack${i}.wav`), 330 + i * 110, 8);
    }
    await mockOpenDirectory(ctx.electronApp, ctx.sandbox.musicDir);
    await ctx.page.locator('nav.rail').getByTitle('曲库', { exact: true }).click();
    await ctx.page.getByRole('button', { name: zh['local.chooseDir'] }).click();
    await ctx.page.getByText('SoakTrack0', { exact: false }).first().waitFor({ timeout: 30_000 });
    await installMetrics(ctx.page);
    const cdp = await ctx.page.context().newCDPSession(ctx.page);
    await cdp.send('Runtime.enable');

    const playButtons = ctx.page.getByRole('button', { name: zh['pl.row.play'], exact: true });
    const totalMs = args.durationMin * 60_000;
    const intervalMs = args.intervalSec * 1000;
    let nextSampleAt = Date.now() + intervalMs;
    let cycle = 0;

    while (Date.now() - started < totalMs) {
      // 随机切歌（本地 WAV 轮播，模拟用户反复点播与自动连播）
      const count = await playButtons.count();
      if (count > 0) {
        const idx = cycle % 2 === 0 ? Math.floor(Math.random() * count) : (cycle + 1) % count;
        await playButtons.nth(idx).click({ timeout: 10_000 });
        switches++;
      }
      await ctx.page.waitForTimeout(900);

      // 每 3 轮进出一次全屏歌词页，覆盖歌词页与队列抽屉的挂载/卸载生命周期
      if (cycle % 3 === 0) {
        const thumb = ctx.page.locator('.thumb').first();
        if (await thumb.count()) {
          await thumb.click({ timeout: 5000 });
          fullscreenToggles++;
          await ctx.page.waitForTimeout(250);
          await ctx.page.keyboard.press('Escape');
          await ctx.page.waitForTimeout(150);
        }
      }
      cycle++;

      if (Date.now() >= nextSampleAt || Date.now() - started >= totalMs) {
        const s = await sampleOnce(ctx, cdp, {
          tSec: Math.round((Date.now() - started) / 1000),
          switches,
          fullscreenToggles,
        });
        samples.push(s);
        console.log(
          `[soak] t=${s.tSec}s rss=${(s.mainRss / 1048576).toFixed(1)}MB ` +
          `heap=${(s.rendererHeap / 1048576).toFixed(1)}MB audio=${s.audioElements}(created ${s.audioCreated}) ` +
          `timers=${s.activeTimers} listenerAdds=${s.listenerAdds} errs=${s.pageErrors}`
        );
        nextSampleAt = Date.now() + intervalMs;
      }
    }
  } finally {
    await ctx.close();
    if (!args.keepSandbox) ctx.cleanupSandbox();
  }

  const verdict = computeVerdict(samples, { pageErrors: samples.length ? samples[samples.length - 1].pageErrors : 0 });
  fs.mkdirSync(args.out, { recursive: true });
  fs.writeFileSync(path.join(args.out, 'soak-samples.csv'), formatCsv(samples), 'utf8');
  fs.writeFileSync(path.join(args.out, 'soak-report.json'), JSON.stringify({ args, verdict, samples }, null, 2) + '\n', 'utf8');
  fs.writeFileSync(path.join(args.out, 'soak-report.md'), formatReport(args, verdict, samples), 'utf8');
  console.log(`\n[soak] ${verdict.ok ? 'PASS' : 'FAIL'} — ${path.join(args.out, 'soak-report.md')}`);
  if (!verdict.ok) console.error('[soak] ' + verdict.reasons.join('；'));
  return verdict;
}

if (require.main === module) {
  try {
    const args = parseArgs(process.argv.slice(2));
    if (args.help) {
      console.log('用法: node scripts/soak-player.cjs [--mode smoke|full|nightly] [--duration 分钟] [--interval 秒] [--out 目录] [--keep-sandbox]');
      process.exit(0);
    }
    runSoak(args).then((v) => { process.exitCode = v.ok ? 0 : 1; }).catch((e) => {
      console.error('[soak] 运行失败:', e && e.stack || e);
      process.exitCode = 1;
    });
  } catch (e) {
    console.error('[soak] 参数错误:', e.message);
    process.exitCode = 1;
  }
}

module.exports = { parseArgs, computeVerdict, formatCsv, formatReport, AUDIO_POOL_CAP, GROWTH_RATIO_CAP, MODES };
