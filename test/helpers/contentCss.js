/**
 * 读取拆分后的 content-*.css（2026-12-03 按功能域拆分）。
 *
 * 拼接顺序必须与 src/renderer/index.html 的 <link> 顺序一致 ——
 * 那是层叠顺序，重排会改变同优先级规则的胜负。
 * 依赖 styles/content.css 单文件的测试统一改走这里，
 * 断言里的选择器归属不再绑定某一个拆件。
 */
const fs = require('node:fs');
const path = require('node:path');

const STYLES = path.join(__dirname, '..', '..', 'src', 'renderer', 'styles');

const CONTENT_CSS_FILES = [
  'content-search.css',
  'content-home.css',
  'content-songlist.css',
  'content-tools.css',
  'content-widgets.css',
  'content-ai.css',
  'content-pages.css',
  'content-assistant.css',
];

function readContentCss() {
  return CONTENT_CSS_FILES
    .map((n) => fs.readFileSync(path.join(STYLES, n), 'utf8'))
    .join('\n')
    .replace(/\r\n/g, '\n');
}

module.exports = { readContentCss, CONTENT_CSS_FILES };