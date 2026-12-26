/**
 * FR-G2 社区载体守卫：
 *   · PR 模板、行为准则、用户手册必须存在且含必要章节；
 *   · README / SECURITY / CONTRIBUTING / PR 模板 / 用户手册里的**本地相对链接必须可达**
 *     （外链不校验：网络不可用不该让文档门禁变红）；
 *   · Issue 响应承诺写进 CONTRIBUTING，用户手册在 README 有入口。
 *
 * 为什么需要一个独立守卫而不是并进 process-docs：
 *   后者校验的是 `docs/process/` 的命令/章节引用（面向开发流程），而这一批是面向
 *   普通用户的文档，判据完全不同（链接可达 + 关键承诺在场）。混在一起会让两边都
 *   难以理解，也会把「改一条用户 FAQ」牵连到流程门禁。
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');

const USER_DOCS = [
  'docs/user/README.md',
  'docs/user/install-and-smartscreen.md',
  'docs/user/accounts-and-quality.md',
  'docs/user/troubleshooting.md',
  'docs/user/data-and-backup.md',
];

const LINKED_DOCS = [
  'README.md',
  'SECURITY.md',
  'CONTRIBUTING.md',
  '.github/PULL_REQUEST_TEMPLATE.md',
  ...USER_DOCS,
];

test('必需的社区文档都存在', () => {
  const required = [
    '.github/PULL_REQUEST_TEMPLATE.md',
    'CODE_OF_CONDUCT.md',
    ...USER_DOCS,
  ];
  for (const f of required) {
    assert.ok(fs.existsSync(path.join(ROOT, f)), `缺少 ${f}`);
  }
});

test('PR 模板：关联/档位、验收判据、四道关证据、影响面与回滚五段齐全', () => {
  const src = read('.github/PULL_REQUEST_TEMPLATE.md');
  const required = [
    ['关联', /关联 Issue \/ 需求 ID/],
    ['档位', /档位与 Q 编号/],
    ['验收判据', /验收判据/],
    ['四道关', /npm run lint/],
    ['verify', /npm run verify/],
    ['影响面', /影响面与回滚/],
    ['回滚', /怎么回滚/],
  ];
  for (const [label, re] of required) {
    assert.match(src, re, `PR 模板缺少「${label}」段`);
  }
  // 验收判据必须是可勾选的复选框，而不是一段散文
  assert.ok((src.match(/- \[ \]/g) || []).length >= 5, 'PR 模板应有至少 5 个可勾选项');
});

test('行为准则：报告渠道与处理方式在场', () => {
  const src = read('CODE_OF_CONDUCT.md');
  assert.match(src, /## 怎么报告/, '缺少报告渠道');
  assert.match(src, /SECURITY\.md/, '必须把安全漏洞指向私下披露渠道');
  assert.match(src, /## 处理方式/, '缺少处理方式');
  assert.match(src, /7 天内/, '应写明初次回应时限');
});

test('CONTRIBUTING：Issue 响应承诺与「对外诉求进 Issue」规则在场', () => {
  const src = read('CONTRIBUTING.md');
  assert.match(src, /响应承诺/, '缺少响应承诺');
  assert.match(src, /安全漏洞[\s\S]{0,40}7 天内/, '安全漏洞应承诺 7 天内初响');
  assert.match(src, /普通 bug[\s\S]{0,40}7 天内/, '普通 bug 应承诺 7 天内初响');
  assert.match(src, /对外诉求进 Issue/, '必须写明对外诉求走 Issue、内部台账只记已排期项');
});

test('README 有用户手册入口，手册索引覆盖四份子文档', () => {
  assert.match(read('README.md'), /\[用户手册\]\(docs\/user\/README\.md\)/, 'README 文档表必须链到用户手册');
  const index = read('docs/user/README.md');
  for (const f of USER_DOCS.slice(1)) {
    const name = f.replace('docs/user/', '');
    assert.match(index, new RegExp(`\\]\\(${name.replace('.', '\\.')}\\)`), `手册索引缺少 ${name}`);
  }
  assert.match(index, /%APPDATA%\\music-downloader/, '手册必须写出真实数据目录');
});

test('文档里的本地相对链接全部可达（外链与纯锚点不校验）', () => {
  const missing = [];
  for (const rel of LINKED_DOCS) {
    const src = read(rel);
    const dir = path.dirname(path.join(ROOT, rel));
    for (const m of src.matchAll(/\[[^\]]*\]\(([^)\s]+)\)/g)) {
      const target = m[1].trim();
      if (/^(https?:|mailto:|#)/i.test(target)) continue;
      const clean = target.split('#')[0];
      if (!clean) continue;
      if (!fs.existsSync(path.resolve(dir, clean))) missing.push(`${rel} → ${target}`);
    }
  }
  assert.deepEqual(missing, [], '存在失效的本地链接：\n' + missing.join('\n'));
});

test('用户手册不写不存在的界面入口（WebDAV 手册与当前界面一致）', () => {
  const data = read('docs/user/data-and-backup.md');
  // R-05 后 WebDAV 面板已恢复：手册必须指向真实入口（设置 → 高级 → WebDAV 云同步），
  // 不能再留着「还没有 WebDAV 配置入口」的过期说法。
  assert.match(data, /设置 → 高级 → WebDAV 云同步/, '手册应指向真实存在的 WebDAV 入口');
  assert.doesNotMatch(data, /还没有 WebDAV 配置入口/, 'WebDAV 面板已上线，手册不能再说没有入口');
  const all = USER_DOCS.map(read).join('\n');
  assert.doesNotMatch(all, /npm run |node scripts\//, '用户手册不应出现开发者命令');
});
