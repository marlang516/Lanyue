#!/usr/bin/env node
'use strict';

/**
 * 把构建产物里的 sourcemap 从 dist/ 移到 .artifacts/sourcemaps/（FR-E2）
 *
 * 为什么必须移走而不是留在 dist：
 *   1. electron-builder 的 files 是 dist/**，留在 dist 的 .map 会被打进 asar，
 *      等于把完整源码结构随安装包公开分发（RIK-06）；
 *   2. 发版资产白名单只放安装包/blockmap/latest.yml/SHA256SUMS，map 只作为
 *      CI 私有 artifact 保留 30 天，供内部符号化崩溃堆栈；
 *   3. 移动后 dist 里残留任何 .map 都视为失败（fail-closed），避免"以为移走了"。
 *
 * 用法：node scripts/collect-sourcemaps.cjs [--out .artifacts/sourcemaps] [--keep]
 *   --keep 保留 dist 内副本（仅本地调试，CI 不要用）
 */

const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');
const DIST = path.join(ROOT, 'dist');

function parseArgs(argv) {
  const args = { out: path.join(ROOT, '.artifacts', 'sourcemaps'), keep: false };
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--out' && argv[i + 1]) args.out = path.resolve(argv[++i]);
    else if (argv[i] === '--keep') args.keep = true;
  }
  return args;
}

/** 递归收集 dist 下的 .map 文件（相对路径） */
function findMaps(dir, base = dir) {
  /** @type {string[]} */
  const out = [];
  let entries = [];
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch (_e) {
    return out;
  }
  for (const e of entries) {
    const abs = path.join(dir, e.name);
    if (e.isDirectory()) out.push(...findMaps(abs, base));
    else if (e.isFile() && e.name.endsWith('.map')) out.push(path.relative(base, abs));
  }
  return out;
}

function main() {
  const args = parseArgs(process.argv.slice(2));
  if (!fs.existsSync(DIST)) {
    console.log('[sourcemaps] dist/ 不存在（尚未构建），跳过');
    return 0;
  }
  const maps = findMaps(DIST);
  if (!maps.length) {
    console.log('[sourcemaps] 未启用 sourcemap（LANYUE_SOURCEMAP!=1），跳过');
    return 0;
  }

  fs.mkdirSync(args.out, { recursive: true });
  const moved = [];
  for (const rel of maps) {
    const from = path.join(DIST, rel);
    const to = path.join(args.out, rel);
    fs.mkdirSync(path.dirname(to), { recursive: true });
    if (args.keep) fs.copyFileSync(from, to);
    else fs.renameSync(from, to);
    moved.push(rel);
  }

  // fail-closed：除 --keep 外，dist 里不得再有 .map
  if (!args.keep) {
    const leftover = findMaps(DIST);
    if (leftover.length) {
      console.error(`[sourcemaps] ✖ dist 中仍残留 ${leftover.length} 个 .map：${leftover.slice(0, 5).join(', ')}`);
      return 1;
    }
  }

  console.log(`[sourcemaps] 已收集 ${moved.length} 个映射到 ${path.relative(ROOT, args.out)}`);
  for (const rel of moved.slice(0, 10)) console.log('  · ' + rel);
  if (moved.length > 10) console.log(`  … 其余 ${moved.length - 10} 个`);
  return 0;
}

if (require.main === module) {
  process.exitCode = main();
}

module.exports = { findMaps };
