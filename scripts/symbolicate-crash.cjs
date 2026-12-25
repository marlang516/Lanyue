#!/usr/bin/env node
'use strict';

/**
 * 崩溃堆栈符号化工具（FR-E2，开发侧）
 *
 * 输入：
 *   --stack <file>   V8/JS 堆栈文本（日志里复制的 `at fn (file:///.../assets/index-xxx.js:5:36867)` 即可）
 *   --maps <dir>     .artifacts/sourcemaps（由 scripts/collect-sourcemaps.cjs 产出）
 *   --json           机器可读输出
 *
 * 输出：把打包产物的 文件:行:列 映射回 src/ 原始文件、行、列与原函数名。
 *
 * 关于 .dmp：minidump 的**原生**堆栈需要平台符号（minidump_stackwalk + sym），
 * 本仓不内置该工具链（体积与授权都不合适）。传 --dmp 时会打印转储元信息
 * （文件名/大小/时间）并给出 zh 提示，不做假符号化 —— 宁可说清楚能做什么。
 *
 * sourcemap 使用手写 VLQ 解码，不引第三方依赖：映射格式是 Base64 VLQ 的标准
 * 实现，测试里有合成映射的往返断言，避免"看起来解析了其实错位"。
 */

const fs = require('node:fs');
const path = require('node:path');

const B64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
const B64_INDEX = new Map([...B64].map((c, i) => [c, i]));

/**
 * 解码一行 VLQ 段（逗号分隔的若干个 VLQ）。
 * @param {string} segment
 * @returns {number[]}
 */
function decodeVlqSegment(segment) {
  /** @type {number[]} */
  const out = [];
  let shift = 0;
  let value = 0;
  for (const ch of String(segment || '')) {
    const digit = B64_INDEX.get(ch);
    if (digit === undefined) throw new Error(`非法 VLQ 字符: ${ch}`);
    const cont = digit & 32;
    value += (digit & 31) << shift;
    if (cont) {
      shift += 5;
      continue;
    }
    const negative = value & 1;
    value >>= 1;
    out.push(negative ? -value : value);
    value = 0;
    shift = 0;
  }
  return out;
}

/**
 * 解析 sourcemap 的 mappings 字符串。
 * @param {string} mappings
 * @returns {Array<Array<number[]>>} 每行一组段：[genCol, srcIdx, srcLine, srcCol, nameIdx?]
 */
function parseMappings(mappings) {
  const lines = String(mappings || '').split(';');
  const out = [];
  let srcIdx = 0;
  let srcLine = 0;
  let srcCol = 0;
  let nameIdx = 0;
  for (const line of lines) {
    /** @type {number[][]} */
    const segments = [];
    let genCol = 0;
    for (const raw of line.split(',')) {
      if (!raw) continue;
      const fields = decodeVlqSegment(raw);
      if (fields.length < 4) continue;
      genCol += fields[0];
      srcIdx += fields[1];
      srcLine += fields[2];
      srcCol += fields[3];
      const seg = [genCol, srcIdx, srcLine, srcCol];
      if (fields.length >= 5) {
        nameIdx += fields[4];
        seg.push(nameIdx);
      }
      segments.push(seg);
    }
    out.push(segments);
  }
  return out;
}

/**
 * 查生成位置对应的原始位置（行列均 1 基，段内列为 0 基）。
 * @param {{sources:string[], names?:string[], sourceRoot?:string, mappings:string}} map
 * @param {number} line 1 基
 * @param {number} column 1 基
 * @returns {{source:string|null, line:number|null, column:number|null, name:string|null}}
 */
function originalPositionFor(map, line, column) {
  const none = { source: null, line: null, column: null, name: null };
  if (!map || typeof map.mappings !== 'string') return none;
  const parsed = map.__parsed || (map.__parsed = parseMappings(map.mappings));
  const genLine = Math.max(1, Number(line) || 1);
  const genCol = Math.max(0, (Number(column) || 1) - 1);
  const segments = parsed[genLine - 1] || [];
  if (!segments.length) return none;

  let best = null;
  for (const seg of segments) {
    if (seg[0] <= genCol && (!best || seg[0] > best[0])) best = seg;
  }
  if (!best) best = segments[0];
  const source = Array.isArray(map.sources) && map.sources[best[1]] != null
    ? String(map.sources[best[1]])
    : null;
  const root = typeof map.sourceRoot === 'string' ? map.sourceRoot : '';
  // 输出相对于仓库根的路径：Vite 的 sources 常带 ../../，直接拼只会把噪音带给读者
  const joined = source ? path.posix.join(root || '.', source) : '';
  const normalized = joined
    .replace(/^(\.\.\/)+/, '')
    .replace(/^\.\//, '');
  return {
    source: normalized || null,
    line: best[2] + 1,
    column: best[3] + 1,
    name: Array.isArray(map.names) && best[4] != null ? (map.names[best[4]] ?? null) : null,
  };
}

/** 常见堆栈行：at fn (file:///C:/x/assets/index-abc.js:5:36867) 或 at file:...:5:12 */
const STACK_RE = /(?:at\s+(?:(?<fn>[^\s(]+)\s+)?\(?)?(?<file>[^()\s]+?):(?<line>\d+):(?<col>\d+)\)?\s*$/;

function parseStackText(text) {
  const frames = [];
  for (const raw of String(text || '').split(/\r?\n/)) {
    const line = raw.trim();
    if (!line) continue;
    const m = STACK_RE.exec(line);
    if (!m || !m.groups) continue;
    frames.push({
      raw: line,
      fn: m.groups.fn || null,
      file: m.groups.file,
      line: Number(m.groups.line),
      column: Number(m.groups.col),
    });
  }
  return frames;
}

/** 在 maps 目录里按打包产物文件名找同名 .map（含子目录） */
function findMapFor(mapsDir, filePath) {
  const base = path.basename(String(filePath || '').replace(/^file:\/\/\//, ''));
  const wanted = `${base}.map`;
  /** @type {string[]} */
  const stack = [mapsDir];
  while (stack.length) {
    const dir = stack.pop();
    let entries = [];
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch (_e) { continue; }
    for (const e of entries) {
      const abs = path.join(dir, e.name);
      if (e.isDirectory()) stack.push(abs);
      else if (e.name === wanted) return abs;
    }
  }
  return null;
}

function loadMap(file) {
  const map = JSON.parse(fs.readFileSync(file, 'utf8'));
  if (!Array.isArray(map.sources) || typeof map.mappings !== 'string') {
    throw new Error(`不是有效的 sourcemap: ${file}`);
  }
  return map;
}

function parseArgs(argv) {
  const args = { stack: null, dmp: null, maps: path.join(process.cwd(), '.artifacts', 'sourcemaps'), json: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--stack' && argv[i + 1]) args.stack = argv[++i];
    else if (a === '--dmp' && argv[i + 1]) args.dmp = argv[++i];
    else if (a === '--maps' && argv[i + 1]) args.maps = path.resolve(argv[++i]);
    else if (a === '--json') args.json = true;
    else if (a === '--help' || a === '-h') args.help = true;
  }
  return args;
}

function describeDump(file) {
  try {
    const st = fs.statSync(file);
    return { ok: true, name: path.basename(file), size: st.size, mtime: st.mtime.toISOString() };
  } catch (e) {
    return { ok: false, error: e && e.message ? e.message : String(e) };
  }
}

function symbolicate(frames, mapsDir) {
  const cache = new Map();
  return frames.map((f) => {
    let mapPath = cache.get(f.file);
    if (mapPath === undefined) {
      mapPath = findMapFor(mapsDir, f.file);
      cache.set(f.file, mapPath);
    }
    if (!mapPath) return { ...f, mapped: null, reason: '未找到对应 .map（先跑 LANYUE_SOURCEMAP=1 npm run build）' };
    try {
      const map = loadMap(mapPath);
      const pos = originalPositionFor(map, f.line, f.column);
      return { ...f, mapped: pos, reason: null };
    } catch (e) {
      return { ...f, mapped: null, reason: e && e.message ? e.message : String(e) };
    }
  });
}

function main() {
  const args = parseArgs(process.argv.slice(2));
  if (args.help || (!args.stack && !args.dmp)) {
    console.log('用法: node scripts/symbolicate-crash.cjs --stack <堆栈文本> [--maps .artifacts/sourcemaps] [--json]');
    console.log('      node scripts/symbolicate-crash.cjs --dmp <文件.dmp>');
    return args.help ? 0 : 2;
  }

  if (args.dmp) {
    const info = describeDump(args.dmp);
    if (args.json) {
      process.stdout.write(JSON.stringify({ dmp: info }, null, 2) + '\n');
    } else if (!info.ok) {
      console.error(`✖ 读取转储失败: ${info.error}`);
    } else {
      console.log(`转储文件: ${info.name}（${(info.size / 1024).toFixed(1)} KB，${info.mtime}）`);
      console.log('说明: minidump 的原生堆栈需要 minidump_stackwalk + 平台符号（本仓不内置）。');
      console.log('      若崩溃发生在渲染层，可从 main.log 复制 `file:///.../assets/index-xxx.js:L:C` 堆栈行，');
      console.log('      用 --stack 走 sourcemap 符号化。');
    }
    return info.ok ? 0 : 1;
  }

  const text = fs.readFileSync(args.stack, 'utf8');
  const frames = parseStackText(text);
  if (!frames.length) {
    console.error('✖ 未从输入中解析出任何 `文件:行:列` 堆栈帧');
    return 1;
  }
  const results = symbolicate(frames, args.maps);
  if (args.json) {
    process.stdout.write(JSON.stringify({ maps: args.maps, frames: results }, null, 2) + '\n');
    return 0;
  }
  let mapped = 0;
  for (const r of results) {
    if (r.mapped && r.mapped.source) {
      mapped += 1;
      const name = r.mapped.name || r.fn || '(anonymous)';
      console.log(`${name}  →  ${r.mapped.source}:${r.mapped.line}:${r.mapped.column}`);
      console.log(`     ← ${path.basename(r.file)}:${r.line}:${r.column}`);
    } else {
      console.log(`? ${r.raw}`);
      if (r.reason) console.log(`     ${r.reason}`);
    }
  }
  console.log(`\n已符号化 ${mapped}/${results.length} 帧（maps: ${args.maps}）`);
  return mapped > 0 ? 0 : 1;
}

if (require.main === module) {
  try {
    process.exitCode = main();
  } catch (e) {
    console.error('✖ 失败:', e && e.message ? e.message : e);
    process.exitCode = 1;
  }
}

module.exports = {
  decodeVlqSegment,
  parseMappings,
  originalPositionFor,
  parseStackText,
  findMapFor,
  symbolicate,
};
