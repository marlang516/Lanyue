'use strict';

/**
 * E2E 接线守卫（防后续改动把 E2E 从 CI 摘掉或混进单测 glob 造成伪红）
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');

test('test:e2e 脚本与 Playwright 依赖就位，CI 在 build 之后运行 test:e2e', () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
  assert.match(pkg.scripts['test:e2e'], /playwright test --config e2e\/playwright\.config\.cjs/);
  assert.ok(pkg.devDependencies['@playwright/test'], '@playwright/test 必须在 devDependencies（不进生产安装包）');

  const ci = fs.readFileSync(path.join(ROOT, '.github', 'workflows', 'ci.yml'), 'utf8');
  const rel = fs.readFileSync(path.join(ROOT, '.github', 'workflows', 'release.yml'), 'utf8');
  const action = fs.readFileSync(path.join(ROOT, '.github', 'actions', 'electron-e2e', 'action.yml'), 'utf8');
  assert.match(ci, /\n {2}e2e:\n/, 'ci.yml 必须保留独立 e2e job');
  assert.match(rel, /\n {2}e2e:\n/, 'release.yml 必须对齐 CI 的 e2e job');
  const e2eIdx = ci.indexOf('\n  e2e:\n');
  const e2eSeg = ci.slice(e2eIdx);
  assert.match(e2eSeg, /uses:\s*\.\/\.github\/actions\/electron-e2e/, 'E2E job 必须调用共享 action');
  const buildIdx = action.indexOf('run: npm run build');
  const runIdx = action.indexOf('run: npm run test:e2e');
  assert.ok(buildIdx > 0 && runIdx > buildIdx, 'E2E action 必须先 build 再跑 test:e2e');
  assert.match(action, /if:\s*failure\(\)[\s\S]*upload-artifact@/, 'E2E 失败须留存 trace/截图产物');
});

test('E2E spec 与 node --test 单测隔离：e2e/ 不在 test 脚本 glob 内，单测脚本只扫 test/', () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
  assert.ok(!pkg.scripts.test.includes('e2e'), 'node --test 单测 glob 不得扫入 Playwright 的 e2e/ 目录');
  const specs = fs.readdirSync(path.join(ROOT, 'e2e')).filter((f) => f.endsWith('.spec.cjs'));
  assert.ok(specs.length >= 1, '至少保留一份 E2E spec 文件');
  const src = specs.map((f) => fs.readFileSync(path.join(ROOT, 'e2e', f), 'utf8')).join('\n');
  assert.ok((src.match(/\btest\(/g) || []).length >= 6, '首批离线旅程不得少于 6 条');
});

test('E2E 临时启动入口已 gitignore 且由 globalTeardown 清理，不污染工作区', () => {
  const ignore = fs.readFileSync(path.join(ROOT, '.gitignore'), 'utf8');
  assert.match(ignore, /\.lanyue-e2e-main\.cjs/);
  const teardown = fs.readFileSync(path.join(ROOT, 'e2e', 'global-teardown.cjs'), 'utf8');
  assert.match(teardown, /unlinkSync/);
});
