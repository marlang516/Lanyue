'use strict';

/**
 * 诊断包导出（FR-E1）—— 纯函数编排与有界日志尾部读取验收
 *
 * 覆盖判据：
 *   1. 种入假 Cookie / Bearer / WebDAV 密码 / MCP Token 后导出，明文出现次数 = 0；
 *   2. 偏好只走正白名单：webdavPass / mcpToken / saveDir / 播放记录连键名都不进包；
 *   3. 平台清单只回 id / name / loggedIn 布尔值，绝不携带 Cookie 字符串；
 *   4. 取消保存、对话框不可用、写盘失败（ENOSPC）各有确定返回且不抛出未捕获异常；
 *   5. readLogTail 只读末段字节并丢弃首半行，不整文件读入内存。
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const fsp = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');

const {
  readLogTail,
  buildDiagnosticsText,
  exportDiagnosticsFlow,
} = require('../src/utils/diagnosticsBundle');

const SECRET_COOKIE = 'MLOGIN=superSecretCookie987654';
const SECRET_BEARER = 'Bearer tok_abcdef1234567890';
const SECRET_PASS = 'webdavPassPlain_998877';
const SECRET_TOKEN = 'mcpTokenPlain_11223344';

function fakePorts(overrides = {}) {
  const calls = { write: [], dialog: 0 };
  const ports = {
    showSaveDialog: async (opts) => {
      calls.dialog++;
      calls.dialogOpts = opts;
      return { canceled: false, filePath: '/tmp/diag-out.txt' };
    },
    now: () => new Date('2026-12-24T07:30:00.000Z'),
    getAppInfo: () => ({ version: '1.2.0', platform: 'win32 (Windows_NT 10.0)' }),
    listPlatforms: async () => [{ id: 'netease', name: '网易云音乐' }, { id: 'qq', name: 'QQ音乐' }],
    getLoggedInSources: () => ['netease'],
    getPrefsAll: () => ({
      theme: 'dark',
      quality: 'lossless',
      singleSourceHandoff: true,
      webdavUrl: 'https://user:pass@nas.example.com/dav',
      webdavUser: 'admin',
      webdavPass: SECRET_PASS,
      mcpToken: SECRET_TOKEN,
      saveDir: 'D:\\Users\\alice\\Music',
      recentlyPlayed: [{ title: 'private song' }],
    }),
    getHistoryStats: () => ({ total: 42, success: 40 }),
    getLogPaths: () => ['main.log', 'main.log.1'],
    readLogTailFn: async (p) => (p === 'main.log'
      ? `2026-12-24 info boot ok\n2026-12-24 req Cookie: ${SECRET_COOKIE}\nauth ${SECRET_BEARER} pass=${SECRET_PASS}\nurl https://api.example.com/song?sign=abc123secret&token=queryToken999`
      : null),
    writeText: async (filePath, text) => { calls.write.push({ filePath, text }); },
    _calls: calls,
  };
  return Object.assign(ports, overrides);
}

test('诊断包脱敏：Cookie / Bearer / WebDAV 密码 / token 明文 0 出现，敏感键名也不进设置摘要', async () => {
  const ports = fakePorts();
  const r = await exportDiagnosticsFlow(ports);
  assert.equal(r.success, true);
  assert.equal(r.path, '/tmp/diag-out.txt');
  assert.equal(ports._calls.write.length, 1);

  const text = ports._calls.write[0].text;
  for (const secret of [
    'superSecretCookie987654', 'tok_abcdef1234567890', SECRET_PASS, SECRET_TOKEN,
    'abc123secret', 'queryToken999',
  ]) {
    assert.ok(!text.includes(secret), `诊断包泄漏了秘密片段: ${secret}`);
  }
  // 敏感偏好连键名都不进包（只挑正白名单）
  for (const forbiddenKey of ['webdavPass', 'webdavUser', 'webdavUrl', 'mcpToken', 'saveDir', 'recentlyPlayed']) {
    assert.ok(!text.includes(forbiddenKey), `白名单外的键混入诊断包: ${forbiddenKey}`);
  }
  // 有用诊断信息保留
  assert.ok(text.includes('"theme": "dark"'));
  assert.ok(text.includes('"quality": "lossless"'));
  assert.ok(text.includes('"loggedIn": true'));
  assert.ok(text.includes('"loggedIn": false'));
  assert.ok(text.includes('"total": 42'));
  assert.ok(text.includes('（日志文件不可用或尚未生成）'));
  assert.ok(text.includes('[redacted]'));
});

test('保存对话框取消与不可用分支：不写文件、不误报成功', async () => {
  const cancelPorts = fakePorts({ showSaveDialog: async () => ({ canceled: true }) });
  const rCancel = await exportDiagnosticsFlow(cancelPorts);
  assert.deepEqual(rCancel, { success: false, canceled: true });
  assert.equal(cancelPorts._calls.write.length, 0);

  const noDialog = fakePorts({ showSaveDialog: null });
  const rNo = await exportDiagnosticsFlow(noDialog);
  assert.equal(rNo.success, false);
  assert.equal(rNo.error, 'DIALOG_UNAVAILABLE');
  assert.equal(noDialog._calls.write.length, 0);
});

test('写盘抛 ENOSPC 等异常时不向外抛栈，返回脱敏后的错误信息', async () => {
  const ports = fakePorts({
    writeText: async () => { throw new Error('ENOSPC: no space left on device, open token=secret123456'); },
  });
  const r = await exportDiagnosticsFlow(ports);
  assert.equal(r.success, false);
  assert.ok(!r.error.includes('secret123456'), '错误文本中的敏感参数必须脱敏');
});

test('buildDiagnosticsText 幂等与缺字段兜底', () => {
  const a = buildDiagnosticsText({
    appInfo: { url: 'https://x.com/?token=topsecret99' },
    logs: [{ label: 'L', content: 'Cookie: sessionid=abc999xyz\nplain ok' }],
  });
  assert.ok(!a.includes('topsecret99'));
  assert.ok(!a.includes('abc999xyz'));
  assert.ok(a.includes('plain ok'));

  const b = buildDiagnosticsText();
  assert.ok(b.includes('揽乐 Lanyue 诊断包'));
});

test('readLogTail 只读末段字节并丢弃首半行；文件不存在返回 null', async (t) => {
  const dir = await fsp.mkdtemp(path.join(os.tmpdir(), 'lanyue-diag-'));
  t.after(() => { try { fs.rmSync(dir, { recursive: true, force: true }); } catch (_e) { /* ignore */ } });
  const file = path.join(dir, 'big.log');
  const line = 'x'.repeat(500) + '\n';
  const full = line.repeat(1000); // ~501 KB
  await fsp.writeFile(file, full, 'utf8');

  const tail = await readLogTail(file, 4096);
  assert.ok(tail !== null);
  assert.ok(Buffer.byteLength(tail, 'utf8') <= 4096, '不得超过 maxBytes');
  assert.ok(tail.trimEnd().endsWith('x'.repeat(500)), '末尾内容应完整保留');
  assert.ok(tail.startsWith('x'.repeat(500) + '\n'), '首行应是完整的 500 字符行，残缺部分已被丢弃');
  assert.equal(tail.length % 501, 0, '剩余应全部为完整整行');

  assert.equal(await readLogTail(path.join(dir, 'missing.log')), null);
});
