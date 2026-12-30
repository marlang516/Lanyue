'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const path = require('node:path');
const Module = require('node:module');

const BASE = path.resolve(__dirname, '..');
const COVER_PATH = path.join(BASE, 'src', 'utils', 'onlineCover.js');
const GUARD_PATH = path.join(BASE, 'src', 'utils', 'urlGuard.js');

const urlGuard = require(GUARD_PATH);
const originalAssertPublicHttpUrl = urlGuard.assertPublicHttpUrl;
const allowLoopback = async (raw) => ({ ok: true, url: new URL(String(raw)), ips: ['127.0.0.1'] });
urlGuard.assertPublicHttpUrl = allowLoopback;

const originalLoad = Module._load;
let gatewayHandler = async () => [];
let gatewayCalls = [];
Module._load = function (request, parent, isMain) {
  if (request === '../api/gatewayAccess' && parent && /onlineCover\.js$/.test(parent.filename || '')) {
    return {
      searchViaGateway: async (platform, keyword, page) => {
        gatewayCalls.push({ platform, keyword, page });
        return gatewayHandler(platform, keyword, page);
      },
    };
  }
  return originalLoad(request, parent, isMain);
};

const originalSetTimeout = global.setTimeout;
const delay = (ms) => new Promise((resolve) => originalSetTimeout(resolve, ms));

test.after(() => {
  Module._load = originalLoad;
  urlGuard.assertPublicHttpUrl = originalAssertPublicHttpUrl;
});

function resetGateway(handler) {
  gatewayCalls = [];
  gatewayHandler = handler;
}

function loadCover() {
  const resolved = require.resolve(COVER_PATH);
  delete require.cache[resolved];
  return require(COVER_PATH);
}

function startServer(handler) {
  return new Promise((resolve) => {
    const sockets = new Set();
    const server = http.createServer((req, res) => {
      req.on('error', () => {});
      res.on('error', () => {});
      try {
        handler(req, res);
      } catch (_e) {
        try { res.destroy(); } catch (_e2) { /* ignore */ }
      }
    });
    server.on('connection', (s) => {
      sockets.add(s);
      s.on('close', () => sockets.delete(s));
    });
    server.listen(0, '127.0.0.1', () => {
      resolve({
        port: server.address().port,
        close: () => new Promise((done) => {
          for (const s of sockets) {
            try { s.destroy(); } catch (_e) { /* ignore */ }
          }
          if (typeof server.closeAllConnections === 'function') {
            try { server.closeAllConnections(); } catch (_e) { /* ignore */ }
          }
          server.close(() => done());
        }),
      });
    });
  });
}

async function trackTimers(fn) {
  const created = new Map();
  const savedSet = global.setTimeout;
  const savedClear = global.clearTimeout;
  global.setTimeout = function (cb, ms, ...args) {
    let handle = null;
    handle = savedSet.call(global, (...cbArgs) => {
      created.delete(handle);
      if (typeof cb === 'function') cb(...cbArgs);
    }, ms, ...args);
    created.set(handle, ms);
    return handle;
  };
  global.clearTimeout = function (handle) {
    created.delete(handle);
    return savedClear.call(global, handle);
  };
  try {
    const result = await fn();
    return { result, active: [...created.values()] };
  } finally {
    global.setTimeout = savedSet;
    global.clearTimeout = savedClear;
  }
}

const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

test('downloadImageBuffer 跟随 302 重定向、返回原字节并识别 PNG，终态不残留定时器', async () => {
  const cover = loadCover();
  const srv = await startServer((req, res) => {
    if (req.url === '/redir') {
      res.writeHead(302, { Location: '/img' });
      res.end();
      return;
    }
    if (req.url === '/img') {
      res.writeHead(200, { 'Content-Type': 'image/png' });
      res.end(PNG);
      return;
    }
    res.writeHead(404);
    res.end();
  });
  try {
    const { result: buf, active } = await trackTimers(
      () => cover.downloadImageBuffer('http://127.0.0.1:' + srv.port + '/redir', 5000)
    );
    assert.ok(Buffer.isBuffer(buf));
    assert.deepEqual(buf, PNG);
    assert.equal(cover.detectImageMime(buf), 'image/png');
    assert.equal(active.filter((ms) => ms === 5000).length, 0, '终态应清掉本跳定时器');
  } finally {
    await srv.close();
  }
});

test('detectImageMime 保持 JPEG/PNG/WebP/GIF 识别规则', () => {
  const cover = loadCover();
  assert.equal(cover.detectImageMime(Buffer.from([0xff, 0xd8, 0xff, 0xe0])), 'image/jpeg');
  assert.equal(cover.detectImageMime(PNG), 'image/png');
  assert.equal(cover.detectImageMime(Buffer.from('RIFF0000WEBPxxxx')), 'image/webp');
  assert.equal(cover.detectImageMime(Buffer.from('GIF89a')), 'image/gif');
  assert.equal(cover.detectImageMime(Buffer.from([0x01])), 'image/jpeg');
});

test('响应中途断连必须在 2.5 秒内 reject 且不残留定时器（旧实现会挂起）', async () => {
  const cover = loadCover();
  const srv = await startServer((req, res) => {
    res.writeHead(200, { 'Content-Length': '100' });
    res.write(Buffer.alloc(5, 0x41));
    originalSetTimeout(() => {
      try { res.destroy(); } catch (_e) { /* ignore */ }
    }, 50);
  });
  try {
    const started = Date.now();
    const { result: outcome, active } = await trackTimers(() => Promise.race([
      cover.downloadImageBuffer('http://127.0.0.1:' + srv.port + '/drop', 5000).then(
        (buf) => ({ kind: 'resolved', size: buf ? buf.length : 0 }),
        (err) => ({ kind: 'rejected', message: String((err && err.message) || err) }),
      ),
      delay(3000).then(() => ({ kind: 'pending' })),
    ]));
    const elapsed = Date.now() - started;
    assert.equal(outcome.kind, 'rejected', '断连必须 settle，实际: ' + JSON.stringify(outcome));
    assert.match(outcome.message, /连接中断|ECONNRESET|aborted|socket hang up/i);
    assert.ok(elapsed < 2500, '应在 2.5 秒内 reject，实际 ' + elapsed + 'ms');
    assert.equal(active.filter((ms) => ms === 5000).length, 0, '断连收口后不残留定时器');
  } finally {
    await srv.close();
  }
});

test('非 200 响应 reject（HTTP 404）并释放连接', async () => {
  const cover = loadCover();
  let markReleased;
  const released = new Promise((resolve) => { markReleased = resolve; });
  const srv = await startServer((req, res) => {
    res.on('close', () => markReleased(true));
    res.writeHead(404, { 'Content-Type': 'text/plain' });
    res.end('not found');
  });
  try {
    const { result: outcome, active } = await trackTimers(
      () => cover.downloadImageBuffer('http://127.0.0.1:' + srv.port + '/404', 5000).then(
        () => ({ kind: 'resolved' }),
        (err) => ({ kind: 'rejected', message: String((err && err.message) || err) }),
      )
    );
    assert.equal(outcome.kind, 'rejected');
    assert.match(outcome.message, /HTTP 404/);
    assert.equal(active.filter((ms) => ms === 5000).length, 0);
    const closedInTime = await Promise.race([released.then(() => true), delay(1500).then(() => false)]);
    assert.equal(closedInTime, true, '服务端应看到响应 close');
  } finally {
    await srv.close();
  }
});

test('响应头声明 Content-Length 超上限时 reject 并释放连接', async () => {
  const cover = loadCover();
  const maxBytes = 10 * 1024 * 1024;
  let markReleased;
  const released = new Promise((resolve) => { markReleased = resolve; });
  const srv = await startServer((req, res) => {
    res.on('close', () => markReleased(true));
    res.writeHead(200, { 'Content-Length': String(maxBytes + 1) });
    res.end(Buffer.alloc(maxBytes + 1, 0x41));
  });
  try {
    const { result: outcome, active } = await trackTimers(
      () => cover.downloadImageBuffer('http://127.0.0.1:' + srv.port + '/big', 5000).then(
        () => ({ kind: 'resolved' }),
        (err) => ({ kind: 'rejected', message: String((err && err.message) || err) }),
      )
    );
    assert.equal(outcome.kind, 'rejected');
    assert.match(outcome.message, /图片超过体积上限/);
    assert.equal(active.filter((ms) => ms === 5000).length, 0);
    const closedInTime = await Promise.race([released.then(() => true), delay(1500).then(() => false)]);
    assert.equal(closedInTime, true, '声明超限拒绝后应释放连接');
  } finally {
    await srv.close();
  }
});

test('流式响应累计超上限时 reject、销毁响应且不残留定时器', async () => {
  const cover = loadCover();
  let markReleased;
  const released = new Promise((resolve) => { markReleased = resolve; });
  const srv = await startServer((req, res) => {
    res.on('close', () => markReleased(true));
    res.writeHead(200, { 'Content-Type': 'image/jpeg' });
    const chunk = Buffer.alloc(1024 * 1024, 0x41);
    let sent = 0;
    const pump = () => {
      if (res.destroyed || res.writableEnded) return;
      if (sent > 11 * 1024 * 1024) {
        res.end();
        return;
      }
      sent += chunk.length;
      if (res.write(chunk)) setImmediate(pump);
      else res.once('drain', pump);
    };
    pump();
  });
  try {
    const { result: outcome, active } = await trackTimers(
      () => cover.downloadImageBuffer('http://127.0.0.1:' + srv.port + '/stream', 5000).then(
        () => ({ kind: 'resolved' }),
        (err) => ({ kind: 'rejected', message: String((err && err.message) || err) }),
      )
    );
    assert.equal(outcome.kind, 'rejected');
    assert.match(outcome.message, /图片超过体积上限/);
    assert.equal(active.filter((ms) => ms === 5000).length, 0);
    const closedInTime = await Promise.race([released.then(() => true), delay(2000).then(() => false)]);
    assert.equal(closedInTime, true, '流式超限后应销毁响应并释放连接');
  } finally {
    await srv.close();
  }
});

test('SSRF 拒绝与 MAX_REDIRECTS 语义保持不变', async () => {
  const cover = loadCover();
  const saved = urlGuard.assertPublicHttpUrl;
  urlGuard.assertPublicHttpUrl = async () => ({ ok: false, reason: '内网 IPv4 被拒绝: 127.0.0.1' });
  try {
    await assert.rejects(
      () => cover.downloadImageBuffer('http://127.0.0.1:9/x', 1000),
      /封面地址被 SSRF 防护拒绝/,
    );
  } finally {
    urlGuard.assertPublicHttpUrl = saved;
  }

  let hops = 0;
  const srv = await startServer((req, res) => {
    hops++;
    res.writeHead(302, { Location: '/loop' });
    res.end();
  });
  try {
    await assert.rejects(
      () => cover.downloadImageBuffer('http://127.0.0.1:' + srv.port + '/loop', 2000),
      /重定向次数超上限/,
    );
    assert.equal(hops, 6, '应恰好尝试 6 跳（redirectCount 0..5）后拒绝');
  } finally {
    await srv.close();
  }
});

test('null 结果走短负缓存：TTL 内不重复请求，过期后重新拉取', async () => {
  const cover = loadCover();
  let now = 5_000_000;
  if (typeof cover._setNow === 'function') cover._setNow(() => now);
  if (typeof cover._reset === 'function') cover._reset();
  resetGateway(async () => []);
  const negTtl = typeof cover.COVER_CACHE_NEG_TTL_MS === 'number' ? cover.COVER_CACHE_NEG_TTL_MS : 60_000;

  const r1 = await cover.fetchOnlineCover('负缓存测试', '歌手');
  assert.equal(r1, null);
  assert.deepEqual(gatewayCalls.map((c) => c.platform), ['qq', 'kugou']);

  const r2 = await cover.fetchOnlineCover('负缓存测试', '歌手');
  assert.equal(r2, null);
  assert.equal(gatewayCalls.length, 2, '负缓存 TTL 内第二次不应重复请求');

  now += negTtl + 1000;
  const r3 = await cover.fetchOnlineCover('负缓存测试', '歌手');
  assert.equal(r3, null);
  assert.equal(gatewayCalls.length, 4, '负缓存过期后应重新请求 QQ+Kugou');
});

test('成功结果按 TTL 缓存，TTL 内命中、过期后刷新', async () => {
  const cover = loadCover();
  const srv = await startServer((req, res) => {
    res.writeHead(200, { 'Content-Type': 'image/png' });
    res.end(PNG);
  });
  let now = 8_000_000;
  if (typeof cover._setNow === 'function') cover._setNow(() => now);
  if (typeof cover._reset === 'function') cover._reset();
  const coverUrl = 'http://127.0.0.1:' + srv.port + '/img';
  resetGateway(async (platform) => (platform === 'qq' ? [{ artist: '歌手A', cover: coverUrl }] : []));
  try {
    const ttl = typeof cover.COVER_CACHE_TTL_MS === 'number' ? cover.COVER_CACHE_TTL_MS : 30 * 60 * 1000;
    const first = await cover.fetchOnlineCover('成功缓存', '歌手A');
    assert.ok(first);
    assert.equal(first.source, 'qq-online');
    assert.equal(first.mime, 'image/png');
    assert.equal(first.size, PNG.length);
    assert.equal(first.sourceUrl, coverUrl);
    assert.match(first.coverBase64, /^data:image\/png;base64,/);
    assert.equal(gatewayCalls.length, 1);

    const second = await cover.fetchOnlineCover('成功缓存', '歌手A');
    assert.equal(second.sourceUrl, coverUrl);
    assert.equal(gatewayCalls.length, 1, 'TTL 内应命中缓存');

    now += ttl + 1000;
    const third = await cover.fetchOnlineCover('成功缓存', '歌手A');
    assert.equal(third.mime, 'image/png');
    assert.equal(gatewayCalls.length, 2, 'TTL 过期后应重新请求 QQ');
  } finally {
    await srv.close();
  }
});

test('同一 key 的并发请求合并为单条拉取链', async () => {
  const cover = loadCover();
  if (typeof cover._reset === 'function') cover._reset();
  const srv = await startServer((req, res) => {
    res.writeHead(200, { 'Content-Type': 'image/png' });
    res.end(PNG);
  });
  const coverUrl = 'http://127.0.0.1:' + srv.port + '/img';
  resetGateway(async (platform) => {
    if (platform !== 'qq') return [];
    await delay(80);
    return [{ artist: '歌手A', cover: coverUrl }];
  });
  try {
    const [a, b] = await Promise.all([
      cover.fetchOnlineCover('并发测试', '歌手A'),
      cover.fetchOnlineCover('并发测试', '歌手A'),
    ]);
    assert.ok(a);
    assert.ok(b);
    assert.equal(a.sourceUrl, coverUrl);
    assert.equal(b.sourceUrl, coverUrl);
    const qqCalls = gatewayCalls.filter((c) => c.platform === 'qq').length;
    assert.equal(qqCalls, 1, '并发同 key 只应触发一次 QQ 检索，实际 ' + qqCalls);
  } finally {
    await srv.close();
  }
});

test('缓存满 1000 条时淘汰最旧项，而不是整表清空', async () => {
  const cover = loadCover();
  if (typeof cover._reset === 'function') cover._reset();
  const now = 9_000_000;
  if (typeof cover._setNow === 'function') cover._setNow(() => now);
  const srv = await startServer((req, res) => {
    res.writeHead(200, { 'Content-Type': 'image/png' });
    res.end(PNG);
  });
  const coverUrl = 'http://127.0.0.1:' + srv.port + '/img';
  resetGateway(async (platform) => (platform === 'qq' ? [{ artist: 'A', cover: coverUrl }] : []));
  try {
    const MAX = 1000;
    for (let i = 0; i < MAX; i++) {
      const r = await cover.fetchOnlineCover('满表' + i, 'A');
      assert.ok(r, '第 ' + i + ' 条应成功缓存');
    }
    assert.equal(gatewayCalls.length, MAX);

    await cover.fetchOnlineCover('满表0', 'A');
    assert.equal(gatewayCalls.length, MAX, '表满时第 0 条仍应命中缓存');

    await cover.fetchOnlineCover('满表' + MAX, 'A');
    assert.equal(gatewayCalls.length, MAX + 1, '第 1001 条应触发一次新请求');

    await cover.fetchOnlineCover('满表1', 'A');
    assert.equal(gatewayCalls.length, MAX + 1, '满表淘汰后其余旧条目仍应保留（不能整表清空）');

    await cover.fetchOnlineCover('满表0', 'A');
    assert.equal(gatewayCalls.length, MAX + 2, '最旧的第 0 条应已被淘汰并重新拉取');
  } finally {
    await srv.close();
  }
});
