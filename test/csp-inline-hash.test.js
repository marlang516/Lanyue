/**
 * csp-inline-hash.test.js —— 子窗 CSP 内联脚本 hash 门禁（m-21）
 *
 * mini-player / desktop-lyric 不再允许 'unsafe-inline'：
 *   - script-src 必须只放行 'self' 与内联脚本的 sha256 hash；
 *   - 内联脚本内容一旦改动而 CSP hash 未同步，浏览器会直接拒绝执行，
 *     这里用同算法重算 hash 防止「改了脚本忘了改 CSP」的静默白屏。
 *   - 禁止内联事件属性（onclick= 等），统一走 data-action + 委托。
 */
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const RENDERER = path.join(__dirname, '..', 'src', 'renderer');
const FILES = ['mini-player.html', 'desktop-lyric.html'];

function readHtml(name) {
  return fs.readFileSync(path.join(RENDERER, name), 'utf8');
}

function cspOf(html, name) {
  const m = html.match(/http-equiv="Content-Security-Policy"\s+content="([^"]+)"/);
  assert.ok(m, `${name}: 缺少 CSP meta`);
  return m[1];
}

function sha256Of(text) {
  return 'sha256-' + crypto.createHash('sha256').update(text, 'utf8').digest('base64');
}

for (const name of FILES) {
  test(`${name}: script-src 使用 sha256 白名单且不含 unsafe-inline`, () => {
    const csp = cspOf(readHtml(name), name);
    const scriptSrc = (csp.match(/script-src([^;]*)/) || [])[1] || '';
    assert.ok(!/unsafe-inline/.test(scriptSrc), `${name}: script-src 仍含 'unsafe-inline'`);
    assert.ok(/sha256-[A-Za-z0-9+/=]+/.test(scriptSrc), `${name}: script-src 缺少 sha256 hash`);
  });

  test(`${name}: CSP hash 与内联脚本内容一致`, () => {
    const html = readHtml(name);
    const scripts = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)];
    assert.strictEqual(scripts.length, 1, `${name}: 期望恰好 1 段内联脚本`);
    const hash = sha256Of(scripts[0][1]);
    const csp = cspOf(html, name);
    assert.ok(csp.includes(hash), `${name}: CSP 未包含当前脚本 hash（脚本已改而 CSP 未同步）`);
  });

  test(`${name}: 不存在内联事件属性`, () => {
    const html = readHtml(name);
    const hit = html.match(/<[^>]+\son[a-z]+\s*=\s*["']/i);
    assert.strictEqual(hit, null, `${name}: 发现内联事件属性 ${hit && hit[0]}`);
  });
}

test('mini-player: 控制按钮通过 data-action 派发', () => {
  const html = readHtml('mini-player.html');
  for (const action of ['mini-prev', 'mini-toggle-play', 'mini-next', 'mini-close']) {
    assert.ok(html.includes(`data-action="${action}"`), `缺少 data-action="${action}"`);
  }
  assert.ok(html.includes("closest('[data-action]')"), '缺少 data-action 事件委托');
});