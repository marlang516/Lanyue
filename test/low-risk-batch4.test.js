/**
 * 批④ 低危清扫 + 中危余项（2026-09 第二轮审计 M2/M6/M11/M12 + 低危余项）
 *
 * 行为可测的进各自领域测试文件（urlGuard/bilibili/playCache）；
 * 本文件收静态结构断言 —— 锚定修复后的结构特征防回归，不证明行为。
 * 坑：doesNotMatch 断言会被修复说明注释里的字面量绊倒，注释措辞避开锚点。
 */

const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

const SRC = path.join(__dirname, '..', 'src');
const read = (...p) => fs.readFileSync(path.join(SRC, ...p), 'utf8').replace(/\r\n/g, '\n');

// ── 主进程 ──────────────────────────────────────────────────

test('checkLocal: catch 内 items 必须先验数组（非数组入参时 catch 自身二抛，IPC 整体 reject）', () => {
  const src = read('main', 'ipc', 'checkLocal.js');
  assert.match(src, /catch \(e\) \{[\s\S]{0,250}Array\.isArray\(items\)/,
    'catch 里的兜底返回本身要先防 items 非数组');
});

test('cookieStore: 写盘必须走单一原子写助手（崩溃留半截 JSON 丢全部登录态）', () => {
  const src = read('utils', 'cookieStore.js');
  assert.match(src, /atomicWriteJsonAsync\s*\(/, '经 utils/atomicFile 的异步原子写（tmp+rename）');
  assert.doesNotMatch(src, /writeFileSync|renameSync/, '运行期不得回退同步写盘');
});

test('history: 损坏重建必须处置 -shm（旧 WAL/SHM 与新库错配）', () => {
  const src = read('utils', 'history.js');
  assert.match(src, /-shm/, '重建路径要清理或一并迁移 wal/shm 伴生文件');
});

test('downloader: 跨 host 重定向必须剥 Referer/Cookie（登录态不随 302 扩散，对齐 playCache B22）', () => {
  const src = read('utils', 'downloader.js');
  assert.match(src, /function stripCrossHostHeaders\(/, '需要跨站头过滤助手');
  assert.match(src, /stripCrossHostHeaders\(extraHeaders, url, nextUrl\)/,
    '重定向递归处调用');
});

test('onlineCover: 每跳过 urlGuard、重定向有上限、body 有体积上限', () => {
  const src = read('utils', 'onlineCover.js');
  assert.match(src, /assertPublicHttpUrl/, '封面源 URL 不可信，需 SSRF 校验');
  assert.match(src, /MAX_REDIRECTS/, '重定向递归要有次数上限');
  assert.match(src, /MAX_IMAGE_BYTES/, '图片 body 要有大小上限');
});

// 这一组原来有四条钉（AI 计费的禁重试 / 历史串行化 / 取消链路，以及订阅的 platform 透传）。
// AI 音乐与订阅两个功能整体删除后：前三钉的实现（src/api/ai-music.js、src/main/ipc/ai-music.js、
// 渲染层 ai-music 视图）连同契约里的取消通道一起消失，第四钉只剩 recommendations 门面那一半
// 仍然活着（心动模式 utils/heartbeatEngine.js 还在用 platform 形参），故保留为下面这条。

test('recommendations 门面：getSingerSongs 必须接受 platform（显式指定时直达该源，不按偏好猜）', () => {
  assert.match(read('api', 'recommendations.js'),
    /async function getSingerSongs\(singerMid, limit = 30, platform = ''\)/,
    '门面要接受 platform，显式指定时直达 gateway 不再按 SOURCE_PREFERENCE 猜');
});

test('退出时必须立即落盘挂起的播放队列（防抖窗口内的变更在退出时直接丢）', () => {
  const src = read('main', 'index.js');
  assert.match(src, /flushPlayQueueNow\(\);/, 'window-all-closed 里要同步冲刷');
});

// ── 渲染层 ──────────────────────────────────────────────────
// 旧渲染层的六条静态锚（home ×2 / nameBatch / history / shortcuts / songGroups）
// 随旧渲染层整层删除一并撤下 —— 它们锚的是已不存在的源码文件。
// 渲染层现在的门禁在新层自己的测试里（test/app-renderer-contract.test.js 等）。

