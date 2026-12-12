import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

/**
 * 网易云 SDK 调用必须带超时（2026-12-12 评审 M-7）。
 *
 * SDK 默认 `timeout: 0`（axios 不超时）。适配器只要漏掉一处 timeout，
 * 那一条接口就会在 TCP 半开时永远不返回；渲染层首播/搜索没有兜底，
 * 结果是把「网络抖动」放大成「应用不可用」。
 *
 * 守卫按「每个 await ncm.xxx( 调用点向后看 600 字符」判断：不依赖参数对象的
 * 书写形态（是否套了 `/** @type {any} *​/ (` 类型放宽都不影响），新增调用漏写
 * timeout 会直接红。
 */
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SRC = fs.readFileSync(path.join(ROOT, 'src/api/platforms/netease.js'), 'utf8');

/** 收集每个 SDK 调用点后面的片段（600 字符足够覆盖参数对象，又不跨到下一条调用） */
function callWindows(src) {
  const out = [];
  const re = /await\s+ncm\.\w+\s*\(/g;
  let m;
  while ((m = re.exec(src)) !== null) {
    out.push({ at: m.index, text: src.slice(m.index, m.index + 600) });
  }
  return out;
}

test('每个 await ncm.xxx(...) 调用的参数里都带 timeout', () => {
  const calls = callWindows(SRC);
  assert.ok(calls.length >= 10, `扫描到的 SDK 调用只有 ${calls.length} 处，守卫可能失效`);
  const missing = calls.filter((c) => !/\btimeout\s*:\s*REQUEST_TIMEOUT_MS\b/.test(c.text));
  assert.equal(missing.length, 0,
    '以下 SDK 调用没有 timeout（或没复用常量）：\n'
    + missing.map((c) => SRC.slice(c.at, c.at + 160)).join('\n---\n'));
});

test('timeout 统一走 REQUEST_TIMEOUT_MS（不允许各处自写数字）', () => {
  const calls = callWindows(SRC);
  const numeric = calls.filter((c) => /\btimeout\s*:\s*\d+/.test(c.text));
  assert.equal(numeric.length, 0,
    '发现直接写死数字的 timeout：' + numeric.map((c) => SRC.slice(c.at, c.at + 120)).join(' | '));
});

test('超时常量为 8s 且位于合理区间（1s–30s）', () => {
  const m = SRC.match(/const REQUEST_TIMEOUT_MS = (\d+);/);
  assert.ok(m, '缺 REQUEST_TIMEOUT_MS 常量');
  const ms = Number(m[1]);
  assert.ok(ms >= 1000 && ms <= 30000, `超时 ${ms}ms 不在合理区间`);
  assert.equal((SRC.match(/timeout:\s*REQUEST_TIMEOUT_MS/g) || []).length,
    (SRC.match(/await\s+ncm\./g) || []).length,
    '调用点数量与 timeout 出现次数必须一致');
});