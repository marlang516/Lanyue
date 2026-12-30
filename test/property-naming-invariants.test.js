/**
 * 性质测试：下载命名 / 目录规划的安全与合法不变量。
 *
 * 对应历史修复：同名歌曲互相覆盖（1.1.1，allocateDownloadFileName 稳定后缀）、
 * 模板逃逸目录与路径穿越（downloadPath 三道锁）、Windows 保留名/非法字符清洗。
 * 这里不逐条举例，而是让随机脏输入（含 <>:"/\|?*、控制符、中文、点、空格）
 * 去撞最终落盘应满足的不变量：
 *   P1 最终文件名（render → sanitize）必须是合法 Windows 单段文件名；
 *   P2 目录段必须合法且不越界，planDownloadDir 永不逃出下载根目录；
 *   P3 冲突后缀只做安全加法，不改变扩展名、不注入路径分隔符。
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const os = require('node:os');

const { property, string, pick, tuple, record, array } = require('./helpers/property');
const { renderFileName, renderPathSegments, allocateDownloadFileName } = require('../src/utils/naming');
const { sanitizeFilename } = require('../src/main/downloadQueue/naming');
const { planDownloadDir, isInsideDir } = require('../src/utils/downloadPath');
const { isInside } = require('../src/utils/realpathContain');

const ILLEGAL = /[\\/:*?"<>|]/;
function hasControl(s) {
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    if (c < 0x20 || c === 0x7f) return true;
  }
  return false;
}
const RESERVED = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\.|$)/i;

const dirty = string({ minLength: 0, maxLength: 16 });
// 主性质只覆盖当前实现已保证的范围；模板控制字符、空扩展名回落两个反例
// 记录在 test/property-known-defects.test.js。
const cleanTemplate = string({
  minLength: 0,
  maxLength: 18,
  alphabet: 'abcXYZ0123 -_.<>:"/\\|?*#%[](){}中文日本語',
});
const normalExt = string({ minLength: 0, maxLength: 5, alphabet: 'abcXYZ0123' });
const SONG = record({
  title: dirty,
  artist: dirty,
  album: dirty,
  source: dirty,
  id: dirty,
  quality: dirty,
  playlistName: dirty,
  year: dirty,
  trackNo: dirty,
});

test('性质：最终下载文件名永远是合法 Windows 文件名单段', () => {
  property('render→sanitize 文件名不变量', tuple([cleanTemplate, SONG, normalExt]), ([tpl, song, ext]) => {
    const name = sanitizeFilename(renderFileName(tpl, song, ext));
    assert.ok(name.length > 0 && name.length <= 200, `长度越界: ${name.length}`);
    assert.ok(!ILLEGAL.test(name), `非法字符残留: ${JSON.stringify(name)}`);
    assert.ok(!hasControl(name), `控制字符残留: ${JSON.stringify(name)}`);
    assert.ok(!name.includes('..'), `路径痕迹 ..: ${JSON.stringify(name)}`);
    assert.ok(!/^[.\s]/.test(name), `以点或空格开头: ${JSON.stringify(name)}`);
    assert.ok(!/[.\s]$/.test(name), `以点或空格结尾: ${JSON.stringify(name)}`);
    assert.match(name, /\.[a-zA-Z0-9]{1,10}$/, `扩展名缺失或被截断: ${JSON.stringify(name)}`);
    assert.ok(!RESERVED.test(name), `Windows 保留设备名: ${JSON.stringify(name)}`);
  }, { seed: 20261234, runs: 400 });
});

test('性质：模板字面量里的非法字符不会进入最终文件名', () => {
  const tpl = string({ minLength: 1, maxLength: 24, alphabet: 'a<b>c:d"e/f\\g|h?i*j中' });
  property('模板字面量非法字符清洗', tuple([tpl, pick(['mp3', 'flac', 'MP4'])]), ([template, ext]) => {
    const name = sanitizeFilename(renderFileName(template, { title: 't', artist: 'a' }, ext));
    assert.ok(!ILLEGAL.test(name), `非法字符残留: ${JSON.stringify(template)} → ${JSON.stringify(name)}`);
    assert.match(name, /\.[a-zA-Z0-9]{1,10}$/, `扩展名缺失: ${JSON.stringify(template)} → ${JSON.stringify(name)}`);
  }, { seed: 20261235, runs: 300 });
});

test('性质：目录模板的每一段都合法、保留名被绕开、长度受限', () => {
  property('renderPathSegments 段不变量', tuple([dirty, SONG]), ([pattern, song]) => {
    const segs = renderPathSegments(pattern, song, { now: new Date('2026-01-15T12:00:00') });
    for (const seg of segs) {
      assert.ok(seg.length > 0 && seg.length <= 100, `段长度越界: ${JSON.stringify(seg)}`);
      assert.ok(!ILLEGAL.test(seg), `段含非法字符: ${JSON.stringify(seg)}`);
      assert.ok(!hasControl(seg), `段含控制字符: ${JSON.stringify(seg)}`);
      assert.ok(seg !== '.' && seg !== '..', `危险段: ${JSON.stringify(seg)}`);
      assert.ok(!/[.\s]$/.test(seg), `段以点或空格结尾: ${JSON.stringify(seg)}`);
      assert.ok(!RESERVED.test(seg), `保留设备名段: ${JSON.stringify(seg)}`);
    }
  }, { seed: 20261236, runs: 300 });
});

test('性质：planDownloadDir 永远不逃出下载根目录', () => {
  const root = path.join(os.tmpdir(), 'lanyue-prop-root');
  const roots = pick([root, root.replace(/\\/g, '/')]);
  property('下载目录规划越界不变量', tuple([dirty, SONG, roots]), ([pattern, song, saveDir]) => {
    const plan = planDownloadDir({ subpath: pattern }, saveDir, song, { now: new Date('2026-01-15T12:00:00') });
    assert.ok(isInsideDir(saveDir, plan.dir), `逃出根目录: ${JSON.stringify(pattern)} → ${plan.dir}`);
    if (!plan.applied) assert.equal(plan.dir, path.resolve(saveDir), '未应用模板时应回落根目录');
    else assert.ok(plan.reason === '', `applied 时应无 reason: ${plan.reason}`);
  }, { seed: 20261237, runs: 300 });
});

test('性质：同名冲突后缀不注入路径、不丢扩展名，且不同歌曲得到不同名字', () => {
  const baseName = string({ minLength: 1, maxLength: 12, alphabet: 'abcXYZ0123 -_中' });
  const ext = pick(['mp3', 'flac', 'm4a']);
  const src = record({ source: dirty, id: dirty });
  const other = record({ source: dirty, id: dirty });
  property('allocateDownloadFileName 不变量', tuple([baseName, ext, src, other]), ([base, e, a, b]) => {
    const fileName = sanitizeFilename(`${base}.${e}`);
    const plain = allocateDownloadFileName(fileName, a, {});
    assert.equal(plain, fileName, '没有冲突时不应改名');
    const paid = allocateDownloadFileName(fileName, a, { sameName: true });
    assert.ok(paid.startsWith(base), `冲突后缀不应改主干: ${paid}`);
    assert.ok(paid.endsWith(`.${e}`), `冲突后缀丢失扩展名: ${paid}`);
    const tag = paid.slice(base.length, paid.length - e.length - 1);
    assert.ok(!ILLEGAL.test(tag), `冲突后缀含路径/非法字符: ${JSON.stringify(tag)}`);
    const aTag = `${a.source}-${a.id}`.replace(/[\\/:*?"<>|]/g, '_').slice(0, 60);
    const bTag = `${b.source}-${b.id}`.replace(/[\\/:*?"<>|]/g, '_').slice(0, 60);
    if (aTag !== bTag) {
      const otherName = allocateDownloadFileName(fileName, b, { sameName: true });
      assert.notEqual(paid, otherName, `不同歌曲拿到同一个冲突名: ${aTag} vs ${bTag}`);
    }
  }, { seed: 20261238, runs: 300 });
});

test('性质：isInside 对任意子路径为真，前缀碰撞与越级为假', () => {
  const seg = string({ minLength: 1, maxLength: 8, alphabet: 'abcXYZ0123_-' });
  property('isInside 包含判据', array(seg, { min: 1, max: 4 }), (segs) => {
    const base = path.join(os.tmpdir(), 'lanyue-base');
    const child = path.join(base, ...segs);
    assert.equal(isInside(base, child), true, `子路径被误判越界: ${child}`);
    assert.equal(isInside(base, base + 'X'), false, '前缀碰撞必须判越界');
    assert.equal(isInside(base, path.dirname(base)), false, '父目录必须判越界');
    const rel = path.relative(base, child);
    assert.ok(rel && !rel.startsWith('..') && !path.isAbsolute(rel));
  }, { seed: 20261239, runs: 200 });
});
