/**
 * 「曲库 / 音乐库」命名收口 —— 新渲染层
 *
 * 立法（沿用 168「同一个词只许有一个家」）：用户可见文案统一叫「曲库」。
 * 「音乐库」只在旧渲染层的几处漏网过 —— 那几处随旧渲染层整层删除，
 * 旧层里的统计弹层标题、命令面板条目也一并消失。
 *
 * 现在守的是新层：新渲染层的可见文案里不许再冒出「音乐库」，
 * 本地曲库视图仍写「本地曲库」（侧栏导航、词条、视图标题同名）。
 */
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const APP = path.join(ROOT, 'src/renderer/app');

// 注释行形状（与 171/173 巡扫钉同款排除式）：行首 // 、 /* 、 *
const COMMENT_LINE = /^\s*(\/\/|\/\*|\*|<!--|-->)/;

function libraryAliasOffenders() {
  const offenders = [];
  const check = (abs, src) => {
    src.split('\n').forEach((line, i) => {
      if (!line.includes('音乐库')) return;
      if (COMMENT_LINE.test(line)) return; // 开发者散文不钉
      offenders.push(`${path.relative(ROOT, abs)}:${i + 1}: ${line.trim().slice(0, 80)}`);
    });
  };
  const walk = (dir) => {
    for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
      const p = path.join(dir, ent.name);
      if (ent.isDirectory()) { walk(p); continue; }
      if (!/\.(js|ts|vue|json)$/.test(ent.name)) continue;
      check(p, fs.readFileSync(p, 'utf8').replace(/\r\n/g, '\n'));
    }
  };
  walk(APP);
  return offenders;
}

test('用户可见文案零「音乐库」——它叫曲库（新渲染层全量扫描）', () => {
  assert.deepEqual(libraryAliasOffenders(), [],
    '仍有「音乐库」漏网（统一改「曲库」，见 167 音源/平台双名案）:\n' + libraryAliasOffenders().join('\n'));
});

test('本地曲库视图写「本地曲库」（侧栏导航、词条、视图标题同名）', () => {
  const view = fs.readFileSync(path.join(APP, 'views', 'LibraryView.vue'), 'utf8');
  // 文案已迁进语言包：断言改成两件事 —— 视图用的是哪个词条键，
  // 以及那个键的中文确实是「本地曲库」（盯中文字面量会在文案改字时假红）。
  const zh = JSON.parse(fs.readFileSync(path.join(APP, 'core', 'lang', 'zh.json'), 'utf8'));
  assert.ok(view.includes("t('library.tabFiles')"), '本地曲库视图标题应走 library.tabFiles 词条');
  assert.equal(zh['library.tabFiles'], '本地曲库');
});
