/**
 * 性质测试发现的反例（按本轮范围约定：只记录，不改产品逻辑）。
 *
 * 这些用例以 todo 形式钉住最小复现：当前断言失败，说明缺陷仍在；
 * 将来产品代码修好后去掉 todo 标记即可转正为回归测试。
 */

const test = require('node:test');
const assert = require('node:assert/strict');

const { redactText } = require('../src/utils/redact');
const { renderFileName, renderPathSegments } = require('../src/utils/naming');
const { sanitizeFilename } = require('../src/main/downloadQueue/naming');

test('已知缺陷：redactText 键值形态不幂等（每次重复脱敏多一个 ]）', { todo: '文档声称幂等，实际 token=abc 二次脱敏会变成 token=[redacted]]' }, () => {
  const once = redactText('token=abc');
  const twice = redactText(once);
  assert.equal(twice, once, `once=${JSON.stringify(once)} twice=${JSON.stringify(twice)}`);
});

test('已知缺陷：URL 查询串里的 pass / webdavPass / mcpToken 未脱敏', { todo: '查询白名单与 isSensitiveKey 漂移；且 RE_PAIR 会先把 https: 吞成键值对' }, () => {
  for (const key of ['pass', 'webdavPass', 'mcpToken']) {
    const out = redactText(`https://x/y?a=1&${key}=SECRET&br=128`);
    assert.ok(!out.includes('SECRET'), `${key} 泄漏: ${out}`);
  }
});

test('已知缺陷：URL 查询串的 cookie 参数触发 Cookie 头规则，吞掉后面的无害参数', { todo: '过度脱敏：br=128 被一并吃掉' }, () => {
  const out = redactText('https://x/y?a=1&cookie=SECRET&br=128');
  assert.ok(out.includes('br=128'), `无害参数丢失: ${out}`);
});

test('已知缺陷：扩展名清洗后为空会产出以点结尾的文件名', { todo: 'renderFileName 未对清洗后的空扩展名回落 mp3（Windows 非法）' }, () => {
  const name = renderFileName('{title}', { title: 'x' }, '<');
  assert.equal(name, 'x.mp3', `实际得到 ${JSON.stringify(name)}`);
});

test('已知缺陷：目录段在 100 字符边界截断后可能以空格或点结尾', { todo: 'renderPathSegments 的 TRAILING_JUNK_RE 只在截断前执行一次' }, () => {
  const spaceTail = renderPathSegments('{title}', { title: 'a'.repeat(99) + ' bbb' })[0];
  assert.ok(!/[ .]$/.test(spaceTail), `段以空格结尾: ${JSON.stringify(spaceTail)}`);
  const dotTail = renderPathSegments('{title}', { title: 'a'.repeat(99) + '.bbb' })[0];
  assert.ok(!/[ .]$/.test(dotTail), `段以点结尾: ${JSON.stringify(dotTail)}`);
});

test('已知缺陷：命名模板里的控制字符会进入最终文件名', { todo: 'sanitizeFilename 只替换 Windows 保留符号，未处理 \\n / \\t 等控制字符' }, () => {
  const name = sanitizeFilename(renderFileName('{title}\nb', { title: 'x' }, 'mp3'));
  const hasControl = Array.from(name).some((ch) => ch.codePointAt(0) < 0x20 || ch.codePointAt(0) === 0x7f);
  assert.ok(!hasControl, `控制字符残留: ${JSON.stringify(name)}`);
});
