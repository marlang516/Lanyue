/**
 * 性质测试曾发现的反例，现已在产品侧按根因修复并转正为回归测试。
 */

const test = require('node:test');
const assert = require('node:assert/strict');

const { redactText, redactUrl } = require('../src/utils/redact');
const { renderFileName, renderPathSegments } = require('../src/utils/naming');
const { sanitizeFilename } = require('../src/main/downloadQueue/naming');

test('redactText 键值形态幂等（重复脱敏不再累积 ]）', () => {
  const once = redactText('token=abc');
  const twice = redactText(once);
  assert.equal(twice, once, `once=${JSON.stringify(once)} twice=${JSON.stringify(twice)}`);
});

test('嵌套 URL 查询串里的敏感参数同样脱敏', () => {
  const url = 'https://proxy.example/?url=https://cdn.example/file?token=SECRET&br=128';
  for (const out of [redactText(url), redactUrl(url)]) {
    assert.ok(!out.includes('SECRET'), `嵌套查询未脱敏: ${out}`);
    assert.ok(out.includes('br=128'), `无害参数丢失: ${out}`);
  }
});

test('URL 查询串里的 pass / webdavPass / mcpToken 必须脱敏', () => {
  for (const key of ['pass', 'webdavPass', 'mcpToken']) {
    const out = redactText(`https://x/y?a=1&${key}=SECRET&br=128`);
    assert.ok(!out.includes('SECRET'), `${key} 泄漏: ${out}`);
  }
});

test('URL 查询串的 cookie 参数不触发 Cookie 头规则，保留后续无害参数', () => {
  const out = redactText('https://x/y?a=1&cookie=SECRET&br=128');
  assert.ok(out.includes('br=128'), `无害参数丢失: ${out}`);
});

test('扩展名清洗后为空回落 mp3，不产出以点结尾的文件名', () => {
  const name = renderFileName('{title}', { title: 'x' }, '<');
  assert.equal(name, 'x.mp3', `实际得到 ${JSON.stringify(name)}`);
});

test('目录段在 100 字符边界截断后仍不以空格或点结尾', () => {
  const spaceTail = renderPathSegments('{title}', { title: 'a'.repeat(99) + ' bbb' })[0];
  assert.ok(!/[ .]$/.test(spaceTail), `段以空格结尾: ${JSON.stringify(spaceTail)}`);
  const dotTail = renderPathSegments('{title}', { title: 'a'.repeat(99) + '.bbb' })[0];
  assert.ok(!/[ .]$/.test(dotTail), `段以点结尾: ${JSON.stringify(dotTail)}`);
});

test('命名模板里的控制字符不会进入最终文件名', () => {
  const name = sanitizeFilename(renderFileName('{title}\nb', { title: 'x' }, 'mp3'));
  const hasControl = Array.from(name).some((ch) => ch.codePointAt(0) < 0x20 || ch.codePointAt(0) === 0x7f);
  assert.ok(!hasControl, `控制字符残留: ${JSON.stringify(name)}`);
});
