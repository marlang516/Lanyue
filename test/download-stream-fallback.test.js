/**
 * 下载 / 在线播放取流域（src/main/ipc/download/stream.js）行为测试
 *
 * 从用户的视角钉住换源链路上的 IPC 结果：
 *   · 取流失败时渲染层拿到统一的 { error, code, fatal }，不是裸异常；
 *   · 换源失败结果原样回传，错误码与重试语义不丢；
 *   · 手动换源记忆（useAltMemory）能过 IPC；
 *   · proxy-play 对私网 / 非 http 地址拒绝登记，合法公网地址给出可播流地址。
 */

'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const Module = require('node:module');

const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'lanyue-download-stream-'));
const originalLoad = Module._load;
Module._load = function interceptedLoad(request, parent, isMain) {
  if (request === 'electron') {
    return {
      ipcMain: { handle: () => {}, on: () => {} },
      app: { getPath: () => userDataDir, getVersion: () => '1.0.36' },
      safeStorage: {
        isEncryptionAvailable: () => true,
        encryptString: (s) => Buffer.from(s, 'utf8'),
        decryptString: (b) => b.toString('utf8'),
      },
      shell: { trashItem: async () => {}, showItemInFolder() {} },
    };
  }
  return originalLoad(request, parent, isMain);
};

const register = require('../src/main/ipc/register');
const prefs = require('../src/utils/prefs');
prefs.init(userDataDir);
require('../src/main/ipc/download/stream').register();
Module._load = originalLoad;

const getUrlSmart = register.getInvokeHandler('get-download-url-smart');
const proxyPlay = register.getInvokeHandler('proxy-play');
const api = require('../src/api');
const streamRegistry = require('../src/main/streamRegistry');
const { ERROR_CODES } = require('../src/shared/errors');

const SONG = { id: '1', source: 'netease', title: '测试曲', artist: '歌手A' };

async function withSmart(mock, run) {
  const orig = api.getDownloadUrlSmart;
  api.getDownloadUrlSmart = mock;
  try {
    return await run();
  } finally {
    api.getDownloadUrlSmart = orig;
  }
}

test('取流抛错时渲染层拿到统一失败形状（error / code / fatal），不是裸异常', async () => {
  const r = await withSmart(async () => {
    throw new Error('所有音源取流失败');
  }, () => getUrlSmart(null, SONG, 'standard'));
  assert.equal(r.error, '所有音源取流失败');
  assert.equal(r.code, ERROR_CODES.INTERNAL_ERROR);
  assert.equal(r.fatal, true);
});

test('换源失败结果原样回传：错误码与可重试标记 keep', async () => {
  const failure = { error: '换源后仍无可播源', code: 'NO_COPYRIGHT', fatal: false };
  const r = await withSmart(async () => failure, () => getUrlSmart(null, SONG, 'standard', { allowToggleSource: true }));
  assert.deepEqual(r, failure);
});

test('手动换源记忆 useAltMemory 能过 IPC（自动换源关闭时仍沿用上次选择）', async () => {
  let seen;
  await withSmart(async (song, quality, options) => {
    seen = options;
    return { url: 'https://cdn.example.com/a.mp3', ext: 'mp3' };
  }, () => getUrlSmart(null, SONG, 'standard', { useAltMemory: true, isRefresh: false }));
  assert.deepEqual(seen, { useAltMemory: true });
});

test('proxy-play 拒绝私网与非 http 地址，且不登记流', async () => {
  streamRegistry.clearStreams();
  for (const bad of ['http://127.0.0.1/a.mp3', 'file:///etc/passwd']) {
    const r = await proxyPlay(null, bad, '');
    assert.equal(r.code, ERROR_CODES.INVALID_ARGS, `${bad} 应以 INVALID_ARGS 拒绝`);
    assert.match(r.error, /URL 校验失败/);
  }
  assert.equal(streamRegistry.streamCount(), 0, '被拒绝的地址不能占用登记位');
});

test('proxy-play 为合法公网地址登记一条可播流，返回 scheme 地址', async () => {
  streamRegistry.clearStreams();
  const url = 'https://93.184.216.34/a.mp3';
  const r = await proxyPlay(null, url, 'https://example.com/');
  assert.equal(r.streaming, true);
  assert.ok(r.fileUrl.startsWith(`${streamRegistry.STREAM_SCHEME}://`), '应返回本地代理 scheme 地址');
  const entry = streamRegistry.resolveStream(r.fileUrl);
  assert.ok(entry && entry.url === url, '登记簿应能还原原始地址');
  assert.equal(streamRegistry.streamCount(), 1);
  streamRegistry.clearStreams();
});
