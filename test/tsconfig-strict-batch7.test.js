'use strict';

/**
 * 防回归守卫：tsconfig.strict-batch7.json 里的文件清单只增不减（FR-F1 第七批）。
 *
 * 第七批覆盖 API 聚合与换源链、源插件管理/运行时、下载任务与命名/路径工具、
 * 主进程窗口/播放缓存/上下文/任务栏进度、歌单领域层。清单里的文件必须在
 * `npm run typecheck:strict-batch7` 下 0 error；新增文件需同步更新清单与本测试。
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');

const EXPECTED = [
  'src/api/index.js',
  'src/api/recommendations.js',
  'src/api/services/fallbackPolicy.js',
  'src/api/services/resolveTrackService.js',
  'src/api/sourcePlugins/hostBridge.js',
  'src/api/sourcePlugins/lxProviders.js',
  'src/api/sourcePlugins/lxSearchPlugin.js',
  'src/api/sourcePlugins/manager.js',
  'src/api/sourcePlugins/runtime.js',
  'src/main/context.js',
  'src/main/diskSpace.js',
  'src/main/downloadQueue/songTask.js',
  'src/main/ipc/download/queue.js',
  'src/main/ipc/playlist/domain/index.js',
  'src/main/ipc/window.js',
  'src/main/playCache.js',
  'src/main/queueOrder.js',
  'src/main/taskbarProgress.js',
  'src/utils/crossSourceAggregate.js',
  'src/utils/downloadPath.js',
  'src/utils/matchMusic.js',
  'src/utils/naming.js',
  'src/utils/sourceHealth.js',
];

test('tsconfig.strict-batch7.json 清单只增不减（且扩展到 batch1 的编译选项）', () => {
  const raw = JSON.parse(fs.readFileSync(path.join(ROOT, 'tsconfig.strict-batch7.json'), 'utf8'));
  const got = (raw.include || []).slice().sort();
  const want = EXPECTED.slice().sort();
  assert.deepStrictEqual(got, want, '严格批 7 清单意外变动：请同步更新 tsconfig.strict-batch7.json 与本测试');
  assert.equal(raw.extends, './tsconfig.strict-batch1.json', 'batch7 应复用 batch1 的 strict 编译选项');
  assert.equal(raw.compilerOptions && raw.compilerOptions.strict, undefined,
    'strict 开关由 extends 继承，不要在两处各写一份（会漂移）');
});

test('batch7 清单里的每个文件都真实存在，且不把整目录通配塞进来', () => {
  for (const rel of EXPECTED) {
    assert.ok(fs.existsSync(path.join(ROOT, rel)), `batch7 清单里的 ${rel} 不存在`);
    assert.ok(!rel.includes('*'), `${rel} 是通配模式：严格批次必须逐文件登记，防止悄悄扩面`);
  }
});

test('CI 与 Release 都串联了 typecheck:strict-batch7（与 batch1~batch6 同列）', () => {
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
  assert.match(action, /npm run typecheck:strict-batch5/, 'quality-checks action 缺少 batch5 类型检查步骤');
  assert.match(action, /npm run typecheck:strict-batch6/, 'quality-checks action 缺少 batch6 类型检查步骤');
  assert.match(action, /npm run typecheck:strict-batch7/, 'quality-checks action 缺少 batch7 类型检查步骤');
  const scripts = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8')).scripts;
  assert.equal(scripts['typecheck:strict-batch7'], 'tsc -p tsconfig.strict-batch7.json --noEmit');
});
