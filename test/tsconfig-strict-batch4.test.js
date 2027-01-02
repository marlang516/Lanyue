'use strict';

/**
 * 防回归守卫：tsconfig.strict-batch4.json 里的文件清单只增不减（FR-F1 第四批）。
 *
 * 第四批覆盖共享底座四个文件：prefs / atomicFile / libraryIndex / mcpCore。
 * 它们被大量文件传递依赖，先收干净后续批次才能继续推。清单里的文件必须在
 * `npm run typecheck:strict-batch4` 下 0 error；新增文件需同步更新清单与本测试。
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');

const EXPECTED = [
  'src/main/mcp/mcpCore.js',
  'src/utils/atomicFile.js',
  'src/utils/libraryIndex.js',
  'src/utils/prefs.js',
];

test('tsconfig.strict-batch4.json 清单只增不减（且扩展到 batch1 的编译选项）', () => {
  const raw = JSON.parse(fs.readFileSync(path.join(ROOT, 'tsconfig.strict-batch4.json'), 'utf8'));
  const got = (raw.include || []).slice().sort();
  const want = EXPECTED.slice().sort();
  assert.deepStrictEqual(got, want, '严格批 4 清单意外变动：请同步更新 tsconfig.strict-batch4.json 与本测试');
  assert.equal(raw.extends, './tsconfig.strict-batch1.json', 'batch4 应复用 batch1 的 strict 编译选项');
  assert.equal(raw.compilerOptions && raw.compilerOptions.strict, undefined,
    'strict 开关由 extends 继承，不要在两处各写一份（会漂移）');
});

test('batch4 清单里的每个文件都真实存在，且不把整目录通配塞进来', () => {
  for (const rel of EXPECTED) {
    assert.ok(fs.existsSync(path.join(ROOT, rel)), `batch4 清单里的 ${rel} 不存在`);
    assert.ok(!rel.includes('*'), `${rel} 是通配模式：严格批次必须逐文件登记，防止悄悄扩面`);
  }
});

test('CI 与 Release 都串联了 typecheck:strict-batch4（与 batch1/batch2/batch3 同列）', () => {
  const ci = fs.readFileSync(path.join(ROOT, '.github/workflows/ci.yml'), 'utf8').replace(/\r\n/g, '\n');
  const rel = fs.readFileSync(path.join(ROOT, '.github/workflows/release.yml'), 'utf8').replace(/\r\n/g, '\n');
  const action = fs.readFileSync(path.join(ROOT, '.github', 'actions', 'quality-checks', 'action.yml'), 'utf8');
  for (const [name, wf] of [['ci.yml', ci], ['release.yml', rel]]) {
    assert.match(wf, /uses:\s*\.\/\.github\/actions\/quality-checks/, `${name} 未调用共享质量闸门 action`);
  }
  assert.match(action, /npm run typecheck:strict-batch1/, 'quality-checks action 缺少 batch1 类型检查步骤');
  assert.match(action, /npm run typecheck:strict-batch2/, 'quality-checks action 缺少 batch2 类型检查步骤');
  assert.match(action, /npm run typecheck:strict-batch3/, 'quality-checks action 缺少 batch3 类型检查步骤');
  assert.match(action, /npm run typecheck:strict-batch4/, 'quality-checks action 缺少 batch4 类型检查步骤');
  const scripts = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8')).scripts;
  assert.equal(scripts['typecheck:strict-batch4'], 'tsc -p tsconfig.strict-batch4.json --noEmit');
});
