/**
 * request() 的总截止、响应体上限、响应错误，以及搜索专用的严格解析。
 * 全部打到本机 server，不访问音乐平台。
 */
const test = require('node:test');
const assert = require('node:assert');
const http = require('http');
const request = require('../src/api/request');

function startServer(handler) {
  return new Promise((resolve) => {
    const server = http.createServer(handler);
    server.listen(0, '127.0.0.1', () => {
      resolve({ server, port: server.address().port });
    });
  });
}

test('request: 4xx 默认仍 resolve（不改全局语义）', async () => {
  const { server, port } = await startServer((_req, res) => {
    res.writeHead(404, { 'Content-Type': 'text/plain' });
    res.end('missing');
  });
  try {
    const body = await request(`http://127.0.0.1:${port}/`, { retries: 0, timeout: 2000, skipSsrf: true });
    assert.strictEqual(body, 'missing');
  } finally {
    server.close();
  }
});

test('request: 绝对截止会打断慢速灌水，不等 socket 空闲超时', async () => {
  const { server, port } = await startServer((_req, res) => {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    const iv = setInterval(() => {
      try { res.write(' '); } catch (_e) { clearInterval(iv); }
    }, 20);
    res.on('close', () => clearInterval(iv));
  });
  const started = Date.now();
  try {
    await assert.rejects(
      () => request(`http://127.0.0.1:${port}/`, {
        retries: 0, skipSsrf: true, timeout: 5000, deadline: 180,
      }),
      (err) => err && err.code === 'ETIMEDOUT',
    );
    assert.ok(Date.now() - started < 1500, `实际耗时 ${Date.now() - started}ms`);
  } finally {
    server.close();
  }
});

test('request: 总截止覆盖重定向跳，不会每跳重新计时', async () => {
  let hits = 0;
  const { server, port } = await startServer((_req, res) => {
    const n = hits++;
    setTimeout(() => {
      if (n === 0) {
        res.writeHead(302, { Location: `http://127.0.0.1:${port}/next` });
        res.end();
        return;
      }
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end('{"ok":true}');
    }, 220);
  });
  try {
    await assert.rejects(
      () => request(`http://127.0.0.1:${port}/start`, {
        retries: 0, skipSsrf: true, timeout: 5000, deadline: 300,
      }),
      (err) => err && (err.code === 'ETIMEDOUT' || /超时/.test(err.message)),
    );
  } finally {
    server.close();
  }
});

test('request: 响应体超过上限则 destroy 并拒绝，可用 maxBytes 覆盖', async () => {
  const { server, port } = await startServer((_req, res) => {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end('{"pad":"' + 'x'.repeat(200) + '"}');
  });
  try {
    await assert.rejects(
      () => request(`http://127.0.0.1:${port}/`, {
        retries: 0, skipSsrf: true, timeout: 2000, maxBytes: 32,
      }),
      (err) => err && err.code === 'EBODYLIMIT',
    );
    assert.ok(request.DEFAULT_MAX_BODY_BYTES >= 2 * 1024 * 1024);
  } finally {
    server.close();
  }
});

test('request: 响应流 error 会拒绝，而不是一直挂到 end', async () => {
  const { server, port } = await startServer((_req, res) => {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.write('{"a":');
    res.destroy(new Error('mid-stream'));
  });
  try {
    await assert.rejects(
      () => request(`http://127.0.0.1:${port}/`, { retries: 0, skipSsrf: true, timeout: 2000 }),
      /mid-stream|aborted|ECONNRESET|socket/i,
    );
  } finally {
    server.close();
  }
});

test('consumeSearchBody: 4xx 对象、非对象都抛；200 对象原样返回', async () => {
  const { server, port } = await startServer((req, res) => {
    if (req.url === '/bad-status') {
      res.writeHead(403, { 'Content-Type': 'application/json' });
      res.end('{"error":"no"}');
      return;
    }
    if (req.url === '/bad-body') {
      res.writeHead(200, { 'Content-Type': 'text/plain' });
      res.end('not-json');
      return;
    }
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end('{"data":{"lists":[]}}');
  });
  const base = { retries: 0, skipSsrf: true, timeout: 2000 };
  try {
    const ok = await request.consumeSearchBody(`http://127.0.0.1:${port}/ok`, base);
    assert.deepStrictEqual(ok, { data: { lists: [] } });
    await assert.rejects(
      () => request.consumeSearchBody(`http://127.0.0.1:${port}/bad-status`, base),
      (err) => err && err.statusCode === 403 && err.code === 'BAD_SEARCH_PAYLOAD',
    );
    await assert.rejects(
      () => request.consumeSearchBody(`http://127.0.0.1:${port}/bad-body`, base),
      (err) => err && err.code === 'BAD_SEARCH_PAYLOAD',
    );
  } finally {
    server.close();
  }
});
