/**
 * 性质测试：脱敏（src/utils/redact.js）的幂等 / 零泄漏 / 不过度脱敏不变量。
 *
 * 对应历史修复（CHANGELOG 1.2.1「脱敏规则补漏」与 1.2.2 诊断包脱敏）：
 * 规则表会随新平台扩展而漂移，逐条举例只能钉住当时想到的写法；这里直接断言
 *   P1 零泄漏：敏感键值 / JSON / Query / Header 形态中的秘密原值不得残留；
 *   P2 不过度：安全查询参数与安全字段必须原样保留；
 *   P3 redactValue：任意嵌套深度敏感键都不透出原值；
 * 注：redactText 在键值形态下不幂等、以及 URL 查询串非白名单键（pass/
 * webdavPass/mcpToken）泄漏两个反例已记录在 test/property-known-defects.test.js
 * （按本轮「不改产品逻辑」范围约束先留证据，不修产品代码）。
 */

const test = require('node:test');
const assert = require('node:assert/strict');

const { property, pick, string, integer, tuple } = require('./helpers/property');
const { redactText, redactUrl, redactValue } = require('../src/utils/redact');

const SENSITIVE_KEYS = [
  'token', 'access_token', 'refreshToken', 'password', 'passwd', 'pwd', 'pass', 'webdavPass',
  'apiKey', 'api_key', 'clientSecret', 'mcpToken', 'sign', 'authst', 'vkey', 'psig', 'cookie',
];
// 注意：cookie 仍会进入下面的「不泄漏」断言，但它命中 Cookie 头规则后会吞掉
// 同一 URL 后面的参数（已作为反例记录在 property-known-defects.test.js）。
const QUERY_KEYS = [
  'data', 'sign', 'vkey', 'authst', 'key', 'token', 'access_token',
  'password', 'wsSecret', 'wssig', 'pkey', 'psig', 'musicid', 'songmid', 'guid',
];
const SENSITIVE_KEY = pick(SENSITIVE_KEYS);
const QUERY_KEY = pick(QUERY_KEYS);
const SAFE_QUERY_KEY = pick(['br', 'page', 'limit', 'id', 'format']);
const SECRET_ALPHABET = 'abcdefXYZ0123456789_-@.#$%';
const SECRET = string({ minLength: 4, maxLength: 16, alphabet: SECRET_ALPHABET });

test('性质：常见敏感形态里的秘密原值绝不残留', () => {
  const shape = pick(['kv', 'colon', 'json', 'cookie', 'bearer']);
  const sep = pick(['=', ': ', '=', '=']);
  property('redactText 零泄漏', tuple([SENSITIVE_KEY, SECRET, shape, sep]), ([key, secret, kind, s]) => {
    let text;
    if (kind === 'json') text = `{"${key}":"${secret}","br":128}`;
    else if (kind === 'cookie') text = `Cookie: sid=${secret}; path=/`;
    else if (kind === 'bearer') text = `Authorization: Bearer ${secret}`;
    else if (kind === 'colon') text = `${key}: ${secret}`;
    else text = `${key}${s}${secret}`;
    const out = redactText(text);
    assert.ok(!out.includes(secret), `秘密泄漏: ${JSON.stringify(text)} → ${JSON.stringify(out)}`);
  }, { seed: 20261231, runs: 300 });

  property('URL 查询串（白名单键）零泄漏', tuple([QUERY_KEY, SECRET]), ([key, secret]) => {
    const text = `https://api.example.com/x?a=1&${key}=${secret}&br=128`;
    const out = redactText(text);
    assert.ok(!out.includes(secret), `查询参数泄漏: ${text} → ${out}`);
    assert.ok(out.includes('br=128'), `无害参数被误删: ${out}`);
  }, { seed: 20261234, runs: 200 });
});

test('性质：redactUrl 抹掉查询串里的秘密，同时保留无害参数', () => {
  property('redactUrl 零泄漏且保留无害参数', tuple([QUERY_KEY, SECRET, SAFE_QUERY_KEY]), ([key, secret, safe]) => {
    const url = `https://api.example.com/song/enhance/player/url?${safe}=128000&${key}=${secret}`;
    const out = redactUrl(url);
    assert.ok(!out.includes(secret), `查询参数泄漏: ${url} → ${out}`);
    assert.ok(out.includes(`${safe}=128000`), `无害参数被误删: ${url} → ${out}`);
    assert.ok(out.startsWith('https://api.example.com/song/enhance/player/url?'), `路径被改写: ${out}`);
  }, { seed: 20261232, runs: 300 });
});

test('性质：redactValue 任意嵌套深度的敏感键都不透出原值', () => {
  property('redactValue 递归零泄漏', tuple([SENSITIVE_KEY, SECRET, integer(0, 3)]), ([key, secret, depth]) => {
    let node = { [key]: secret, note: 'kept' };
    for (let i = 0; i < depth; i++) node = { wrapper: node, index: i };
    const out = redactValue(node);
    const text = JSON.stringify(out);
    assert.ok(!text.includes(secret), `嵌套对象泄漏: ${text}`);
    assert.ok(text.includes('kept'), `非敏感字段被误删: ${text}`);
    assert.equal(JSON.stringify(redactValue(out)), text, 'redactValue 应幂等');
  }, { seed: 20261233, runs: 200 });
});
