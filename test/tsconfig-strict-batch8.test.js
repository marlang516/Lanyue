'use strict';

/**
 * 防回归守卫：tsconfig.strict-batch8.json 里的文件清单只增不减（FR-F1 第八批）。
 *
 * 第八批收口 IPC 装配根（src/main/ipc/index.js）及其闭包：搜索/歌单/曲库/诊断/
 * 音源插件 IPC 接线与适配器、后台任务、Scrobble 服务与协议、会话标记、任务栏缩略图、
 * 本地曲库与封面工具、Cookie/回收站存储。清单里的文件必须在
 * `npm run typecheck:strict-batch8` 下 0 error；新增文件需同步更新清单与本测试。
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');

const EXPECTED = [
  'src/api/gatewayAccess.js',
  'src/main/ipc/diagnostics.js',
  'src/main/ipc/index.js',
  'src/main/ipc/openFiles.js',
  'src/main/ipc/playlist/infra/api.js',
  'src/main/ipc/playlist/infra/index.js',
  'src/main/ipc/playlist/infra/prefs.js',
  'src/main/ipc/scrobble.js',
  'src/main/ipc/search/domain/download.js',
  'src/main/ipc/search/infra/api.js',
  'src/main/ipc/sourcePlugins.js',
  'src/main/jobs.js',
  'src/main/scrobble/protocol.js',
  'src/main/scrobble/service.js',
  'src/main/sessionMarker.js',
  'src/main/thumbar.js',
  'src/utils/cookieStore.js',
  'src/utils/diagnosticsBundle.js',
  'src/utils/importedLibrary.js',
  'src/utils/localLibrary.js',
  'src/utils/onlineCover.js',
  'src/utils/playlistTrash.js',
];

test('tsconfig.strict-batch8.json 清单只增不减（且扩展到 batch1 的编译选项）', () => {
  const raw = JSON.parse(fs.readFileSync(path.join(ROOT, 'tsconfig.strict-batch8.json'), 'utf8'));
  const got = (raw.include || []).slice().sort();
  const want = EXPECTED.slice().sort();
  assert.deepStrictEqual(got, want, '严格批 8 清单意外变动：请同步更新 tsconfig.strict-batch8.json 与本测试');
  assert.equal(raw.extends, './tsconfig.strict-batch1.json', 'batch8 应复用 batch1 的 strict 编译选项');
  assert.equal(raw.compilerOptions && raw.compilerOptions.strict, undefined,
    'strict 开关由 extends 继承，不要在两处各写一份（会漂移）');
});

test('batch8 清单里的每个文件都真实存在，且不把整目录通配塞进来', () => {
  for (const rel of EXPECTED) {
    assert.ok(fs.existsSync(path.join(ROOT, rel)), `batch8 清单里的 ${rel} 不存在`);
    assert.ok(!rel.includes('*'), `${rel} 是通配模式：严格批次必须逐文件登记，防止悄悄扩面`);
  }
});

test('CI 与 Release 都串联了 typecheck:strict-batch8（与 batch1~batch7 同列）', () => {
  const ci = fs.readFileSync(path.join(ROOT, '.github/workflows/ci.yml'), 'utf8').replace(/\r\n/g, '\n');
  const rel = fs.readFileSync(path.join(ROOT, '.github/workflows/release.yml'), 'utf8').replace(/\r\n/g, '\n');
  const action = fs.readFileSync(path.join(ROOT, '.github', 'actions', 'quality-checks', 'action.yml'), 'utf8');
  for (const [name, wf] of [['ci.yml', ci], ['release.yml', rel]]) {
    assert.match(wf, /uses:\s*\.\/\.github\/actions\/quality-checks/, `${name} 未调用共享质量闸门 action`);
  }
  for (let i = 1; i <= 8; i++) {
    assert.match(action, new RegExp(`npm run typecheck:strict-batch${i}`), `quality-checks action 缺少 batch${i} 类型检查步骤`);
  }
  const scripts = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8')).scripts;
  assert.equal(scripts['typecheck:strict-batch8'], 'tsc -p tsconfig.strict-batch8.json --noEmit');
});
