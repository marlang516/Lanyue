/**
 * csp-inline-hash.test.js —— 二级窗 CSP 外置门禁（FR-C2 第 4 项，取代旧内联 hash 方案）
 *
 * mini-player / desktop-lyric 曾用「内联脚本 + sha256 hash 白名单」：
 * script-src 不再允许 'unsafe-inline'，但每次改脚本都要手抄新 hash。
 * 现在脚本外移为同目录 .js，CSP 收为 `script-src 'self'`：
 *   - script-src 只允许 'self'，不含 unsafe-inline、不含任何 sha256 hash（hash 是内联残余）；
 *   - HTML 恰好一个外置 <script src="./xxx.js">，且不存在无 src 的内联脚本块；
 *   - 外置 .js 文件真实存在且含预期入口（事件委托 / 微尘与频谱注入标记）；
 *   - 禁止内联事件属性（onclick= 等），统一走 data-action + 委托。
 */
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

const RENDERER = path.join(__dirname, '..', 'src', 'renderer');
const PAIRS = [
  { html: 'mini-player.html', js: 'mini-player.js' },
  { html: 'desktop-lyric.html', js: 'desktop-lyric.js' },
];

function read(file) {
  return fs.readFileSync(path.join(RENDERER, file), 'utf8');
}

function cspOf(html, name) {
  const m = html.match(/http-equiv="Content-Security-Policy"\s+content="([^"]+)"/);
  assert.ok(m, `${name}: 缺少 CSP meta`);
  return m[1];
}

for (const { html: htmlName, js: jsName } of PAIRS) {
  test(`${htmlName}: script-src 只有 'self'（无 unsafe-inline、无内联 hash）`, () => {
    const csp = cspOf(read(htmlName), htmlName);
    const scriptSrc = (csp.match(/script-src([^;]*)/) || [])[1] || '';
    assert.match(scriptSrc.trim(), /^'self'$/, `${htmlName}: script-src 应收为 'self'，实际=${scriptSrc.trim()}`);
    assert.ok(!/unsafe-inline/.test(scriptSrc), `${htmlName}: script-src 仍含 'unsafe-inline'`);
    assert.ok(!/sha256-/.test(scriptSrc), `${htmlName}: script-src 仍残留内联脚本 hash（应已外置）`);
  });

  test(`${htmlName}: 恰好一个外置脚本引用且无内联脚本体`, () => {
    const html = read(htmlName);
    const external = [...html.matchAll(/<script\b[^>]*\bsrc="([^"]+)"[^>]*>\s*<\/script>/g)];
    assert.strictEqual(external.length, 1, `${htmlName}: 期望恰好 1 段外置脚本`);
    assert.strictEqual(external[0][1], `./${jsName}`, `${htmlName}: 外置脚本路径应为 ./${jsName}`);
    // 无 src 的 <script> 块一律视为内联残余
    const inline = [...html.matchAll(/<script(?![^>]*\bsrc=)[^>]*>/g)];
    assert.strictEqual(inline.length, 0, `${htmlName}: 仍有内联脚本块`);
  });

  test(`${htmlName}: 外置脚本文件存在且非空`, () => {
    const js = read(jsName);
    assert.ok(js.trim().length > 0, `${jsName}: 外置脚本为空`);
    assert.doesNotMatch(js, /^\s*export\s/m, `${jsName}: 独立窗口页脚本应为普通脚本，不能含 ESM export`);
  });

  test(`${htmlName}: 不存在内联事件属性`, () => {
    const html = read(htmlName);
    const hit = html.match(/<[^>]+\son[a-z]+\s*=\s*["']/i);
    assert.strictEqual(hit, null, `${htmlName}: 发现内联事件属性 ${hit && hit[0]}`);
  });
}

test('mini-player: 控制按钮通过 data-action 派发（委托逻辑在外置脚本里）', () => {
  const html = read('mini-player.html');
  const js = read('mini-player.js');
  for (const action of ['mini-prev', 'mini-toggle-play', 'mini-next', 'mini-close']) {
    assert.ok(html.includes(`data-action="${action}"`), `缺少 data-action="${action}"`);
  }
  assert.ok(js.includes("closest('[data-action]')"), '缺少 data-action 事件委托');
  assert.ok(js.includes("window.miniAPI.on('mini-player-update'"), '缺少迷你窗状态更新订阅');
});

test('desktop-lyric: 外置脚本保留两份运行时注入标记（postbuild 从这里注入）', () => {
  const js = read('desktop-lyric.js');
  assert.ok(js.includes('/*__COVER_DUST_RUNTIME__*/'), '缺少封面微尘运行时注入标记');
  assert.ok(js.includes('/*__SPECTRUM_ATMOSPHERE_RUNTIME__*/'), '缺少舞台频谱运行时注入标记');
});
