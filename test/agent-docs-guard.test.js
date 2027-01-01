/**
 * 守卫：agent 入口文档的「上下文预算」与引用可达性
 *
 * 背景：仓库文档总量已经超过 1 MB，而每轮新开的 agent 会话真正需要的是
 * 「先读什么、哪些已经被检查钉住」。靠人自觉控制文档长度会再次膨胀，所以把预算写死在这里：
 *   · AGENTS.md 是入口，必须短（超过预算就是又往上下文里塞散文）；
 *   · AGENTS.md 提到的每个检查路径必须真实存在（防止规则表指向不存在的守卫）；
 *   · 入口与架构文档里反引号标注的路径、以及相对链接必须可达（防止指向已删除的文件）；
 *   · 入口文档不许再提已被整层删除的旧渲染层（那是历史，不是现状）。
 *
 * 与 process-docs.test.js / community-docs.test.js 的分工：
 *   那两条守 `docs/process/` 与面向用户的文档；这条只守「agent 一进门就会读」的 5 份。
 */

'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

const ENTRY_DOCS = [
  'AGENTS.md',
  'CONTRIBUTING.md',
  'README.md',
  'docs/architecture/OVERVIEW.md',
  'docs/architecture/ADD-A-PLATFORM.md',
];

/** 字节预算（UTF-8）。只许往下调，不许往上加。 */
const BUDGET = {
  'AGENTS.md': 3200,
  'CONTRIBUTING.md': 6000,
  'README.md': 9000,
};

const PATH_PREFIXES = ['src/', 'test/', 'docs/', 'scripts/', 'build/', 'hooks/', '.github/'];

test('agent 入口文档存在且不超过上下文预算', () => {
  for (const rel of ENTRY_DOCS) {
    assert.ok(fs.existsSync(path.join(ROOT, rel)), `缺少入口文档 ${rel}`);
  }
  for (const [rel, max] of Object.entries(BUDGET)) {
    const size = Buffer.byteLength(read(rel), 'utf8');
    assert.ok(
      size <= max,
      `${rel} 现有 ${size} 字节，超过预算 ${max}。`
        + '能变成检查的写进测试，剩不下的压成一句；不要靠调大预算解决。',
    );
  }
});

test('AGENTS.md 必须列出「规则 → 强制方式」且指向的守卫文件真实存在', () => {
  const src = read('AGENTS.md');
  const checks = [...src.matchAll(/`(test\/[A-Za-z0-9_.-]+\.test\.js)`/g)].map((m) => m[1]);
  const unique = [...new Set(checks)];
  assert.ok(unique.length >= 6, `AGENTS.md 只列出 ${unique.length} 个守卫测试，规则对照表被削空了`);
  const missing = unique.filter((rel) => !fs.existsSync(path.join(ROOT, rel)));
  assert.deepEqual(missing, [], `AGENTS.md 指向不存在的守卫：\n  ${missing.join('\n  ')}`);
  assert.match(src, /npm run verify/, 'AGENTS.md 应给出唯一权威闸门 npm run verify');
  assert.match(src, /npm run lint/, 'AGENTS.md 应给出 lint 入口');
});

test('入口文档里反引号标注的路径必须存在（防指向已删文件）', () => {
  const INLINE_CODE_RE = /`([^`\n]+)`/g;
  const toPath = (raw) => {
    const token = raw.trim().split(/\s+/)[0].split('#')[0].replace(/:\d+(?::\d+)?$/, '');
    if (!token || /[?*<>{}]/.test(token)) return null;
    if (!PATH_PREFIXES.some((p) => token.startsWith(p))) return null;
    return token.endsWith('/') ? token.slice(0, -1) : token;
  };
  const hits = [];
  let seen = 0;
  for (const rel of ENTRY_DOCS) {
    for (const line of read(rel).split(/\r?\n/)) {
      for (const m of line.matchAll(INLINE_CODE_RE)) {
        const target = toPath(m[1]);
        if (!target) continue;
        seen += 1;
        if (!fs.existsSync(path.join(ROOT, ...target.split('/')))) {
          hits.push(`${rel} → \`${target}\``);
        }
      }
    }
  }
  assert.ok(seen >= 20, `只扫到 ${seen} 处待校验路径，扫描口径可能写窄了`);
  assert.deepEqual(hits, [], `入口文档引用了不存在的路径：\n  ${hits.join('\n  ')}`);
});

test('入口文档里的相对链接必须可达', () => {
  const misses = [];
  for (const rel of ENTRY_DOCS) {
    const dir = path.dirname(path.join(ROOT, rel));
    for (const m of read(rel).matchAll(/\[[^\]]*\]\(([^)\s]+)\)/g)) {
      const target = m[1].trim();
      if (/^(https?:|mailto:|#)/i.test(target)) continue;
      const clean = target.split('#')[0];
      if (!clean) continue;
      if (!fs.existsSync(path.resolve(dir, clean))) misses.push(`${rel} → ${target}`);
    }
  }
  assert.deepEqual(misses, [], `存在失效的本地链接：\n  ${misses.join('\n  ')}`);
});

test('入口文档不再描述已整层删除的旧渲染层（历史归 CHANGELOG / 归档文档）', () => {
  const banned = [/旧渲染层/, /src\/renderer\/js\//, /escape-fallback/];
  const hits = [];
  for (const rel of ['AGENTS.md', 'CONTRIBUTING.md', 'docs/architecture/OVERVIEW.md', 'docs/architecture/ADD-A-PLATFORM.md']) {
    const src = read(rel);
    for (const re of banned) {
      if (re.test(src)) hits.push(`${rel} 命中 ${re}`);
    }
  }
  assert.deepEqual(hits, [], `入口文档还在讲已经删除的旧渲染层：\n  ${hits.join('\n  ')}`);
});
