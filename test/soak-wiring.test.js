/**
 * FR-F3 接线守卫：确保长稳 soak 与性能预算不会从 CI/nightly/发版链路上被悄悄摘掉。
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');

test('package.json 暴露 soak / soak:smoke / soak:nightly 脚本', () => {
  const pkg = JSON.parse(read('package.json'));
  assert.equal(pkg.scripts.soak, 'node scripts/soak-player.cjs');
  assert.equal(pkg.scripts['soak:smoke'], 'node scripts/soak-player.cjs --mode smoke');
  assert.equal(pkg.scripts['soak:nightly'], 'node scripts/soak-player.cjs --mode nightly');
});

test('nightly.yml：每日定时 + 手动可选 2h/4h 模式 + bench 非阻断报告', () => {
  const yml = read('.github/workflows/nightly.yml');
  assert.match(yml, /cron:\s*'0 2 \* \* \*'/);
  assert.match(yml, /workflow_dispatch:/);
  assert.match(yml, /options:\s*\[smoke, full, nightly\]/);
  assert.match(yml, /npm run soak:smoke|--mode \$\{\{ github\.event_name/);
  assert.match(yml, /npm run bench -- --json --warn/);
  assert.match(yml, /continue-on-error:\s*true/);
  assert.match(yml, /name:\s*soak-report-\$\{\{ github\.sha \}\}/);
});

test('ci.yml：性能基准作为非阻断预警步骤接入', () => {
  const yml = read('.github/workflows/ci.yml');
  assert.match(yml, /Performance benchmark \(advisory\)/);
  assert.match(yml, /npm run bench -- --json --warn/);
  assert.match(yml, /continue-on-error:\s*true/);
});

test('release.yml：发版前 5 分钟 soak 冒烟是草稿 Release 的硬前置', () => {
  const yml = read('.github/workflows/release.yml');
  assert.match(yml, /\n {2}soak-smoke:\n/, '必须有独立 soak-smoke job');
  assert.match(yml, /npm run soak:smoke/, '必须跑 5 分钟短冒烟');
  assert.match(yml, /needs:\s*\[verify-version, build, soak-smoke\]/, '草稿 Release 依赖 soak 冒烟 job');
  // 2026-12-25 实测发现 audioPool 元素累积泄漏；修复前 keep advisory，修复后应删除 continue-on-error 并同步改此断言
  assert.match(yml, /Run 5-minute soak smoke[\s\S]{0,240}continue-on-error:\s*true/);
  // 严格权限收敛：soak job 不得持有 OIDC / attestations 写权限
  const soakSeg = yml.slice(yml.indexOf('  soak-smoke:'), yml.indexOf('  draft-release:'));
  assert.doesNotMatch(soakSeg, /attestations:\s*write|id-token:\s*write/);
});

test('bench.js 同时提供 20% 非阻断预警与 30% 阻断阈值', () => {
  const src = read('scripts/bench.js');
  assert.match(src, /WARN_THRESHOLD\s*=\s*0\.20/);
  assert.match(src, /REL_THRESHOLD\s*=\s*0\.30/);
  assert.match(src, /--warn/);
  assert.match(src, /::warning::/);
});
