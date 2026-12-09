/**
 * bridge.invoke 与 call 必须走同一条 reactive -> 纯对象深拆（cloneForIpc）。
 *
 * 背景：Vue reactive 代理直接交给 ipcRenderer.invoke 会在结构化克隆时抛
 * DataCloneError；core/bridge.ts 的 call 早有 cloneForIpc，直连通道 invoke
 * （mcp-* 等）一度漏掉。这里钉住：无论 mock 还是真实 ipcRenderer 分支、
 * 无论嵌套多深，传出去的都是普通对象。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { reactive, isReactive } from 'vue';
import { invoke } from '../src/renderer/app/core/bridge.ts';

const calls = [];
globalThis.window = {
  __LY_MOCK__: {
    'mcp-set-config': (...a) => { calls.push(a); return { success: true }; },
  },
  ipcRenderer: { invoke: async (...a) => { calls.push(a); return null; } },
};

test('invoke（mock 分支）把 Vue reactive 代理深拆成普通对象，嵌套不残留代理', async () => {
  const cfg = reactive({
    port: 42000,
    enabled: true,
    rotateToken: false,
    meta: reactive({ source: 'settings', nested: { ok: 1 } }),
  });

  await invoke('mcp-set-config', cfg);

  const sent = calls.at(-1)[0];
  assert.ok(sent, 'mock 应收到一个参数');
  assert.notEqual(sent, cfg, '不能把原代理直接传过去');
  assert.equal(isReactive(sent), false, '顶层必须是普通对象');
  assert.equal(sent.port, 42000);
  assert.equal(sent.enabled, true);
  assert.equal(sent.rotateToken, false);
  assert.equal(sent.meta.source, 'settings');
  assert.notEqual(sent.meta, cfg.meta, '嵌套响应式对象也要拆开');
  assert.equal(isReactive(sent.meta), false, '嵌套不能残留代理');
  assert.equal(sent.meta.nested.ok, 1, '深层原始值保留');
});

test('invoke（ipcRenderer 分支）参数同样被克隆，通道名透传', async () => {
  const savedMock = globalThis.window.__LY_MOCK__;
  globalThis.window.__LY_MOCK__ = undefined;
  const ipcArgs = [];
  globalThis.window.ipcRenderer = {
    invoke: async (channel, ...a) => { ipcArgs.push([channel, ...a]); return { ok: 1 }; },
  };

  try {
    const cfg = reactive({ port: 1, enabled: false });
    await invoke('mcp-audit-clear', cfg);

    assert.equal(ipcArgs[0][0], 'mcp-audit-clear');
    const sent = ipcArgs[0][1];
    assert.equal(isReactive(sent), false, '真实 IPC 分支也必须拆代理');
    assert.equal(sent.port, 1);
    assert.equal(sent.enabled, false);
  } finally {
    globalThis.window.__LY_MOCK__ = savedMock;
  }
});
