/**
 * 渲染层平台 id 字面量清单守卫。
 *
 * 平台清单只存在于 src/api/platforms/* manifest，经 get-platforms 下发；
 * 渲染层里一旦又出现「netease / qq / bilibili / …」的并列清单（分区表、
 * referer 表、平台下拉），新增平台就又得改渲染层。判据只看「同一文件里
 * 出现 ≥3 个不同平台 id 的字面量」，不钉具体结构或文件名，所以换一种
 * 写法照抄清单同样会红。
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const RENDERER = path.join(ROOT, 'src/renderer/app');
const PLATFORM_IDS = ['netease', 'qq', 'bilibili', 'kugou', 'kuwo', 'migu', 'fivesing', 'soda'];
const CODE_EXT = new Set(['.ts', '.vue', '.js', '.mjs']);
// 同一文件出现这么多个不同平台 id 的字面量，就认为是一份手抄清单
const THRESHOLD = 3;

// 唯一豁免：平台品牌名兜底表。显示名要保持既有用户可见文案不漂移，
// 新平台的显示名由 get-platforms 的 name 补充。
const ALLOWED = new Map([
  ['src/renderer/app/core/format.ts', '平台品牌名兜底表（保持既有显示名；新增平台由 get-platforms 补充）'],
]);

const skipDirs = new Set(['node_modules', 'dist', '.preview']);

function walk(dir, out) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (skipDirs.has(entry.name)) continue;
    const abs = path.join(dir, entry.name);
    const rel = path.relative(ROOT, abs).split(path.sep).join('/');
    if (entry.isDirectory()) {
      walk(abs, out);
    } else if (CODE_EXT.has(path.extname(entry.name))) {
      out.push(rel);
    }
  }
}

function stripComments(line) {
  // 去掉行内注释；平台 id 字面量不会出现在 URL 的 // 之后
  const idx = line.indexOf('//');
  if (idx === -1) return line;
  return line.slice(0, idx);
}

function platformIdsIn(rel) {
  const text = fs.readFileSync(path.join(ROOT, rel), 'utf8')
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/<!--[\s\S]*?-->/g, '');
  const found = new Set();
  for (const raw of text.split(/\r?\n/)) {
    const line = stripComments(raw);
    for (const id of PLATFORM_IDS) {
      // 带引号的字面量，或对象里的裸键（{ netease: … }）
      const quoted = new RegExp(`['"\`]${id}['"\`]`);
      const asKey = new RegExp(`(?:^|[{,\\s])${id}\\s*:`);
      if (quoted.test(line) || asKey.test(line)) found.add(id);
    }
  }
  return found;
}

test('扫描面覆盖渲染层视图与 store', () => {
  const files = [];
  walk(RENDERER, files);
  assert.ok(files.length >= 40, `渲染层文件只剩 ${files.length} 个，扫描目录可能配错`);
  assert.ok(files.some((f) => f.includes('/views/')), '视图文件未被扫到');
  assert.ok(files.some((f) => f.includes('/stores/')), 'store 文件未被扫到');
});

test('判据自检：并列清单会被判定命中', () => {
  const sample = "const xs = ['netease', 'qq', 'bilibili', 'kugou'];";
  const hit = new Set(PLATFORM_IDS.filter((id) => sample.includes(`'${id}'`)));
  assert.ok(hit.size >= THRESHOLD);
});

test('渲染层不出现平台 id 字面量清单', () => {
  const files = [];
  walk(RENDERER, files);
  const offenders = [];
  for (const rel of files) {
    if (ALLOWED.has(rel)) continue;
    const ids = [...platformIdsIn(rel)];
    if (ids.length >= THRESHOLD) offenders.push(`${rel} (${ids.join(', ')})`);
  }
  assert.deepEqual(offenders, [],
    '渲染层出现平台 id 字面量清单（应从 get-platforms 下发）：\n  ' + offenders.join('\n  '));
});

test('豁免项仍然存在且确实带品牌名表（防豁免空转）', () => {
  for (const rel of ALLOWED.keys()) {
    assert.ok(fs.existsSync(path.join(ROOT, rel)), `豁免文件不存在：${rel}`);
    assert.ok(platformIdsIn(rel).size >= THRESHOLD, `豁免项已不再需要：${rel}`);
  }
});
