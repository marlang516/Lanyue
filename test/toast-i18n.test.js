/**
 * 语言包纪律 —— 词条本身的对账（与「哪一层」无关的部分）
 *
 * 旧渲染层的 i18n 纪律钉钉的是**旧层**的台账：LEDGER / PASSTHROUGH 两张表
 * 逐字记录旧层每个模块还欠多少处中文字面量。旧渲染层整层删除后，那两张表
 * 所描述的对象（src/renderer/js/**）已经不存在，表留着只是点名一堆空文件。
 *
 * 新渲染层（src/renderer/app/**）的取词纪律由新层自己收口（core/i18n.ts 与
 * core/toast.ts 是唯一事实来源）。本文件保留的是**与层无关**的那部分：
 * 语言包自身的形状与两侧对称性 —— 它是两层共用的唯一事实来源，破了它，
 * 任何一层都会在界面上露 key 或原样显示 {n}。
 */
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const LANG_DIR = path.join(ROOT, 'src/renderer/app/core/lang');
const zh = JSON.parse(fs.readFileSync(path.join(LANG_DIR, 'zh.json'), 'utf8'));
const en = JSON.parse(fs.readFileSync(path.join(LANG_DIR, 'en.json'), 'utf8'));

test('zh/en 键集合完全一致（缺键会让界面漏出 key）', () => {
  const zhKeys = new Set(Object.keys(zh));
  const enKeys = new Set(Object.keys(en));
  const missingEn = [...zhKeys].filter((k) => !enKeys.has(k)).sort();
  const missingZh = [...enKeys].filter((k) => !zhKeys.has(k)).sort();
  assert.deepEqual(missingEn, [], 'en 缺这些键：' + missingEn.join(', '));
  assert.deepEqual(missingZh, [], 'zh 缺这些键：' + missingZh.join(', '));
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

test('en 不含中文（漏翻译会直接印在英文界面上）', () => {
  const bad = Object.entries(en)
    .filter(([, v]) => typeof v === 'string' && /[\u4e00-\u9fff]/.test(v))
    .map(([k, v]) => k + ' => ' + v);
  assert.deepEqual(bad, [], 'en 侧混进了中文：\n  ' + bad.join('\n  '));
});

test('设置项英文不是粘在一起的标识符（NewTemplate 这种会原样印在英文界面上）', () => {
  const bad = Object.entries(en)
    .filter(([k, v]) => k.startsWith('settings.') && typeof v === 'string'
      && /^[A-Z][a-z]+(?:[A-Z][a-z0-9]+)+$/.test(v))
    .map(([k, v]) => k + ' => ' + v);
  assert.deepEqual(bad, [], '设置项英文粘成了标识符：\n  ' + bad.join('\n  '));
});

test('词条值非空（空串 = 界面上留一块空白）', () => {
  const bad = Object.entries(zh).filter(([, v]) => typeof v === 'string' && v.trim() === '').map(([k]) => k);
  assert.deepEqual(bad, [], '这些词条是空串：' + bad.join(', '));
});
