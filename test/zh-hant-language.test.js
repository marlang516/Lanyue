/**
 * 繁体中文（zh-Hant）界面纪律
 *
 * 「界面语言里多了个 繁體中文」不只是塞一份 JSON —— 少一条接线就变成
 * 选了繁体、界面还是简体；繁体里混进简体字就变成半简半繁的怪界面。
 * 本文件把三件事钉死：
 *   1. zh-Hant 是真翻译：词条基本都换成了繁体写法，不是把 zh.json 复制一份；
 *   2. zh-Hant 里不出现简体专用字（简体界面能出现的字里，转繁体后字形会变的那些）；
 *   3. i18n 注册表与设置页的选择器都真的接到了 zh-Hant。
 */
'use strict';

const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const { readSettingsStore } = require('./helpers/settingsStoreSource.js');
const APP = path.join(ROOT, 'src', 'renderer', 'app');
const LANG_DIR = path.join(APP, 'core', 'lang');

const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');
const PACKS = Object.fromEntries(
  ['zh', 'zh-Hant', 'en'].map((c) => [c, JSON.parse(fs.readFileSync(path.join(LANG_DIR, c + '.json'), 'utf8'))]),
);

/**
 * 简体专用字：在 zh.json 的词条里出现过、转成繁体后字形会变的那批字
 * （由 OpenCC cn→tw 对单字跑一遍得到，静态写死以免测试依赖 OpenCC）。
 * 例外：周杰倫的「杰」在台港就是「杰」，保留。
 */
const SIMPLIFIED_ONLY = new Set(
  [...'万与专两个为义乐习于云亿仅从优会伦体余侧储关内写准击则刚创删别务动区单占历参双发变叠台号后吗听启员响围图块声备复够夹学实审对导将尘尝层带并库应开异弹当录彻径态愿户执扫护择挡损换据揽携摇数断无旧时显暂机权条来极标样检没浅测滚滤点热状环现监盘码确称稳筛签简类红级线组细终经结络绝统继续网联脱范荐获装观视触计认让议记许设访证识诊词试该语误说请读调谢谱败账质贴费转软轻载辑输达过运还这进适选里钟钮链销错键长门闪闭问间队随静页顶项顺须预频题飙馈驱验鲜'],
);

test('zh-Hant 是真翻译：绝大多数词条与简体不同（不是 zh.json 的副本）', () => {
  const keys = Object.keys(PACKS.zh);
  const same = keys.filter((k) => typeof PACKS.zh[k] === 'string' && PACKS.zh[k] === PACKS['zh-Hant'][k]);
  const unchangedCn = same.filter((k) => /[\u4e00-\u9fff]/.test(PACKS.zh[k]));
  // 简繁同形的词条（下载→下載之外的「播放」「歌曲」等）允许不变，但不应是绝大多数
  assert.ok(
    unchangedCn.length < keys.length * 0.35,
    `${unchangedCn.length}/${keys.length} 条与简体完全相同，疑似没有真正翻译`,
  );
});

test('zh-Hant 不含简体专用字（半简半繁的界面比不翻译更糟）', () => {
  const hits = [];
  for (const [k, v] of Object.entries(PACKS['zh-Hant'])) {
    if (typeof v !== 'string') continue;
    for (const ch of v) {
      if (SIMPLIFIED_ONLY.has(ch)) hits.push(`${k}: ${ch}  (${v})`);
    }
  }
  assert.deepEqual(hits, [], 'zh-Hant 里混进了简体字：\n  ' + hits.join('\n  '));
});

test('品牌名在繁体里写作「攬樂」', () => {
  assert.strictEqual(PACKS['zh-Hant']['app.title'], '攬樂');
  assert.match(PACKS['zh-Hant']['settings.about.title'], /攬樂/);
});

test('i18n 注册表里有 zh-Hant 语言包与语言项', () => {
  const src = read('src/renderer/app/core/i18n.ts');
  assert.match(src, /import zhHant from '\.\/lang\/zh-Hant\.json'/);
  assert.match(src, /'zh-Hant':\s*zhHant/);
  assert.match(src, /code:\s*'zh-Hant',\s*label:\s*'繁體中文'/);
});

test('设置页有繁體中文按钮，且按钮文案三种语言都有词条', () => {
  const view = read('src/renderer/app/views/SettingsView.vue');
  assert.match(view, /chooseLanguage\('zh-Hant'\)/);
  assert.match(view, /ui\.lang === 'zh-Hant'/);
  assert.match(view, /settings\.appearance\.langZhHant/);
  for (const code of ['zh', 'zh-Hant', 'en']) {
    const label = PACKS[code]['settings.appearance.langZhHant'];
    assert.ok(typeof label === 'string' && label.trim(), `${code}.json 缺 settings.appearance.langZhHant`);
  }
  assert.strictEqual(PACKS['zh-Hant']['settings.appearance.langZhHant'], '繁體中文');
});

test('切到繁体后的提示语说「繁體中文」，不再复用简体文案', () => {
  const src = readSettingsStore();
  assert.match(src, /'zh-Hant':\s*'toast\.languageZhHant'/);
  assert.strictEqual(PACKS['zh-Hant']['toast.languageZhHant'], '語言：繁體中文');
  assert.strictEqual(PACKS.zh['toast.languageZhHant'], '语言：繁體中文');
});

test('WebDAV 同步时间按繁体区域格式化（日期不退回 zh-CN 写法）', () => {
  const view = read('src/renderer/app/views/SettingsView.vue');
  assert.match(view, /ui\.lang === 'zh-Hant' \? 'zh-TW'/);
});
