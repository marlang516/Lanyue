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
const LANG_CODES = ['zh', 'en', 'zh-Hant'];
const PACKS = Object.fromEntries(
  LANG_CODES.map((code) => [code, JSON.parse(fs.readFileSync(path.join(LANG_DIR, code + '.json'), 'utf8'))]),
);
const zh = PACKS.zh;
const en = PACKS.en;

for (const code of LANG_CODES) {
  if (code === 'zh') continue;
  test(`${code} 与 zh 键集合完全一致（缺键会让界面漏出 key）`, () => {
    const zhKeys = new Set(Object.keys(zh));
    const otherKeys = new Set(Object.keys(PACKS[code]));
    const missing = [...zhKeys].filter((k) => !otherKeys.has(k)).sort();
    const extra = [...otherKeys].filter((k) => !zhKeys.has(k)).sort();
    assert.deepEqual(missing, [], `${code} 缺这些键：` + missing.join(', '));
    assert.deepEqual(extra, [], `${code} 多出这些键：` + extra.join(', '));
  });
}

test('占位符各语言一致（{n} 只在一侧 = 界面原样显示 {n}）', () => {
  const ph = (s) => [...String(s).matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort().join(',');
  const bad = [];
  for (const code of LANG_CODES) {
    if (code === 'zh') continue;
    const pack = PACKS[code];
    for (const k of Object.keys(zh)) {
      if (typeof zh[k] !== 'string' || typeof pack[k] !== 'string') continue;
      if (ph(zh[k]) !== ph(pack[k])) bad.push(`${k}  zh{${ph(zh[k])}}  ${code}{${ph(pack[k])}}`);
    }
  }
  assert.deepEqual(bad, [], '占位符不一致：\n  ' + bad.join('\n  '));
});

test('en 不含中文（漏翻译会直接印在英文界面上）', () => {
  const bad = Object.entries(en)
    .filter(([, v]) => typeof v === 'string' && /[\u4e00-\u9fff]/.test(v))
    .map(([k, v]) => k + ' => ' + v);
  assert.deepEqual(bad, [], 'en 侧混进了中文：\n  ' + bad.join('\n  '));
});

test('词条值非空（空串 = 界面上留一块空白）', () => {
  for (const code of LANG_CODES) {
    const bad = Object.entries(PACKS[code]).filter(([, v]) => typeof v === 'string' && v.trim() === '').map(([k]) => k);
    assert.deepEqual(bad, [], `${code} 这些词条是空串：` + bad.join(', '));
  }
});
