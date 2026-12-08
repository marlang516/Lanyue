/**
 * 批量 JSON-RPC：按条数扣令牌；超过上限整批拒绝且不执行。
 */
'use strict';

const test = require('node:test');
const assert = require('node:assert');
const { createMcpServer, MAX_BATCH } = require('../src/main/mcp/mcpServer');

const TOKEN = 'batch-limit-token';
const init = { jsonrpc: '2.0', id: 1, method: 'initialize', params: {} };

async function serve(capacity = 30) {
  const calls = [];
  let clock = 0;
  const server = createMcpServer({
    token: TOKEN,
    handleMessage: async (msg) => {
      calls.push(msg);
      return { jsonrpc: '2.0', id: msg && msg.id, result: { ok: true } };
    },
    rateLimit: { capacity, refillPerSec: 1 },
    now: () => clock,
  });
  const { port } = await server.start(0);
  return {
    calls,
    stop: server.stop,
    advance(ms) { clock += ms; },
    url: `http://127.0.0.1:${port}/mcp`,
  };
}

function post(url, body) {
  return fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${TOKEN}` },
    body: JSON.stringify(body),
  });
}

test('批量按长度扣令牌，不够则整批 429 且不调用 handleMessage', async () => {
  const h = await serve(5);
  try {
    const denied = await post(h.url, [init, init, init, init, init, init]);
    assert.strictEqual(denied.status, 429);
    assert.strictEqual(h.calls.length, 0);
    const ok = await post(h.url, [init, init]);
    assert.strictEqual(ok.status, 200);
    assert.strictEqual(h.calls.length, 2);
  } finally { await h.stop(); }
});

test('超过批量上限返回 JSON-RPC 错误且不执行', async () => {
  assert.ok(MAX_BATCH >= 1 && MAX_BATCH <= 20);
  const h = await serve(30);
  try {
    const batch = Array.from({ length: MAX_BATCH + 1 }, (_, i) => ({ ...init, id: i + 1 }));
    const res = await post(h.url, batch);
    const body = await res.json();
    assert.strictEqual(body.jsonrpc, '2.0');
    assert.equal(typeof body.error.code, 'number');
    assert.strictEqual(h.calls.length, 0);
    const ok = await post(h.url, Array.from({ length: MAX_BATCH }, (_, i) => ({ ...init, id: i + 1 })));
    assert.strictEqual(ok.status, 200);
    assert.strictEqual(h.calls.length, MAX_BATCH);
  } finally { await h.stop(); }
});
