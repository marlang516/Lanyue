import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

/**
 * release.yml 是发版流水线的唯一真源，但它没有 YAML 解析器当保险。
 * 2026-12-12 评审发现：prerelease 表达式多写了一个 `}`，GitHub 传给
 * softprops/action-gh-release 的值变成 "false}"，该 Action 按 == 'true'
 * 比较，于是 vX.Y.Z-beta.N 永远以「非预发布」建草稿；人工 Publish 后
 * electron-updater 会把 beta 推给全部已装用户 —— 而所有测试都是绿的。
 *
 * 这条用例不做语义解析，只钉住两个一旦写错就静默失效的字面判据。
 */
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const YML = fs.readFileSync(path.join(ROOT, '.github', 'workflows', 'release.yml'), 'utf8');

test('prerelease 表达式必须恰好以 }} 收尾（多一个 } 会让预发布失效）', () => {
  const line = YML.split(/\r?\n/).find((l) => /^\s*prerelease:/.test(l));
  assert.ok(line, 'release.yml 必须有 prerelease 表达式，不能写死 true/false');
  assert.match(
    line,
    /^\s*prerelease:\s*\$\{\{\s*needs\.verify-version\.outputs\.channel\s*==\s*'prerelease'\s*\}\}\s*$/,
    'prerelease 行必须是 `${{ … }}` 且结尾恰好两个右花括号：' + line,
  );
});

test('release.yml 里不允许出现三连右花括号（表达式与字符串拼接的典型笔误）', () => {
  assert.ok(!/\}\}\}/.test(YML), '发现 }}} —— 表达式闭合多了一个花括号');
});

test('草稿闸门仍在：draft 必须是 true（人工确认后才 Publish）', () => {
  assert.match(YML, /^\s*draft:\s*true\b/m, '草稿闸门被移除或改成 false，发布将不经人工确认');
});

test('发版侧的漏洞审计不接受「没扫过就发」：退出码 2 必须失败', () => {
  const ACTION = fs.readFileSync(path.join(ROOT, '.github', 'actions', 'quality-checks', 'action.yml'), 'utf8');
  const auditStep = ACTION.slice(ACTION.indexOf('依赖漏洞审计'), ACTION.indexOf('Dead deps check'));
  assert.match(auditStep, /if \[ "\$status" -eq 2 \]/, '缺少对 AUDIT_UNVERIFIED（退出码 2）的显式分支');
  assert.match(auditStep, /AUDIT_MODE" = "fail"[\s\S]*exit 2/, '退出码 2 必须在发版模式（fail）下以失败结束，而不是警告放行');
});