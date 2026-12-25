/**
 * FR-E2 接线与隐私守卫：
 *   · 崩溃转储只落本机，submitURL 必须为空、uploadToServer 必须 false，且不得出现远端地址；
 *   · 会话标记接入主进程启动与正常退出，诊断包读取崩溃摘要；
 *   · sourcemap 只作私有 artifact（30 天），Release 资产与 asar 都不含 .map；
 *   · SECURITY.md 支持窗口已收窄为「最新稳定版 + 最近补丁线」。
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');

test('crash.js：本地转储硬约束（空 submitURL + uploadToServer:false + 无远端地址）', () => {
  const src = read('src/main/crash.js');
  assert.match(src, /submitURL:\s*''/, 'submitURL 必须为空字符串');
  assert.match(src, /uploadToServer:\s*false/, 'uploadToServer 必须为 false');
  const startBlock = src.slice(src.indexOf('crashReporter.start('), src.indexOf('});', src.indexOf('crashReporter.start(')));
  assert.doesNotMatch(startBlock, /https?:\/\//, 'crashReporter.start 参数里不得出现任何远端 URL');
  assert.match(src, /setPath\('crashDumps'/, '转储目录必须显式指向 userData 下');
});

test('主进程：启动时读会话标记、正常退出时写 clean-exit', () => {
  const src = read('src/main/index.js');
  assert.match(src, /sessionMarker\.beginSession\(/, '启动时必须读/写会话标记');
  assert.match(src, /sessionMarker\.markCleanExit\(/, 'will-quit 时必须写正常退出标记');
  assert.match(src, /unexpectedExits/, '非预期退出计数必须进入日志');
  assert.match(src, /isPersistableDir/, 'userData 异常时必须拒写会话标记（防污染仓库）');
  const willQuit = src.slice(src.indexOf("app.on('will-quit'"));
  assert.match(willQuit, /markCleanExit/, 'markCleanExit 必须落在 will-quit（before-quit 可能被取消）');
});

test('诊断包：崩溃摘要经端口注入并写入文本', () => {
  const bundle = read('src/utils/diagnosticsBundle.js');
  assert.match(bundle, /崩溃与异常退出/, '诊断包必须有崩溃摘要段');
  assert.match(bundle, /crashInfo/, '必须消费 crashInfo 输入');
  assert.match(bundle, /getCrashInfo/, '导出编排必须调用 getCrashInfo 端口');
  const ipc = read('src/main/ipc/diagnostics.js');
  assert.match(ipc, /getCrashInfo/, 'diagnostics IPC 必须注册 getCrashInfo');
  const idx = read('src/main/ipc/index.js');
  assert.match(idx, /sessionMarker\.readSummary/, '摘要必须来自 sessionMarker');
  assert.match(idx, /listCrashDumps/, '摘要必须列出转储文件');
  // 摘要只给文件名，不给绝对路径
  assert.doesNotMatch(idx, /dumps:\s*.*fullPath|absolutePath/, '不得把绝对路径交给渲染层');
});

test('sourcemap：私有 artifact 30 天，Release 资产与 asar 均不含 .map', () => {
  const rel = read('.github/workflows/release.yml');
  assert.match(rel, /LANYUE_SOURCEMAP:\s*'1'/, '发版构建必须显式开启 sourcemap');
  assert.match(rel, /name:\s*sourcemaps-\$\{\{ github\.sha \}\}/, 'sourcemap 必须作为独立 artifact 上传');
  const smSeg = rel.slice(rel.indexOf('sourcemaps-${{ github.sha }}'), rel.indexOf('sourcemaps-${{ github.sha }}') + 400);
  assert.match(smSeg, /retention-days:\s*30/, 'sourcemap artifact 保留 30 天');
  // Release 资产白名单不得包含 .map
  const assetsSeg = rel.slice(rel.indexOf('name: release-assets-'), rel.indexOf('name: release-assets-') + 500);
  assert.doesNotMatch(assetsSeg, /\*\.map/, 'Release 资产不得包含 sourcemap');
  assert.match(read('build/config.cjs'), /'!\*\*\/\*\.map'/, 'asar 打包必须排除 .map');
  assert.match(read('scripts/collect-sourcemaps.cjs'), /\.artifacts/, 'sourcemap 收集目录必须是私有产物目录');
});

test('SECURITY.md：支持窗口收窄为最新稳定版 + 最近一个补丁线', () => {
  const src = read('SECURITY.md');
  assert.match(src, /最新正式稳定版及同一补丁线/, '支持表必须收敛到最新稳定版与补丁线');
  assert.doesNotMatch(src, /1\.0\.36 及以后 \| ✅/, '旧的全量支持口径必须移除');
  assert.match(src, /不上传任何服务器/, '必须写明崩溃转储不上传');
});
