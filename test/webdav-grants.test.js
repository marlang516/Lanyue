/**
 * 单元测试：WebDAV 非回环明文 http 凭据的主进程原生授权决策（src/main/webdavGrants.js）
 *
 * 纯逻辑、不触网、不依赖 electron / prefs（授权持久化与原生对话框在 cloudSync 装配层）。
 */
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

const {
  GRANT_PREF_KEY,
  evaluateHttpAuthz,
  createGrantRegistry,
} = require('../src/main/webdavGrants');
const { isLoopbackHost } = require('../src/utils/urlGuard');

test('回环判定：127/8、::1、localhost 是回环；局域网/域名/元数据不是', () => {
  for (const h of ['127.0.0.1', '127.1.2.3', 'localhost', '[::1]', '::1']) {
    assert.strictEqual(isLoopbackHost(h), true, `${h} 应判为回环`);
  }
  for (const h of ['192.168.1.10', '10.0.0.1', '172.16.0.5', 'nas.example', '169.254.169.254', 'fd00:ec2::254']) {
    assert.strictEqual(isLoopbackHost(h), false, `${h} 不应判为回环`);
  }
});

test('evaluateHttpAuthz：https / 回环 / 无凭据 / 非法 URL 都不触发授权闸', () => {
  assert.strictEqual(evaluateHttpAuthz({ url: 'https://nas/dav/a.json', user: 'u' }, []).action, 'skip');
  assert.strictEqual(evaluateHttpAuthz({ url: 'http://127.0.0.1:8080/dav', user: 'u' }, []).action, 'skip');
  assert.strictEqual(evaluateHttpAuthz({ url: 'http://localhost/dav', user: 'u' }, []).action, 'skip');
  assert.strictEqual(evaluateHttpAuthz({ url: 'http://[::1]/dav', user: 'u' }, []).action, 'skip');
  assert.strictEqual(evaluateHttpAuthz({ url: 'http://nas.example/dav' }, []).action, 'skip', '无 user 不带凭据');
  assert.strictEqual(evaluateHttpAuthz({ url: '', user: 'u' }, []).action, 'skip');
  assert.strictEqual(evaluateHttpAuthz({ url: 'not a url', user: 'u' }, []).action, 'skip');
});

test('evaluateHttpAuthz：非回环 http 带凭据，未授权→prompt，已授权→use-grant', () => {
  const lan = { url: 'http://192.168.1.10/dav/a.json', user: 'u', pass: 'p' };
  const pub = { url: 'http://nas.example.com/dav/a.json', user: 'u', pass: 'p' };

  const d1 = evaluateHttpAuthz(lan, []);
  assert.strictEqual(d1.action, 'prompt');
  assert.strictEqual(d1.origin, '192.168.1.10');
  assert.strictEqual(d1.loopback, false);

  const d2 = evaluateHttpAuthz(pub, []);
  assert.strictEqual(d2.action, 'prompt');
  assert.strictEqual(d2.origin, 'nas.example.com');

  // 渲染层 allowInsecure 布尔不在决策输入里：即使配置里带了它，未登记授权仍 prompt
  const d3 = evaluateHttpAuthz({ ...lan, allowInsecure: true }, []);
  assert.strictEqual(d3.action, 'prompt', '渲染层自批的 allowInsecure 不能替代主进程授权');

  const granted = evaluateHttpAuthz(lan, ['192.168.1.10']);
  assert.strictEqual(granted.action, 'use-grant');

  // 端口不同 = 不同 origin，不共享授权
  const otherPort = evaluateHttpAuthz({ url: 'http://192.168.1.10:9000/dav', user: 'u' }, ['192.168.1.10']);
  assert.strictEqual(otherPort.action, 'prompt', 'host:port 应作为精确授权键');
});

test('createGrantRegistry：add/has/list/去重/初始过滤', () => {
  const reg = createGrantRegistry(['a:1', 42, 'b:2']);
  assert.deepStrictEqual(reg.list(), ['a:1', 'b:2'], '初始只保留字符串');
  assert.strictEqual(reg.has('a:1'), true);
  assert.strictEqual(reg.add('c:3'), true);
  assert.strictEqual(reg.add('c:3'), false, '重复 add 返回 false');
  assert.deepStrictEqual(reg.list(), ['a:1', 'b:2', 'c:3']);
  assert.strictEqual(reg.has('nope'), false);
});

test('授权登记键不进渲染层 set-pref 白名单（渲染层无法自批授权）', () => {
  assert.strictEqual(typeof GRANT_PREF_KEY, 'string');
  assert.ok(GRANT_PREF_KEY.length > 0);
  const prefsSrc = fs.readFileSync(
    path.join(__dirname, '..', 'src', 'main', 'ipc', 'prefs.js'),
    'utf8',
  );
  assert.ok(
    !prefsSrc.includes(GRANT_PREF_KEY),
    `${GRANT_PREF_KEY} 不应出现在 ipc/prefs.js 的 ALLOWED_PREF_KEYS / 读白名单中`,
  );
});
