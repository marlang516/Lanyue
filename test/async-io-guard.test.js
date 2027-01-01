/**
 * 守卫：主进程即 UI 线程 —— `src/main` / `src/utils` / `src/api` 里不许新增同步 fs 调用
 *
 * 为什么要守卫：一次 `fs.readFileSync` 卡在网络盘上，表现是整个窗口无响应，
 * 而代码 review 抓不住「这行到底在主进程的哪条路径上」。CONTRIBUTING 的「文件 IO 必须异步」
 * 以前只是一段文字，现在改成基线检查：
 *   · 新文件出现同步 fs → 红；
 *   · 已存在同步 fs 的文件里再加一种新的同步调用 → 红；
 *   · 基线里的文件被修成异步 → 红，提示把它从基线删掉（基线只许缩，不许长）。
 *
 * 基线是显式清单而不是通配：每一条都要写清「为什么这里允许同步」。
 * 注释与字符串里的 API 名不算调用（先剥注释再匹配）。
 */

'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const SCAN_DIRS = ['src/main', 'src/utils', 'src/api'];

const SYNC_FS_RE = /\b(readFileSync|writeFileSync|appendFileSync|existsSync|mkdirSync|statSync|lstatSync|readdirSync|rmSync|rmdirSync|unlinkSync|renameSync|copyFileSync|openSync|realpathSync|readlinkSync|chmodSync|accessSync|writeSync|readSync)\s*\(/g;

/**
 * 同步 fs 基线：文件 → { apis, why }。
 * 新增条目必须写理由；能做到异步的新代码一律不要进这张表。
 */
const BASELINE = {
  'src/main/crash.js': { apis: ['mkdirSync'], why: '崩溃处理器启动时建目录，循环未起且必须在写第一份 dump 前完成' },
  'src/main/createWindow.js': { apis: ['existsSync', 'realpathSync', 'statSync'], why: '启动装配阶段解析渲染入口与真实路径，早于事件循环' },
  'src/main/ipc/senderTrust.js': { apis: ['realpathSync'], why: 'IPC 发送者信任判定要求同步拿到真实路径（fail-closed）' },
  'src/main/ipc/sourcePlugins.js': { apis: ['statSync', 'readFileSync'], why: '用户音源脚本体积小且在沙箱装载前必须同步校验路径' },
  'src/main/mcp/auditStore.js': { apis: ['existsSync'], why: '审计存储初始化判存在；读写在异步路径' },
  'src/main/sessionMarker.js': { apis: ['readFileSync', 'writeFileSync', 'renameSync', 'readdirSync', 'statSync'], why: '会话标记在退出路径同步落盘，同步写反而更确定' },
  'src/main/updateMirror.js': { apis: ['readFileSync'], why: '读取打包内 app-update.yml，启动早期一次性读取' },
  'src/main/updater.js': { apis: ['existsSync'], why: '更新器判断配置存在，失败即降级，不落业务热路径' },
  'src/utils/atomicFile.js': { apis: ['writeFileSync', 'renameSync', 'unlinkSync', 'readdirSync', 'readFileSync', 'copyFileSync'], why: '原子写本身是同步原语（终态落盘 / 崩溃窗口语义耦合）' },
  'src/utils/config.js': { apis: ['readFileSync', 'writeFileSync', 'renameSync'], why: '配置单例的同步读写入口，调用点已在启动期' },
  'src/utils/cookieStore.js': { apis: ['existsSync', 'readFileSync', 'writeFileSync', 'renameSync'], why: 'Cookie 缓存小文件，读取点分散在请求前' },
  'src/utils/history.js': { apis: ['existsSync', 'renameSync'], why: '损坏历史文件隔离（重命名）与兼容期判存在；热路径已改异步' },
  'src/utils/logger.js': { apis: ['mkdirSync', 'appendFileSync'], why: '日志落盘是同步的，保证崩溃前最后几条不丢' },
  'src/utils/prefs.js': { apis: ['existsSync', 'copyFileSync'], why: '偏好损坏时同步备份损坏文件，只在异常路径' },
  'src/utils/realpathContain.js': { apis: ['readlinkSync', 'realpathSync'], why: '路径沙箱的真实路径复核是同步的安全性原语' },
  'src/api/pluginRegistry.js': { apis: ['existsSync', 'statSync', 'readdirSync'], why: '插件注册表启动时同步发现 src/api/platforms/*.js' },
};

const strip = (src) => src
  .replace(/\/\*[\s\S]*?\*\//g, '')
  .replace(/(^|[^:])\/\/.*$/gm, '$1');

function walk(dir, out = []) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const abs = path.join(dir, entry.name);
    if (entry.isDirectory()) walk(abs, out);
    else if (entry.name.endsWith('.js')) out.push(abs);
  }
  return out;
}

function collect() {
  const found = new Map();
  for (const rel of SCAN_DIRS) {
    for (const abs of walk(path.join(ROOT, rel))) {
      const src = strip(fs.readFileSync(abs, 'utf8'));
      const apis = [...new Set([...src.matchAll(SYNC_FS_RE)].map((m) => m[1]))].sort();
      if (apis.length) found.set(path.relative(ROOT, abs).split(path.sep).join('/'), apis);
    }
  }
  return found;
}

test('async-io：基线外不得出现同步 fs 调用（主进程即 UI 线程）', () => {
  const found = collect();
  const offenders = [];
  for (const [rel, apis] of found) {
    if (!BASELINE[rel]) {
      offenders.push(`${rel} → ${apis.join(', ')}（改用 src/utils/fsAsync.js）`);
      continue;
    }
    const known = new Set(BASELINE[rel].apis);
    const added = apis.filter((a) => !known.has(a));
    if (added.length) offenders.push(`${rel} 新增同步调用 → ${added.join(', ')}（基线只许缩）`);
  }
  assert.deepEqual(
    offenders,
    [],
    '主进程的同步 fs 会冻结整个窗口。把 IO 改成异步（src/utils/fsAsync.js）；'
      + '确实无法异步的，才在 BASELINE 里登记并写明理由：\n  ' + offenders.join('\n  '),
  );
});

test('async-io：基线里的同步调用必须仍然存在——修成异步后要顺手删基线', () => {
  const found = collect();
  const stale = Object.keys(BASELINE).filter((rel) => !found.has(rel));
  assert.deepEqual(
    stale,
    [],
    `这些文件已不再有同步 fs 调用，请从 BASELINE 删除（基线只许缩）：\n  ${stale.join('\n  ')}`,
  );
});

test('async-io：基线每条都写理由，且文件真实存在', () => {
  for (const [rel, meta] of Object.entries(BASELINE)) {
    assert.ok(fs.existsSync(path.join(ROOT, rel)), `基线文件不存在：${rel}`);
    assert.ok(meta.why && meta.why.length >= 8, `基线缺理由：${rel}`);
  }
});
