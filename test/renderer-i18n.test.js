/**
 * 新渲染层的 i18n 纪律 —— 「切到 English，界面真的变英文」这条验收项的守卫
 *
 * 背景（实测，不是推测）：旧渲染层整层删除后，新层带着一套完整的 i18n 机制
 * （core/i18n.ts + core/lang/{zh,en}.json）上线，但——
 *   · 语言包有 641 个键，新层**只调用了 32 个**，其余 609 个是旧层留下的死条目；
 *   · 新层 43 个文件里还有 **631 行硬编码中文**，切语言时它们纹丝不动。
 * 结果就是：设置里选 English，界面大半还是中文。这不是"翻译没做完"，
 * 是**接线根本没接** —— 词条齐了，调用点没接上。
 *
 * 本文件把两件事钉死：
 *   1. 语言包 ↔ 调用点**双向**一一对应：调用了却没有词条 ⇒ 界面上漏出 key 本身；
 *      登记了却没人调用 ⇒ 又一个看着像活的、其实没人读的幽灵键。
 *   2. 新层代码里**不得残留用户可见的硬编码中文**：中文要么在语言包里，
 *      要么在下面的豁免清单里（豁免必须写明理由，否则就是给偷懒开后门）。
 *
 * 与 test/toast-i18n.test.js 的分工：那条守的是**语言包自身的形状**
 * （两侧键集合一致 / 占位符一致 / en 不含中文 / 词条非空），与哪一层无关；
 * 这条守的是**新层有没有真的在用**这套机制。
 */
'use strict';

const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const APP = path.join(ROOT, 'src', 'renderer', 'app');
const LANG_DIR = path.join(APP, 'core', 'lang');
const zh = JSON.parse(fs.readFileSync(path.join(LANG_DIR, 'zh.json'), 'utf8'));
const en = JSON.parse(fs.readFileSync(path.join(LANG_DIR, 'en.json'), 'utf8'));

/** 语言包本身不参与"硬编码中文"扫描（它当然全是中文） */
const LANG_FILES = new Set([
  'core/lang/zh.json',
  'core/lang/zh-Hant.json',
  'core/lang/en.json',
]);

function walk(dir, out = []) {
  for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
    const rel = path.posix.join(path.relative(ROOT, dir).replace(/\\/g, '/'), ent.name);
    if (ent.isDirectory()) walk(path.join(dir, ent.name), out);
    else out.push(rel);
  }
  return out;
}

const APP_FILES = walk(APP).filter((rel) => /\.(vue|ts|js)$/.test(rel));

/** 注释里的中文不算界面文案 */
function stripComments(src) {
  return src
    // HTML 注释（.vue 模板里的 <!-- -->）：同样不是界面文案。
    // 这条不是开后门 —— HTML 注释本来就不会渲染到界面上，
    // 不剥掉的话，源码里一段说明性中文就会把守卫顶红。
    .replace(/<!--[\s\S]*?-->/g, (m) => m.replace(/[^\n]/g, ' '))
    .replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, ' '))
    .replace(/(^|[^:])\/\/[^\n]*/g, (m, p1) => p1 + ' '.repeat(m.length - p1.length));
}

/**
 * 硬编码中文的豁免清单：每一条都写明为什么它可以留在代码里。
 *
 * 口径：**豁免的是整行**，所以豁免片段必须足够具体（通常是一整句），
 * 写宽了会给偷懒开后门 —— 「网易云音乐」这种词一旦进了清单，
 * 任何含它的中文句子都会被放过。
 */
const CN_EXEMPT = [
  // 语言名用母语写是惯例（"简体中文" / "English" 本身不是界面文案）
  { file: 'core/i18n.ts', why: '语言选择器显示母语名，不是界面文案' },
  // 主进程侧的错误诊断串，只进 console / 抛错，不进界面
  { file: 'core/bridge.ts', why: 'preload 未注入是启动期故障诊断，只抛错给开发者' },
  { file: 'core/wire.ts', why: '同上；另含上游传下来的中文兜底句（非本项目文案）' },
  { file: 'core/audioPool.ts', why: '内部不变量（音频池必须有元素），只抛错给开发者' },
  { file: 'core/crossfade.ts', why: '内部状态名与调试日志，不进界面' },
  {
    file: 'core/playerSourceBadge.ts',
    why: '错误码 → 词条键的映射表，以及上游中文兜底句的对照表（句子取自语言包，取不到才用表里的中文兜底）',
  },
  { file: 'core/lyricMotion.js', why: '歌词占位单字（不是词条）' },
  { file: 'core/radioPresets.ts', why: '预设搜索词是发给音乐平台的检索词（数据），界面显示名走 radio.preset.* 词条' },
];

/** 整文件豁免（文件里所有中文都在上面写明的范围内） */
const CN_EXEMPT_FILES = new Set(CN_EXEMPT.map((e) => e.file));

/**
 * 行内豁免：只放过命中 pattern 的那些行。
 *
 * 为什么要有这一级：文件级豁免是「这个文件里的中文都不是界面文案」，
 * 粒度太粗时它会把**同一文件里真正的界面文案**一起放过 ——
 * 那就是给偷懒开后门。行内豁免把口子收到具体几行，
 * 每一行都写明为什么它可以留在代码里。
 */
const CN_EXEMPT_LINES = [
  {
    file: 'core/format.ts',
    pattern: /^\s*(netease|qq|kugou|kuwo|migu|bilibili|soda):\s*'/,
    why: '平台品牌名（网易云 / QQ 音乐 / 酷狗 / 酷我 / 咪咕 / B 站 / 汽水）：品牌名不随界面语言变；test/player-source-badge.test.js 逐字断言这些字面量',
  },
  {
    file: 'components/data/DiscoverRankList.vue',
    pattern: /'乐'/,
    why: '头像首字兜底：没有歌名/歌手时用一个字（单字符占位，不是词条）',
  },
  {
    file: 'components/shell/NavRail.vue',
    pattern: /class="mark"/,
    why: '应用标志：单字「揽」+ 应用名「揽乐」是品牌名，不随界面语言变',
  },
  {
    file: 'views/SettingsView.vue',
    pattern: /class="logo"/,
    why: '关于页的应用标志单字（同 NavRail）',
  },
];

// ── 1. 语言包 ↔ 调用点双向对账 ────────────────────────────

/** 键常量表：名字 → 字面量值。只收含大写字母的标识符，避开 cfg/key 这类局部变量。 */
function constTable(sources) {
  const consts = new Map();
  for (const { src } of sources) {
    for (const m of src.matchAll(/(?:export\s+)?const\s+([A-Za-z0-9_]*[A-Z][A-Za-z0-9_]*)\s*=\s*'([A-Za-z0-9_]+)'/g)) {
      if (!consts.has(m[1])) consts.set(m[1], m[2]);
    }
  }
  return consts;
}

/** 发现页分区的标题键声明在平台 manifest 里，渲染层按 titleKey 现取。 */
const PLATFORM_FILES = fs.readdirSync(path.join(ROOT, 'src', 'api', 'platforms'))
  .filter((name) => name.endsWith('.js') && name !== 'index.js')
  .map((name) => `src/api/platforms/${name}`);

const SOURCES = [...APP_FILES, ...PLATFORM_FILES].map((rel) => ({
  rel,
  src: stripComments(fs.readFileSync(path.join(ROOT, rel), 'utf8')),
}));
const CONSTS = constTable(SOURCES);

/**
 * 新层真正用到的词条。
 *
 * 口径：**语言包的键只要以字面量形式出现在新层源码里，就算被用到**。
 * 为什么不只扫 t('x') 调用点：键也可能经由常量、注册表、映射表被引用
 * （例如发现页的分区标题表里存的就是键名），只扫调用点会把它们全判成死条目。
 * 键在哪儿不重要 —— 只要代码里引用过，这个词条就是活的。
 *
 * 注释已在 SOURCES 构造时剥掉，所以「只在注释里提过」不算引用。
 */
function usedKeys() {
  const used = new Map();
  const packKeys = Object.keys(zh);
  for (const { rel, src } of SOURCES) {
    for (const k of packKeys) {
      if (used.has(k)) continue;
      const esc = k.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      if (new RegExp("['\"]" + esc + "['\"]").test(src)) used.set(k, rel);
    }
  }
  return used;
}

/** t() 调用点直接写出来的键（这一侧必须全部在语言包里，否则界面漏出 key 本身） */
function literalCallKeys() {
  const keys = new Map();
  const add = (k, rel) => { if (!keys.has(k)) keys.set(k, rel); };
  for (const { rel, src } of SOURCES) {
    for (const m of src.matchAll(/\bt\(\s*'([A-Za-z0-9_.]+)'/g)) add(m[1], rel);
    for (const m of src.matchAll(/\bt\(\s*"([A-Za-z0-9_.]+)"/g)) add(m[1], rel);
    for (const m of src.matchAll(/\bt\(\s*([A-Za-z_$][A-Za-z0-9_$]*)/g)) {
      const v = CONSTS.get(m[1]);
      if (v) add(v, rel);
    }
  }
  return keys;
}

test('新层取过的每个键都在语言包里（缺一个就在界面上漏出 key 本身）', () => {
  const used = literalCallKeys();
  const missing = [...used.keys()].filter((k) => !(k in zh)).sort();
  assert.deepEqual(missing, [],
    '这些键被界面取了却不在语言包里，界面上会原样显示 key：\n  ' + missing.join('\n  '));
});

test('语言包里没有死条目（登记了却没人调用 = 看着像活的、其实没人读）', () => {
  const used = usedKeys();
  const dead = Object.keys(zh).filter((k) => !used.has(k)).sort();
  assert.deepEqual(dead, [],
    '这些词条没有任何调用点 —— 要么接上调用，要么从语言包里删掉：\n  ' + dead.join('\n  '));
});

test('占位符两侧一致（{n} 只在一侧 = 界面原样显示 {n}）', () => {
  const ph = (s) => [...String(s).matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort().join(',');
  const bad = [];
  for (const k of Object.keys(zh)) {
    if (typeof zh[k] !== 'string' || typeof en[k] !== 'string') continue;
    if (ph(zh[k]) !== ph(en[k])) bad.push(k + '  zh{' + ph(zh[k]) + '}  en{' + ph(en[k]) + '}');
  }
  assert.deepEqual(bad, [], '占位符两侧不一致：\n  ' + bad.join('\n  '));
});

// ── 2. 新层不得残留用户可见的硬编码中文 ────────────────────

/** 去掉注释、去掉 <style> 段（CSS 里的中文是注释或 content，属豁免范围外） */
function userFacingSource(rel, src) {
  let s = stripComments(src);
  if (rel.endsWith('.vue')) {
    // <style> 段整体不算界面文案
    s = s.replace(/<style[\s\S]*?<\/style>/g, (m) => m.replace(/[^\n]/g, ' '));
  }
  return s;
}

test('新层不得残留用户可见的硬编码中文（中文要么在语言包里，要么在豁免清单里）', () => {
  const hits = [];
  for (const rel of APP_FILES) {
    if (LANG_FILES.has(path.posix.relative('src/renderer/app', rel))) continue;
    const appRel = path.posix.relative('src/renderer/app', rel);
    if (CN_EXEMPT_FILES.has(appRel)) continue;
    const src = userFacingSource(rel, fs.readFileSync(path.join(ROOT, rel), 'utf8'));
    const lines = src.split('\n');
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];
      if (!/[\u4e00-\u9fff]/.test(line)) continue;
      // 内部诊断：抛给开发者的错误信息 / 调试输出，不进界面
      if (/throw\s+new\s+Error|console\./.test(line)) continue;
      // 行内豁免（品牌名等）：只放过 pattern 命中的那几行
      if (CN_EXEMPT_LINES.some((e) => e.file === appRel && e.pattern.test(line))) continue;
      hits.push(rel + ':' + (i + 1) + '  ' + line.trim().slice(0, 120));
    }
  }
  assert.deepEqual(hits, [],
    '这些中文会直接印在界面上，切语言时不会变：\n  ' + hits.join('\n  '));
});

test('豁免清单本身不许含整句界面文案（豁免写宽了就成了给偷懒开后门）', () => {
  // 文件级豁免：文件必须在 app/ 下，且必须写明理由
  for (const e of CN_EXEMPT) {
    assert.ok(APP_FILES.some((rel) => path.posix.relative('src/renderer/app', rel) === e.file),
      `豁免清单里的 ${e.file} 不在 app/ 下（写错了路径，豁免会静默失效）`);
    assert.ok(e.why && e.why.length > 8, `豁免 ${e.file} 必须写明理由`);
  }
  // 行内豁免：文件必须在 app/ 下，理由不能空，且 pattern 至少要命中一行
  // （命中 0 行 = 过期豁免，该删掉；命中一大片 = 豁免写宽了）
  for (const e of CN_EXEMPT_LINES) {
    assert.ok(APP_FILES.some((rel) => path.posix.relative('src/renderer/app', rel) === e.file),
      `行内豁免里的 ${e.file} 不在 app/ 下`);
    assert.ok(e.why && e.why.length > 8, `行内豁免 ${e.file} 必须写明理由`);
    const src = fs.readFileSync(path.join(ROOT, 'src', 'renderer', 'app', e.file), 'utf8');
    const hits = src.split('\n').filter((line) => e.pattern.test(line)).length;
    assert.ok(hits > 0, `行内豁免 ${e.file} 一行也没命中（过期豁免，删掉）`);
    assert.ok(hits <= 12, `行内豁免 ${e.file} 命中了 ${hits} 行，豁免写宽了`);
  }
});
