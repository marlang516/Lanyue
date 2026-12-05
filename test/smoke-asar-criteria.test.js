/**
 * 守护：打包冒烟门禁（scripts/smoke-asar.js）第 8a 项的判据本身
 *
 * 来龙去脉（实测，非推测）：`npm run smoke:asar` 从c664fdf 起恒红（11/12），
 * 而它是 `npm run verify` 的最后一环 —— 一个天天红的门禁等于没有门禁，
 * 更要紧的是它会训练人"跳过这条看下一条"，那正是假绿进来的通道。两个成因：
 *
 *   成因①「ESM-only 导出无人 import」这一支把消费方**只**数渲染层别的模块：
 *     `exportedNamesOf(eq.js)` 得到 12 个导出（11 函数 + PRESET_CUSTOM），减掉 player.js 桥接的 7 个 ⇒ 5 个
 * ESM-only，其中 `matchPresetName`（为"高亮由曲线现推"而导出，
 *     实际调用点在 eq.js 内部 + node 测试）在别的渲染模块里一次都没出现 ⇒ 判成孤儿。
 *     可它不是死码：模块内部真在用，压缩器绝不会丢它。判据错在把"跨模块 import"
 *     当成"有人用"的唯一形态。189 的幽灵键口径是「哪都没人读」才算死 —— 同一把尺。
 *
 *   成因②bundle 内容锚读的是 `release/win-unpacked/resources/app.asar`（本机 = 9/18 10:36 的旧包），
 *     而 `npm run verify` 里 `npm run build` 刚把 dist/ 重产出来 ——
 *     这条红说的是"包是旧的"，不是"逻辑被 tree-shake 掉了"，两件事被混成一条断言。
 *
 * 旧渲染层整层删除后（2026-12-04），上面两支的**输入**都没了：
 *   · 成因①的锚串来自 `src/renderer/js/player/eq.js`，该文件已随旧层删除；
 *   · 成因②的 bundle 内容锚读的是旧层产物（dist/renderer-legacy），旧层产物也不再存在。
 * 判据失去了输入就该一起下线 —— 留着只会对着不存在的源文件天天假红。
 * 现在脚本里保留的是**成员存在性**判定（入口 / bundle / css / 图标字节 / 平台模块 /
 * 关键拷贝路径），那才是"用户拿到的那个 exe"专属的事实。
 *
 * 与 191 同律：**扫描器/判据必须自带自测**，没有自测的巡扫等于运气。
 * 判据模块 scripts/smoke-checks.cjs 已随之删除 —— 它那一批判据（导出面推导 /
 * tree-shake 锚 / 陈旧度）的输入全是旧层的文件与旧层产物，判据失去输入就一起
 * 下线。现在判据只有 scripts/smoke-asar.js 这一家，本文件按**源码形状**盯它
 * （判据与被测物同文件，才测得到）。
 */

'use strict';

const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

const REPO = path.join(__dirname, '..');

/** 并发线会把整文件改成 CRLF，源码形状钉必须先归一（372d675 起的本仓惯例） */
function read(rel) {
  return fs.readFileSync(path.join(REPO, rel), 'utf8').replace(/\r\n/g, '\n');
}
const countOf = (hay, needle) => hay.split(needle).length - 1;

// ── 真仓回归钉：旧层的两支随旧层整层删除一起下线 ──────────
// 原来这两支读的是 src/renderer/js/player/eq.js 与 src/renderer/js/player.js，
// 那是旧渲染层的文件，随旧层整层删除一并消失。判据的**输入**没了，
// 继续留着只会对着不存在的源文件天天假红 —— 所以这里删的是回归钉，不是判据本身。
// 新层对应门禁在 test/app-renderer-contract.test.js（结构）与 test/smoke-asar-criteria.test.js
// 下面的单产物判定（成员存在性）。

// ── 接线钉：判据只有一家 ─────────────────────────────────
test('旧层内容锚判据随旧层删除下线，脚本不再引用共享判据模块', () => {
  const script = read('scripts/smoke-asar.js');
  // 导出面推导 / tree-shake 锚 / 陈旧度这批判据，输入全是旧层的文件与旧层产物。
  // 旧层整层删除后输入没了，它们已从脚本里撤掉 —— 留着只会对着不存在的源天天假红。
  assert.doesNotMatch(script, /require\('\.\/smoke-checks\.cjs'\)/,
    '脚本不再引用共享判据模块');
  for (const fn of ['exportedNamesOf', 'stripJsComments', 'internalUsesOf',
    'unownedEsmExports', 'isPackageStale', 'pickBundleSource']) {
    assert.equal(countOf(script, `function ${fn}(`), 0,
      `${fn} 是旧层内容锚的判据，随旧层删除一起下线，不许留在脚本里`);
  }
});

test('剩下的判据实现只有一家（不许出现第二个出处）', () => {
  const script = read('scripts/smoke-asar.js');
  for (const fn of ['check', 'locateAsar', 'read', 'readBuffer', 'readDist', 'listAssets']) {
    assert.equal(countOf(script, `function ${fn}(`), 1,
      `${fn} 的实现只能有一处，脚本里再写一份就是第二个家`);
  }
});

test('包内 bundle 不做内容判定（内容锚随旧层下线，只判成员存在性）', () => {
  const script = read('scripts/smoke-asar.js');
  // 旧写法「bundle 硬读 asar 再判内容」在旧层下正是 9/18 旧包天天假红的成因。
  // 旧层删除后内容锚整段下线，脚本里不得再留半套 bundle 内容判定。
  assert.doesNotMatch(script, /const bundle =/, '不得再硬读 bundle 做内容判定');
  assert.doesNotMatch(script, /LEGACY_BUNDLE_RE|renderer-legacy/,
    '旧层产物路径不得再出现在冒烟脚本里');
  assert.doesNotMatch(script, /function walkFiles\(|function listJs\(/,
    '陈旧度枚举随内容锚一起下线，不许留半套');
  // 成员存在性仍要判：入口与 bundle/css 在不在包内
  assert.match(script, /NEW_DIR/, '新层产物目录必须被定位');
});

test('门禁工具不许拖进第三方依赖（scripts/ 不在 check:dead-deps 的扫描面里）', () => {
  const mod = read('scripts/smoke-asar.js');
  const reqs = [...mod.matchAll(/require\(['"]([^'"]+)['"]\)/g)].map((m) => m[1]);
  // @electron/asar 是唯一例外：读 .asar 包体是本脚本的全部目的。它由 electron-builder
  // 传递依赖带进来（本仓未直接声明），这一点留给阶段 4 的依赖现代化处理。
  const allowed = new Set(['fs', 'path', '@electron/asar']);
  assert.deepEqual(reqs.filter((r) => !allowed.has(r)), [],
    'smoke-asar.js 只准用 node 内建模块与 @electron/asar');
});

// ── 单产物门禁：旧层删除后只剩新层一个入口 ──────────────────
test('冒烟门禁判单产物：只剩新层 dist/renderer', () => {
  const script = read('scripts/smoke-asar.js');

  // 新层：Vue 产物没有 refreshPlayerState / EQ 这些东西，唯一可靠的锚是挂载点与构建产物
  assert.match(script, /id="lanyue-app"/,
    '新层入口的挂载点必须被断言（旧判据读 sourceSelect，在 Vue 层永远假红）');
  assert.ok(script.includes('listAssets(NEW_DIR, /^index-.*\\.js$/)'),
    '新层 bundle 产物（assets/index-*.js）必须被断言');
  assert.ok(script.includes('listAssets(NEW_DIR, /^index-.*\\.css$/)'),
    '新层样式产物（assets/index-*.css）也要判：Vue SFC 的样式同样可能漏产出');

  // 旧层整层删除：冒烟脚本里不得再有任何旧层产物路径或旧层契约字样
  assert.ok(!script.includes("const LEGACY_DIR = 'dist/renderer-legacy'"),
    '旧层产物目录不得再出现在冒烟脚本里');
  assert.ok(!script.includes('LEGACY_DIR'), '旧层回退入口不得再被断言（缺目录走显式失败分支）');
  assert.ok(!script.includes('sourceSelect'), '旧层的 v3 契约字样不得再出现');
  assert.ok(!script.includes('LY_RENDERER_DIR'), '旧层回退开关已随旧层删除消失');

  // 内容锚（refreshPlayerState / EQ / player-sync）随旧层一起下线：
  // 冒烟脚本里不得再留任何旧层 bundle 的判定路径。
  assert.ok(!/renderer-legacy/.test(script), '旧层 bundle 的判定路径不得再出现');
});

test('打包配置不得再带旧层回退产物（否则白打一份没人加载的目录）', () => {
  const cfg = read('build/config.cjs');
  assert.ok(!/'dist\/renderer-legacy/.test(cfg),
    '旧层产物已删除，打包配置里不该再留 renderer-legacy 条目');
});

test('vite.app.config.mjs 的构建目标注释与 outDir 一致', () => {
  const cfg = read('vite.app.config.mjs');
  assert.ok(!/renderer-v2/.test(cfg), 'dist/renderer-v2 是过期路径，注释必须与 outDir 同步');
  assert.ok(!/renderer-legacy/.test(cfg), '旧层构建目录已不存在，注释不得再提它');
  assert.match(cfg, /dist\/renderer/, '注释里要说明新层构建到 dist/renderer（主进程唯一入口）');
});
