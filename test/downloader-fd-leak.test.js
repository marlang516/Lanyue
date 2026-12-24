/**
 * 回归测试：downloadFile 失败/取消时必须释放写流句柄（H2）
 *
 * 缺陷形态（修复前）：failTransfer / req error / req timeout 只 reject，
 * 从不 destroy writeStream —— 每次失败/取消泄漏一个 fd，Windows 上 .tmp
 * 还处于 pending-delete 占用态。批量下载反复失败时句柄攒到 EMFILE。
 *
 * 判据：包一层 fs.createWriteStream 捕获真实流实例，失败后断言
 *   1) 流已 destroyed（fd 已释放）—— 修复前为 false，本断言红
 *   2) .tmp 前缀仍在（断点续传契约，destroy 不得删文件）
 * 若生产代码去掉失败路径上的 writeStream.destroy()，用例 1/2 都会红；
 * 若改成 destroy 时连带删 .tmp，续传断言会红。
 */

const test = require('node:test');
const assert = require('node:assert');
const http = require('node:http');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { downloadFile, cancelDownload } = require('../src/utils/downloader');

function startServer(handler) {
  return new Promise(resolve => {
    const server = http.createServer(handler);
    server.listen(0, '127.0.0.1', () => {
      resolve({ server, url: `http://127.0.0.1:${server.address().port}` });
    });
  });
}

function tmpFile(name) {
  return path.join(os.tmpdir(), `dl-fd-${process.pid}-${name}`);
}

const OPTS = { skipSsrfCheck: true };

/**
 * 等 .tmp 增长到至少 minBytes。
 *
 * 为什么不是固定 sleep：并发跑测试时 CPU 满载，固定 30ms 可能早于
 * 「首段已读完并落盘」，此时 RST 会让 .tmp 前缀短于 part1 ——
 * 用例偶发红，却与生产代码无关（2026-12-03 实测 4 并发下偶发）。
 * 等落盘量达标再断流，用例只测「断流后的行为」，不测调度速度。
 */
async function waitForTmpSize(file, minBytes) {
  for (let i = 0; i < 500; i++) { // 上限 ~5s
    try {
      if (fs.statSync(file).size >= minBytes) return;
    } catch (_e) { /* 文件尚未创建，继续等 */ }
    await new Promise((r) => setTimeout(r, 10));
  }
  throw new Error(`等待 ${file} 增长到 ${minBytes} 字节超时`);
}

/** 捕获本次测试创建的所有写流（真实流，仅记录引用） */
function captureWriteStreams() {
  const orig = fs.createWriteStream;
  const streams = [];
  fs.createWriteStream = (...args) => {
    const s = orig.apply(fs, args);
    streams.push(s);
    return s;
  };
  return { streams, restore: () => { fs.createWriteStream = orig; } };
}

test('downloadFile: 传输中断后写流句柄必须释放，且 .tmp 前缀保留供续传', async () => {
  const part1 = Buffer.alloc(16 * 1024, 0xAA);
  let dropConnection = null;
  const { server, url } = await startServer((req, res) => {
    res.writeHead(200, { 'Content-Type': 'audio/mpeg', 'Content-Length': 64 * 1024 });
    res.write(part1);
    // 不在固定延时后断流：由测试在「首段确认落盘」后调用，消除并发时序竞态
    dropConnection = () => res.socket.destroy();
  });
  const savePath = tmpFile('reset.bin');
  const cap = captureWriteStreams();
  try {
    const pending = downloadFile(url + '/f.mp3', savePath, () => {}, {}, 0, OPTS);
    await waitForTmpSize(savePath + '.tmp', part1.length);
    assert.ok(dropConnection, '服务端应已接受连接');
    dropConnection();
    await assert.rejects(pending, /ECONNRESET|aborted|socket/i);
    assert.strictEqual(cap.streams.length, 1, '应恰好创建一个写流');
    assert.strictEqual(cap.streams[0].destroyed, true, '失败后写流必须被 destroy（fd 释放）');
    assert.ok(fs.existsSync(savePath + '.tmp'), '.tmp 必须保留（续传依赖残留前缀）');
    assert.ok(fs.readFileSync(savePath + '.tmp').equals(part1), '前缀内容应完整');
  } finally {
    cap.restore();
    server.close();
    fs.rmSync(savePath, { force: true });
    fs.rmSync(savePath + '.tmp', { force: true });
  }
});

test('downloadFile: 用户取消后写流句柄必须释放，错误带 cancelled 标', async () => {
  const part1 = Buffer.alloc(16 * 1024, 0xBB);
  const { server, url } = await startServer((req, res) => {
    res.writeHead(200, { 'Content-Type': 'audio/mpeg', 'Content-Length': 64 * 1024 });
    res.write(part1);
    // 保持连接不结束，等用户取消
  });
  const savePath = tmpFile('cancel.bin');
  const cap = captureWriteStreams();
  let firstProgress = null;
  const gotProgress = new Promise(r => { firstProgress = r; });
  try {
    const pending = downloadFile(url + '/f.mp3', savePath, () => firstProgress(), {}, 0,
      { ...OPTS, token: 'fd-test-token' });
    await gotProgress;
    // 修正竞态：gotProgress 在收到网络数据时触发，不等于已写入磁盘（Windows 高并发下 open 未完成即取消，.tmp 尚未生成）。
    // 本用例测的是「取消后释放句柄且保留已写入的 .tmp 供续传」，因此先等到首段真实落盘再取消。
    const deadline = Date.now() + 3000;
    while (true) {
      let size = 0;
      try { size = fs.statSync(savePath + '.tmp').size; } catch (_e) { size = 0; }
      if (size >= part1.length) break;
      if (Date.now() > deadline) throw new Error('等待首段写入 .tmp 超时（3 秒未完成落盘）');
      await new Promise((r) => setTimeout(r, 10));
    }
    assert.strictEqual(cancelDownload('fd-test-token'), true);
    await assert.rejects(pending, (e) => e.cancelled === true);
    assert.strictEqual(cap.streams.length, 1);
    assert.strictEqual(cap.streams[0].destroyed, true, '取消后写流必须被 destroy（fd 释放）');
    assert.ok(fs.existsSync(savePath + '.tmp'), '取消后 .tmp 保留（可续传）');
  } finally {
    cap.restore();
    server.close();
    fs.rmSync(savePath, { force: true });
    fs.rmSync(savePath + '.tmp', { force: true });
  }
});