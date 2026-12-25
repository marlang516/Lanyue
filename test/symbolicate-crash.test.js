/**
 * FR-E2 崩溃堆栈符号化单测：VLQ 解码、映射查找、堆栈帧解析。
 * 用合成 sourcemap 做往返断言 —— 符号化错了比没符号化更危险（指到错误源码行）。
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const sym = require('../scripts/symbolicate-crash.cjs');

test('decodeVlqSegment：标准样例与负数', () => {
  assert.deepEqual(sym.decodeVlqSegment('AAAA'), [0, 0, 0, 0]);
  assert.deepEqual(sym.decodeVlqSegment('D'), [-1]);
  assert.deepEqual(sym.decodeVlqSegment('C'), [1]);
  assert.throws(() => sym.decodeVlqSegment('!'), /非法 VLQ/);
});

test('parseMappings：每行独立段、列号按行内累加', () => {
  // 行 1：col0→src0:line0:col0；col10→src0:line5:col2
  // 行 2：col0→src0:line10:col0
  const parsed = sym.parseMappings('AAAA,UAKE;AAUA');
  assert.equal(parsed.length, 2);
  assert.deepEqual(parsed[0][0], [0, 0, 0, 0]);
  assert.deepEqual(parsed[0][1], [10, 0, 5, 2]);
  // VLQ 的源码行列是**跨行累计**的（spec 如此）：行 2 的 delta 叠加在行 1 末段之上
  assert.deepEqual(parsed[1][0], [0, 0, 15, 2]);
});

test('originalPositionFor：落在两段之间取前一段（lower bound），行列回到 1 基', () => {
  const map = { sources: ['../src/renderer/app/stores/player.ts'], names: [], mappings: 'AAAA,UAKE;AAUA' };
  assert.deepEqual(sym.originalPositionFor(map, 1, 1), {
    source: 'src/renderer/app/stores/player.ts', line: 1, column: 1, name: null,
  });
  const mid = sym.originalPositionFor(map, 1, 11);
  assert.equal(mid.line, 6);
  assert.equal(mid.column, 3);
  const later = sym.originalPositionFor(map, 2, 5);
  assert.equal(later.line, 16);
});

test('originalPositionFor：无段的行返回空映射，不抛', () => {
  const map = { sources: ['a.ts'], names: [], mappings: 'AAAA;;AAUA' };
  assert.deepEqual(sym.originalPositionFor(map, 2, 3), { source: null, line: null, column: null, name: null });
});

test('parseStackText：识别 file:// 与裸路径两种堆栈行', () => {
  const text = [
    'Error: boom',
    '    at vp (file:///C:/app/dist/renderer/assets/index-abc.js:5:36867)',
    '    at C:/app/dist/renderer/assets/index-abc.js:6:12',
    '    at Array.map (<anonymous>)',
  ].join('\n');
  const frames = sym.parseStackText(text);
  assert.equal(frames.length, 2);
  assert.equal(frames[0].fn, 'vp');
  assert.equal(frames[0].line, 5);
  assert.equal(frames[0].column, 36867);
  assert.equal(frames[1].line, 6);
});

test('symbolicate：按产物文件名找到 map 并映射回源码（端到端纯函数）', () => {
  const fs = require('node:fs');
  const os = require('node:os');
  const path = require('node:path');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sym-'));
  try {
    fs.mkdirSync(path.join(dir, 'renderer', 'assets'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'renderer', 'assets', 'index-abc.js.map'), JSON.stringify({
      version: 3,
      sources: ['../../src/renderer/app/stores/player.ts'],
      names: [],
      mappings: 'AAAA,UAKE',
    }));
    const frames = sym.parseStackText('at vp (file:///C:/x/assets/index-abc.js:1:11)');
    const out = sym.symbolicate(frames, dir);
    assert.equal(out[0].mapped.line, 6);
    assert.match(out[0].mapped.source, /player\.ts$/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('symbolicate：找不到 map 时给出明确原因而不是静默成功', () => {
  const frames = sym.parseStackText('at vp (file:///C:/x/assets/missing.js:1:1)');
  const out = sym.symbolicate(frames, 'C:/definitely-not-exist');
  assert.equal(out[0].mapped, null);
  assert.match(out[0].reason, /未找到对应 \.map/);
});
