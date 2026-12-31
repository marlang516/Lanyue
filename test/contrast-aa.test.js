/**
 * 文字对比度门禁（WCAG AA 4.5:1）。
 *
 * 品牌四色原值（--au-1..4）在白/浅底上不足以承载小字，文字前景改用
 * tokens.css 里的 *-ink 深色变体；白字渐变按钮改用 --au-grad-btn。
 * 这里直接解析 tokens.css，改坏令牌值就会红。
 */
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const css = fs.readFileSync(path.join(__dirname, '..', 'src/renderer/app/styles/tokens.css'), 'utf8');

function block(selector) {
  const at = css.indexOf(selector);
  assert.ok(at >= 0, `tokens.css 缺少 ${selector}`);
  const open = css.indexOf('{', at);
  const close = css.indexOf('}', open);
  return css.slice(open + 1, close);
}
function token(src, name) {
  const m = src.match(new RegExp(`--${name}:\\s*(#[0-9a-fA-F]{6})`));
  assert.ok(m, `缺少令牌 --${name}`);
  return m[1];
}
function lum(hex) {
  const n = parseInt(hex.slice(1), 16);
  const [r, g, b] = [(n >> 16) & 255, (n >> 8) & 255, n & 255].map((v) => {
    const s = v / 255;
    return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}
function contrast(a, b) {
  const [hi, lo] = [lum(a), lum(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}

const light = block(':root {');
const dark = block('[data-theme="dark"] {');

test('浅色主题文字前景令牌对 --bg 达到 AA 4.5:1', () => {
  const bg = token(light, 'bg');
  for (const name of ['au-1-ink', 'au-2-ink', 'au-3-ink', 'ok-ink', 'warn-ink', 'danger-ink', 'ink', 'ink-2', 'ink-3']) {
    const ratio = contrast(token(light, name), bg);
    assert.ok(ratio >= 4.5, `--${name} 对 --bg 仅 ${ratio.toFixed(2)}:1`);
  }
});

test('深色主题文字前景令牌对深色 --bg 达到 AA 4.5:1', () => {
  const bg = token(dark, 'bg');
  for (const name of ['au-1-ink', 'au-2-ink', 'au-3-ink', 'ok-ink', 'warn-ink', 'danger-ink', 'ink', 'ink-2', 'ink-3']) {
    const ratio = contrast(token(dark, name), bg);
    assert.ok(ratio >= 4.5, `深色 --${name} 对 --bg 仅 ${ratio.toFixed(2)}:1`);
  }
});

test('白字主按钮渐变的两个端点对白字达到 AA 4.5:1', () => {
  const m = light.match(/--au-grad-btn:\s*linear-gradient\([^)]*?(#[0-9a-fA-F]{6})\s*,\s*(#[0-9a-fA-F]{6})\)/);
  assert.ok(m, '缺少 --au-grad-btn 渐变');
  for (const hex of [m[1], m[2]]) {
    const ratio = contrast('#ffffff', hex);
    assert.ok(ratio >= 4.5, `白字在 ${hex} 上仅 ${ratio.toFixed(2)}:1`);
  }
});

test('组件层不再把小字前景直接指向品牌原色', () => {
  const appDir = path.join(__dirname, '..', 'src/renderer/app');
  const hits = [];
  (function walk(dir) {
    for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
      const p = path.join(dir, ent.name);
      if (ent.isDirectory()) walk(p);
      else if (/\.(vue|css)$/.test(ent.name) && !p.endsWith('tokens.css')) {
        const src = fs.readFileSync(p, 'utf8');
        const re = /color:\s*var\(--(au-[123]|ok|warn|danger)\)/g;
        let m;
        while ((m = re.exec(src))) {
          hits.push(`${path.relative(appDir, p)}: color: var(--${m[1]})`);
        }
      }
    }
  })(appDir);
  assert.deepEqual(hits, [], '这些前景色仍是低对比度原色，应改用 --*-ink 变体');
});
