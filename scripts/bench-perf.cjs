#!/usr/bin/env node
/**
 * 纯 Node 性能基准（scripts/bench-perf.cjs）
 *
 * 与 scripts/bench.js（函数级微基准）互补，覆盖真实业务链路中不依赖 Electron 的部分：
 *   - 搜索聚合：8 平台 × 30 条结果合并去重（不含网络）
 *   - 下载入队：store 入队 + 文件名/目录模板渲染
 *   - 落盘吞吐：顺序写 16MB 文件（MB/s）
 *   - 内存：5000 首歌单常驻 + 聚合后的堆增量
 *
 * 零新增依赖；仅供同机前后对比。用法：node scripts/bench-perf.cjs [--json]
 */
'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const { renderFileName, renderPathSegments, DEFAULT_TEMPLATE } = require(path.join(ROOT, 'src/utils/naming'));
const { aggregateAcrossSources } = require(path.join(ROOT, 'src/utils/crossSourceAggregate'));
const { createStore } = require(path.join(ROOT, 'src/main/downloadQueue/store'));

function bench(name, fn, { iterations = 5 } = {}) {
  for (let i = 0; i < 2; i++) fn();
  const t0 = process.hrtime.bigint();
  for (let i = 0; i < iterations; i++) fn();
  const ms = Number(process.hrtime.bigint() - t0) / 1e6 / iterations;
  return { name, ms };
}

function makeSearchGroups() {
  const sources = ['netease', 'qq', 'kugou', 'kuwo', 'migu', 'bilibili', 'soda', 'fivesing'];
  return sources.map((source, si) => ({
    source,
    songs: Array.from({ length: 30 }, (_, i) => ({
      id: source + i,
      source,
      title: i % 4 === 0 ? '晴天' : '歌曲 ' + i,
      artist: i % 4 === 0 ? '周杰伦' : '歌手 ' + (i % 12),
      album: '专辑 ' + (i % 8),
      duration: i % 4 === 0 ? 269000 : 180000 + i * 1000,
      quality: i % 3 === 0 ? 'hq' : 'standard',
    })),
    truncated: false,
    _sourceIndex: si,
  }));
}

function makeSongs(n) {
  return Array.from({ length: n }, (_, i) => ({
    id: 'perf-' + i,
    source: 'netease',
    title: '性能基准歌曲 ' + i,
    artist: '歌手 ' + (i % 40),
    album: '专辑 ' + (i % 20),
    duration: 180000 + i,
    quality: 'hq',
  }));
}

function main() {
  const args = process.argv.slice(2);
  const out = [];

  const songs1k = makeSongs(1000);
  out.push(bench('naming: 1k 下载文件名渲染', () => {
    for (let i = 0; i < songs1k.length; i++) renderFileName(DEFAULT_TEMPLATE, songs1k[i], 'mp3');
  }, { iterations: 20 }));
  out.push(bench('download: 目录模板渲染 1k 次', () => {
    for (let i = 0; i < songs1k.length; i++) renderPathSegments('{artist}/{album}', songs1k[i]);
  }, { iterations: 20 }));

  const groups = makeSearchGroups();
  out.push(bench('search: 8 源 × 30 条聚合去重', () => aggregateAcrossSources(groups), { iterations: 30 }));

  const store = createStore();
  out.push(bench('download: 1k 任务入队（store + 命名）', () => {
    const q = store.getQueue();
    q.length = 0;
    for (let i = 0; i < 1000; i++) {
      q.push({
        taskId: 't' + i,
        status: 'pending',
        song: songs1k[i % songs1k.length],
        fileName: renderFileName(DEFAULT_TEMPLATE, songs1k[i % songs1k.length], 'mp3'),
      });
    }
    store.trimDoneTasks();
  }, { iterations: 10 }));

  // 落盘吞吐：顺序写 16MB（1MB 块），取 3 次中位数
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'lanyue-bench-'));
  const tmpFile = path.join(tmpDir, 'throughput.bin');
  const chunk = Buffer.alloc(1024 * 1024, 0x61);
  const MB = 16;
  const writeRuns = [];
  let totalBytes = 0;
  for (let r = 0; r < 3; r++) {
    const t0 = process.hrtime.bigint();
    const fd = fs.openSync(tmpFile, 'w');
    for (let i = 0; i < MB; i++) fs.writeSync(fd, chunk);
    fs.fsyncSync(fd);
    fs.closeSync(fd);
    const ms = Number(process.hrtime.bigint() - t0) / 1e6;
    writeRuns.push(ms);
  }
  try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch (_e) { /* ignore */ }
  writeRuns.sort((a, b) => a - b);
  totalBytes = MB;
  out.push({ name: 'disk: 顺序写 16MB（含 fsync）', ms: writeRuns[1], mbPerSec: totalBytes / (writeRuns[1] / 1000) });

  if (global.gc) global.gc();
  const before = process.memoryUsage().heapUsed;
  const hold = { songs: makeSongs(5000) };
  const after = process.memoryUsage().heapUsed;
  out.push({
    name: 'memory: 5000 首歌曲常驻堆增量',
    ms: null,
    mbPer1k: ((after - before) / 1048576) / 5,
    retainedMb: (after - before) / 1048576,
    keepAlive: hold.songs.length > 0,
  });

  if (args.includes('--json')) {
    process.stdout.write(JSON.stringify({ at: new Date().toISOString(), results: out }, null, 2) + '\n');
    return;
  }
  const w = Math.max(...out.map((r) => r.name.length));
  for (const r of out) {
    let val = r.ms == null ? '' : r.ms.toFixed(3) + ' ms';
    if (r.mbPerSec) val += '  (' + r.mbPerSec.toFixed(1) + ' MB/s)';
    if (r.mbPer1k != null) val = r.mbPer1k.toFixed(3) + ' MB / 1k 首（常驻 ' + r.retainedMb.toFixed(2) + ' MB）';
    console.log(r.name.padEnd(w) + '  ' + val);
  }
}

main();
