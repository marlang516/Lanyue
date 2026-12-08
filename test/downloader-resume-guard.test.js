/**
 * 续传 Content-Range、错误响应排空、短包续传。
 * 修复前：206 不核对起点就追加；4xx/HTML 拒绝时不 resume；短包走 dropTmp 不续传。
 */
'use strict';

const test = require('node:test');
const assert = require('node:assert');
const http = require('node:http');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { downloadFile, downloadFileWithRetry } = require('../src/utils/downloader');

function startServer(handler) {
  return new Promise((resolve) => {
    const server = http.createServer(handler);
    server.listen(0, '127.0.0.1', () => {
      resolve({ server, url: `http://127.0.0.1:${server.address().port}` });
    });
  });
}

function tmpFile(name) {
  return path.join(os.tmpdir(), `dl-guard-${process.pid}-${name}`);
}

const OPTS = { skipSsrfCheck: true };

test('Content-Range 起点不是 resumeOffset 时整文件重下', async () => {
  const full = Buffer.alloc(32, 0xCC);
  const bogus = Buffer.alloc(8, 0xBB);
  let hits = 0;
  const { server, url } = await startServer((req, res) => {
    hits += 1;
    if (req.headers.range) {
      res.writeHead(206, {
        'Content-Type': 'audio/mpeg',
        'Content-Length': bogus.length,
        'Content-Range': `bytes 0-${bogus.length - 1}/${bogus.length}`,
      });
      res.end(bogus);
      return;
    }
    res.writeHead(200, { 'Content-Type': 'audio/mpeg', 'Content-Length': full.length });
    res.end(full);
  });
  const savePath = tmpFile('bad-range.bin');
  fs.writeFileSync(savePath + '.tmp', Buffer.alloc(16, 0xAA));
  try {
    await downloadFile(url + '/file.mp3', savePath, () => {}, {}, 0, { ...OPTS, resumeOffset: 16 });
    assert.ok(fs.readFileSync(savePath).equals(full), '错位 206 不得追加到旧前缀');
    assert.ok(hits >= 2);
  } finally {
    server.close();
    fs.rmSync(savePath, { force: true });
    fs.rmSync(savePath + '.tmp', { force: true });
  }
});

test('206 缺少 Content-Range 时整文件重下', async () => {
  const full = Buffer.alloc(24, 0xDD);
  const { server, url } = await startServer((req, res) => {
    if (req.headers.range) {
      res.writeHead(206, { 'Content-Type': 'audio/mpeg', 'Content-Length': 4 });
      res.end(Buffer.alloc(4, 0xEE));
      return;
    }
    res.writeHead(200, { 'Content-Type': 'audio/mpeg', 'Content-Length': full.length });
    res.end(full);
  });
  const savePath = tmpFile('no-cr.bin');
  fs.writeFileSync(savePath + '.tmp', Buffer.alloc(8, 0xAA));
  try {
    await downloadFile(url + '/file.mp3', savePath, () => {}, {}, 0, { ...OPTS, resumeOffset: 8 });
    assert.ok(fs.readFileSync(savePath).equals(full));
  } finally {
    server.close();
    fs.rmSync(savePath, { force: true });
    fs.rmSync(savePath + '.tmp', { force: true });
  }
});

function countResponseDiscard() {
  const proto = http.IncomingMessage.prototype;
  const origResume = proto.resume;
  const origDestroy = proto.destroy;
  let n = 0;
  proto.resume = function patchedResume(...args) {
    n += 1;
    return origResume.apply(this, args);
  };
  proto.destroy = function patchedDestroy(...args) {
    n += 1;
    return origDestroy.apply(this, args);
  };
  return {
    count: () => n,
    restore() {
      proto.resume = origResume;
      proto.destroy = origDestroy;
    },
  };
}

test('非 200/206 拒绝前排空或销毁响应', async () => {
  const body = Buffer.alloc(8 * 1024, 0x41);
  const { server, url } = await startServer((req, res) => {
    res.writeHead(403, { 'Content-Type': 'text/plain', 'Content-Length': body.length });
    res.end(body);
  });
  const savePath = tmpFile('drain-403.bin');
  const spy = countResponseDiscard();
  try {
    await assert.rejects(
      downloadFile(url + '/file.mp3', savePath, () => {}, {}, 0, OPTS),
      /HTTP 403/,
    );
    assert.ok(spy.count() >= 1, '拒绝前必须 resume 或 destroy');
  } finally {
    spy.restore();
    server.close();
    fs.rmSync(savePath, { force: true });
    fs.rmSync(savePath + '.tmp', { force: true });
  }
});

test('HTML 错误页拒绝前排空或销毁响应', async () => {
  const body = Buffer.alloc(8 * 1024, 0x42);
  const { server, url } = await startServer((req, res) => {
    res.writeHead(200, { 'Content-Type': 'text/html', 'Content-Length': body.length });
    res.end(body);
  });
  const savePath = tmpFile('drain-html.bin');
  const spy = countResponseDiscard();
  try {
    await assert.rejects(
      downloadFile(url + '/file.mp3', savePath, () => {}, {}, 0, OPTS),
      /HTML/,
    );
    assert.ok(spy.count() >= 1);
  } finally {
    spy.restore();
    server.close();
    fs.rmSync(savePath, { force: true });
    fs.rmSync(savePath + '.tmp', { force: true });
  }
});

test('短包按 .tmp 大小续传，成功后不留 .tmp', async () => {
  const TOTAL = 100;
  const ranges = [];
  const { server, url } = await startServer((req, res) => {
    const range = req.headers.range || null;
    ranges.push(range);
    const start = range ? parseInt(String(range).replace(/^bytes=/i, ''), 10) : 0;
    // 第一次续传故意只给一段，Content-Length 与这段一致（连接正常结束），
    // 但 Content-Range 的 total 更大 → 主进程走 shortRead，而不是 socket abort。
    if (ranges.length === 1) {
      const chunk = Buffer.alloc(10, 0x22);
      res.writeHead(206, {
        'Content-Type': 'audio/mpeg',
        'Content-Length': String(chunk.length),
        'Content-Range': `bytes ${start}-${start + chunk.length - 1}/${TOTAL}`,
      });
      res.end(chunk);
      return;
    }
    const rest = Buffer.alloc(TOTAL - start, 0x33);
    res.writeHead(206, {
      'Content-Type': 'audio/mpeg',
      'Content-Length': String(rest.length),
      'Content-Range': `bytes ${start}-${TOTAL - 1}/${TOTAL}`,
    });
    res.end(rest);
  });
  const savePath = tmpFile('short-read.bin');
  fs.writeFileSync(savePath + '.tmp', Buffer.alloc(40, 0x11));
  try {
    const result = await downloadFileWithRetry(
      url + '/f.mp3', savePath, () => {}, {}, { ...OPTS, maxRetry: 1, resumeOffset: 40 },
    );
    assert.strictEqual(result, savePath);
    assert.equal(parseInt(String(ranges[0]).replace(/^bytes=/i, ''), 10), 40);
    assert.equal(parseInt(String(ranges[1]).replace(/^bytes=/i, ''), 10), 50);
    const finalBuf = fs.readFileSync(savePath);
    assert.equal(finalBuf.length, TOTAL);
    assert.ok(finalBuf.subarray(0, 40).every((b) => b === 0x11));
    assert.ok(finalBuf.subarray(40, 50).every((b) => b === 0x22));
    assert.ok(finalBuf.subarray(50).every((b) => b === 0x33));
    assert.ok(!fs.existsSync(savePath + '.tmp'));
  } finally {
    server.close();
    fs.rmSync(savePath, { force: true });
    fs.rmSync(savePath + '.tmp', { force: true });
  }
});

test('短包重试耗尽才删除 .tmp', async () => {
  const { server, url } = await startServer((req, res) => {
    const start = parseInt(String(req.headers.range || 'bytes=0').replace(/^bytes=/i, ''), 10);
    const chunk = Buffer.alloc(10, 0x33);
    res.writeHead(206, {
      'Content-Type': 'audio/mpeg',
      'Content-Length': String(chunk.length),
      'Content-Range': `bytes ${start}-${start + chunk.length - 1}/80`,
    });
    res.end(chunk);
  });
  const savePath = tmpFile('short-giveup.bin');
  fs.writeFileSync(savePath + '.tmp', Buffer.alloc(20, 0x11));
  try {
    await assert.rejects(
      downloadFileWithRetry(
        url + '/f.mp3', savePath, () => {}, {}, { ...OPTS, maxRetry: 0, resumeOffset: 20 },
      ),
      /下载不完整/,
    );
    assert.ok(!fs.existsSync(savePath + '.tmp'));
  } finally {
    server.close();
    fs.rmSync(savePath, { force: true });
    fs.rmSync(savePath + '.tmp', { force: true });
  }
});
