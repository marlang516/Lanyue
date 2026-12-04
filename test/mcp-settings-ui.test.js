/**
 * 设置页 MCP 面板的静态守卫（新渲染层）
 *
 * 旧层的 MCP 面板住在 src/renderer/js/views/settings/mcp.js，随旧渲染层整层删除；
 * 新层的面板是 src/renderer/app/components/settings/McpPanel.vue（Vue 组件：
 * 文案一律走 core/i18n.ts 的 t()，数据一律走 core/bridge.ts 的 IPC 通道）。
 *
 * 保留的钉：① 面板的宿主元素齐备；② 面板里不出现中文字面量（文案的家是语言包）；
 * ③ 面板用到的词典键 zh/en 都在且非空；④ 审计与片段走 IPC ——
 * 渲染层不自己拼 JSON、不自己读文件（外部 Agent 传进来的文本是任意串）。
 */
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8').replace(/\r\n/g, '\n');

const PANEL = read('src/renderer/app/components/settings/McpPanel.vue');
const ZH = JSON.parse(read('src/renderer/app/core/lang/zh.json'));
const EN = JSON.parse(read('src/renderer/app/core/lang/en.json'));

// 词典键抽取要防误伤：只有 t('键') 才是取词
const usedKeys = (src) => [...src.matchAll(/(?:^|[^A-Za-z0-9_$.])t\('([^']+)'/g)]
  .map((m) => m[1])
  .filter((k) => /^[A-Za-z][\w]*([.\w]+)+$/.test(k));

test('面板的宿主元素齐备且 id 唯一', () => {
  for (const id of ['mcp-port', 'mcp-token']) {
    const n = (PANEL.match(new RegExp(`id="${id}"`, 'g')) || []).length;
    assert.strictEqual(n, 1, `id="${id}" 应恰好一处，实为 ${n}`);
  }
});

test('面板里不出现中文字面量（文案的家是语言包）', () => {
  const code = PANEL
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/^\s*\/\/.*$/gm, '');
  const cjk = /[\u4e00-\u9fff]/;
  const hits = code.split('\n')
    .filter((l) => cjk.test(l) && !l.trim().startsWith('*'))
    .map((l) => l.trim().slice(0, 80));
  assert.deepStrictEqual(hits, [], '面板里仍有中文字面量：' + JSON.stringify(hits));
});

test('面板用到的词典键在两本词典里都存在且非空', () => {
  const keys = [...new Set(usedKeys(PANEL))];
  assert.ok(keys.length >= 5, `面板几乎没取词（${keys.length}），判据可能失效`);
  const missing = keys.filter((k) => !(ZH[k] && EN[k]));
  assert.deepStrictEqual(missing, [], 'zh/en 缺这些键：' + missing.join(', '));
});

test('审计与片段走 IPC，渲染层不自己拼 JSON / 读文件', () => {
  assert.doesNotMatch(PANEL, /readFileSync|require\(['"]node:fs['"]\)/,
    '渲染层不许自己读文件：审计记录只能走主进程通道');
  assert.match(PANEL, /from '\.\.\/\.\.\/stores\/settings'/, '面板必须经 stores/settings 走 IPC 取数据');
  assert.doesNotMatch(PANEL, /window\.musicAPI/, '面板不许绕过 bridge 直接摸 preload 注入的通道');
});
