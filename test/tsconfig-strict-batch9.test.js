'use strict';

/**
 * 防回归守卫：tsconfig.strict-batch9.json 里的文件清单只增不减（FR-F1 第九批）。
 *
 * 第九批收口 src/main/index.js 的完整 strict 闭包：主进程装配根（启动顺序、单实例锁、
 * 协议注册、窗口创建、托盘/快捷键/任务栏），以及它拖出来的 52 个文件（流式代理、
 * 创建窗口、托盘、下载队列、MCP、更新、云同步、曲库 IPC 与工具层）。
 * 清单里的文件必须在 `npm run typecheck:strict-batch9` 下 0 error；新增文件需同步
 * 更新清单与本测试。
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');

const EXPECTED = [
  'src/main/clipboardWatch.js',
  'src/main/createWindow.js',
  'src/main/downloadQueue.js',
  'src/main/downloadQueue/events.js',
  'src/main/downloadQueue/persist.js',
  'src/main/globalShortcuts.js',
  'src/main/index.js',
  'src/main/ipc/checkLocal.js',
  'src/main/ipc/cloudSync.js',
  'src/main/ipc/cookie.js',
  'src/main/ipc/download.js',
  'src/main/ipc/download/exportPlaylist.js',
  'src/main/ipc/download/stream.js',
  'src/main/ipc/downloadTemplates.js',
  'src/main/ipc/history.js',
  'src/main/ipc/library.js',
  'src/main/ipc/library/domain/dupScan.js',
  'src/main/ipc/library/domain/files.js',
  'src/main/ipc/library/domain/lyrics.js',
  'src/main/ipc/library/domain/metadata.js',
  'src/main/ipc/library/domain/scan.js',
  'src/main/ipc/library/dupScan.js',
  'src/main/ipc/library/files.js',
  'src/main/ipc/library/lyrics.js',
  'src/main/ipc/library/metadata.js',
  'src/main/ipc/library/sandbox.js',
  'src/main/ipc/library/scan.js',
  'src/main/ipc/mcp.js',
  'src/main/ipc/playlist.js',
  'src/main/ipc/search.js',
  'src/main/libraryWatcher.js',
  'src/main/loginWindow.js',
  'src/main/mcp/agentBridge.js',
  'src/main/mcp/auditSink.js',
  'src/main/mcp/mcpServer.js',
  'src/main/mcp/tools.js',
  'src/main/playQueue.js',
  'src/main/qualityPolicyFacts.js',
  'src/main/streamProtocol.js',
  'src/main/streamRefresh.js',
  'src/main/streamRegistry.js',
  'src/main/tombstoneStore.js',
  'src/main/tray.js',
  'src/main/updateMirror.js',
  'src/main/updater.js',
  'src/utils/cloudSyncCore.js',
  'src/utils/fileRelink.js',
  'src/utils/onlineLrc.js',
  'src/utils/qualityPolicy.js',
  'src/utils/reconcileRenames.js',
  'src/utils/syncMerge.js',
  'src/utils/syncTombstones.js',
  'src/utils/webdav.js',
];

test('tsconfig.strict-batch9.json 清单只增不减（且扩展到 batch1 的编译选项）', () => {
  const raw = JSON.parse(fs.readFileSync(path.join(ROOT, 'tsconfig.strict-batch9.json'), 'utf8'));
  const got = (raw.include || []).slice().sort();
  const want = EXPECTED.slice().sort();
  assert.deepStrictEqual(got, want, '严格批 9 清单意外变动：请同步更新 tsconfig.strict-batch9.json 与本测试');
  assert.equal(raw.extends, './tsconfig.strict-batch1.json', 'batch9 应复用 batch1 的 strict 编译选项');
  assert.equal(raw.compilerOptions && raw.compilerOptions.strict, undefined,
    'strict 开关由 extends 继承，不要在两处各写一份（会漂移）');
});

test('batch9 清单里的每个文件都真实存在，且不把整目录通配塞进来', () => {
  for (const rel of EXPECTED) {
    assert.ok(fs.existsSync(path.join(ROOT, rel)), `batch9 清单里的 ${rel} 不存在`);
    assert.ok(!rel.includes('*'), `${rel} 是通配模式：严格批次必须逐文件登记，防止悄悄扩面`);
  }
});

test('CI 与 Release 都串联了 typecheck:strict-batch9（与 batch1~batch8 同列）', () => {
  const ci = fs.readFileSync(path.join(ROOT, '.github/workflows/ci.yml'), 'utf8').replace(/\r\n/g, '\n');
  const rel = fs.readFileSync(path.join(ROOT, '.github/workflows/release.yml'), 'utf8').replace(/\r\n/g, '\n');
  const action = fs.readFileSync(path.join(ROOT, '.github', 'actions', 'quality-checks', 'action.yml'), 'utf8');
  for (const [name, wf] of [['ci.yml', ci], ['release.yml', rel]]) {
    assert.match(wf, /uses:\s*\.\/\.github\/actions\/quality-checks/, `${name} 未调用共享质量闸门 action`);
  }
  for (let i = 1; i <= 9; i++) {
    assert.match(action, new RegExp(`npm run typecheck:strict-batch${i}`), `quality-checks action 缺少 batch${i} 类型检查步骤`);
  }
  const scripts = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8')).scripts;
  assert.equal(scripts['typecheck:strict-batch9'], 'tsc -p tsconfig.strict-batch9.json --noEmit');
});
