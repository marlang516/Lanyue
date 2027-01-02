'use strict';

/**
 * 防回归守卫：tsconfig.strict-batch3.json 里的文件清单只增不减（FR-F1 第三批）。
 *
 * 第三批覆盖「API 服务与插件校验 / 主进程 IPC 域编排与工具 / 下载与本地库
 * 低错文件」共 33 个。未纳入第三批的 10 个 ≤5 错文件（如 ipc/download.js、
 * ipc/library.js）是因为它们的传递依赖（gateway.js / downloader.js 等）本身
 * 仍有 75+ 个 strict 错误，留待后续批次。清单里的文件必须在
 * `npm run typecheck:strict-batch3` 下 0 error；新增文件需同步更新清单与本测试。
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');

const EXPECTED = [
  'src/api/services/aggregateSearch.js',
  'src/api/services/searchJson.js',
  'src/api/sourcePlugins/lxCatalog.js',
  'src/api/sourcePlugins/validator.js',
  'src/main/appMenu.js',
  'src/main/approvedDirs.js',
  'src/main/crash.js',
  'src/main/downloadQueue/ports.js',
  'src/main/importAudioFiles.js',
  'src/main/ipc/heartbeat.js',
  'src/main/ipc/rendererLog.js',
  'src/main/ipc/search/domain/album.js',
  'src/main/ipc/search/domain/home.js',
  'src/main/ipc/search/domain/link.js',
  'src/main/ipc/search/domain/lyrics.js',
  'src/main/ipc/search/domain/platform.js',
  'src/main/ipc/search/domain/playlist.js',
  'src/main/ipc/search/domain/searchOrchestrator.js',
  'src/main/ipc/search/domain/singer.js',
  'src/main/ipc/search/infra/logger.js',
  'src/main/mcp/connectSnippet.js',
  'src/main/permissions.js',
  'src/main/updateChannel.js',
  'src/main/updateError.js',
  'src/utils/audioProbe.js',
  'src/utils/cookie.js',
  'src/utils/deadRefs.js',
  'src/utils/dupScan.js',
  'src/utils/ffmpegLocator.js',
  'src/utils/fsAsync.js',
  'src/utils/linkParser.js',
  'src/utils/rejectionGuard.js',
  'src/utils/retry.js',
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

test('CI 与 Release 都串联了 typecheck:strict-batch3（与 batch1/batch2 同列）', () => {
  const ci = fs.readFileSync(path.join(ROOT, '.github/workflows/ci.yml'), 'utf8').replace(/\r\n/g, '\n');
  const rel = fs.readFileSync(path.join(ROOT, '.github/workflows/release.yml'), 'utf8').replace(/\r\n/g, '\n');
  const action = fs.readFileSync(path.join(ROOT, '.github', 'actions', 'quality-checks', 'action.yml'), 'utf8');
  for (const [name, wf] of [['ci.yml', ci], ['release.yml', rel]]) {
    assert.match(wf, /uses:\s*\.\/\.github\/actions\/quality-checks/, `${name} 未调用共享质量闸门 action`);
  }
  assert.match(action, /npm run typecheck:strict-batch1/, 'quality-checks action 缺少 batch1 类型检查步骤');
  assert.match(action, /npm run typecheck:strict-batch2/, 'quality-checks action 缺少 batch2 类型检查步骤');
  assert.match(action, /npm run typecheck:strict-batch3/, 'quality-checks action 缺少 batch3 类型检查步骤');
  const scripts = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8')).scripts;
  assert.equal(scripts['typecheck:strict-batch3'], 'tsc -p tsconfig.strict-batch3.json --noEmit');
});
