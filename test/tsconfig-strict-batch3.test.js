'use strict';

/**
 * 防回归守卫：tsconfig.strict-batch3.json 里的文件清单只增不减（FR-F1 第三批）。
 *
 * 第三批覆盖「偏好 IPC + 目录授权注册表 + 真实路径包含判据」。
 * 清单里的文件必须在 `npm run typecheck:strict-batch3` 下 0 error；新增文件需同步更新清单与本测试。
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');

const EXPECTED = [
  'src/main/ipc/prefs.js',
  'src/main/approvedDirs.js',
  'src/utils/realpathContain.js',
];

test('tsconfig.strict-batch3.json 清单只增不减（且扩展到 batch1 的编译选项）', () => {
  const raw = JSON.parse(fs.readFileSync(path.join(ROOT, 'tsconfig.strict-batch3.json'), 'utf8'));
  const got = (raw.include || []).slice().sort();
  const want = EXPECTED.slice().sort();
  assert.deepStrictEqual(got, want, '严格批 3 清单意外变动：请同步更新 tsconfig.strict-batch3.json 与本测试');
  assert.equal(raw.extends, './tsconfig.strict-batch1.json', 'batch3 应复用 batch1 的 strict 编译选项');
  assert.equal(raw.compilerOptions && raw.compilerOptions.strict, undefined,
    'strict 开关由 extends 继承，不要在两处各写一份（会漂移）');
});

test('batch3 清单里的每个文件都真实存在，且不把整目录通配塞进来', () => {
  for (const rel of EXPECTED) {
    assert.ok(fs.existsSync(path.join(ROOT, rel)), `batch3 清单里的 ${rel} 不存在`);
    assert.ok(!rel.includes('*'), `${rel} 是通配模式：严格批次必须逐文件登记，防止悄悄扩面`);
  }
});

test('CI 与 Release 都串联了 typecheck:strict-batch3（与 batch1/2 同列）', () => {
  const ci = fs.readFileSync(path.join(ROOT, '.github/workflows/ci.yml'), 'utf8').replace(/\r\n/g, '\n');
  const rel = fs.readFileSync(path.join(ROOT, '.github/workflows/release.yml'), 'utf8').replace(/\r\n/g, '\n');
  for (const [name, wf] of [['ci.yml', ci], ['release.yml', rel]]) {
    assert.match(wf, /npm run typecheck:strict-batch1/, `${name} 缺少 batch1 类型检查步骤`);
    assert.match(wf, /npm run typecheck:strict-batch2/, `${name} 缺少 batch2 类型检查步骤`);
    assert.match(wf, /npm run typecheck:strict-batch3/, `${name} 缺少 batch3 类型检查步骤`);
  }
  const scripts = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8')).scripts;
  assert.equal(scripts['typecheck:strict-batch3'], 'tsc -p tsconfig.strict-batch3.json --noEmit');
});
