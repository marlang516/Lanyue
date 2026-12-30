/**
 * 性质测试：本地文件 URL 编码与本地曲目 id 去路径化。
 *
 * 对应历史修复：文件名带 # / ? / % 时本地播放找不到文件（1.1.1）、
 * 本地歌曲 id 从绝对路径改成 SHA-1 哈希（1.1.3 安全加固，「不再把磁盘路径
 * 写进收藏、歌单和云同步」）。
 *   P1 fileUrl：任意含 # ? % 空格/中文的路径编码后，URL 解析不再切出 hash/search，
 *      解码路径与规范化后的原路径逐字相等；
 *   P2 localTrackId：恒为 l+16 位 hex，不含路径分隔符/盘符，哈希与 node:crypto 一致；
 *   P3 迁移幂等：同一首歌迁移两次结果与引用都不变，且不改入参。
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');

const { property, string, tuple, pick } = require('./helpers/property');
const { fileUrlFromPath } = require('../src/shared/fileUrl.mjs');
const {
  sha1Hex,
  localTrackId,
  migrateLocalSong,
  migrateLocalSongIds,
} = require('../src/shared/localTrackId.mjs');

const segment = string({
  minLength: 0,
  maxLength: 14,
  alphabet: 'abcXYZ0123 #?%[](){}中文日本語-_@!$&\'',
});

test('性质：fileUrlFromPath 编码后 # / ? / % 都留在路径里且可无损解码', () => {
  property('fileUrl 无损往返', tuple([segment, segment]), ([a, b]) => {
    const p = `/music/${a}/${b}.mp3`;
    const url = fileUrlFromPath(p);
    assert.ok(!url.includes('?'), `? 未编码: ${url}`);
    const u = new URL(url);
    assert.equal(u.hash, '', `# 变成了片段: ${url}`);
    assert.equal(u.search, '', `? 变成了查询: ${url}`);
    assert.equal(decodeURIComponent(u.pathname), p, `路径解码不一致: ${url}`);
  }, { seed: 20261260, runs: 300 });
});

test('性质：Windows 路径的分隔符统一为斜杠且同样可解码', () => {
  property('fileUrl 反斜杠归一', tuple([segment, segment]), ([a, b]) => {
    const p = `C:\\Music\\${a}\\${b}.flac`;
    const url = fileUrlFromPath(p);
    const u = new URL(url);
    assert.equal(decodeURIComponent(u.pathname), `/C:/Music/${a}/${b}.flac`);
  }, { seed: 20261261, runs: 200 });
});

test('性质：本地曲目 id 形状固定、与路径无关且哈希与 node:crypto 一致', () => {
  property('localTrackId 不变量', tuple([string({ minLength: 1, maxLength: 30, alphabet: 'abcXYZ0123 \\/:_-.中文' }), pick([true, false])]), ([p, win]) => {
    const path = win ? `D:\\Music\\${p}.mp3` : `/home/u/${p}.mp3`;
    const id = localTrackId(path);
    assert.match(id, /^l[0-9a-f]{16}$/, `id 形状异常: ${id}`);
    assert.ok(!/[\\/:]/.test(id), `id 夹带路径字符: ${id}`);
    assert.equal(id, localTrackId(path), '同路径必须得到同 id（确定性）');
    const expected = 'l' + crypto.createHash('sha1').update(path).digest('hex').slice(0, 16);
    assert.equal(id, expected, '纯 JS SHA-1 与 node:crypto 不一致');
    assert.equal(sha1Hex(path), crypto.createHash('sha1').update(path).digest('hex'));
  }, { seed: 20261262, runs: 200 });
});

test('性质：本地曲目迁移幂等且不改入参', () => {
  property('migrateLocalSong 幂等', tuple([string({ minLength: 1, maxLength: 24, alphabet: 'abcXYZ0123 \\/:_-.中文' }), pick([true, false])]), ([p, pathLike]) => {
    const filePath = `C:\\Music\\${p}.mp3`;
    const original = { source: 'local', id: pathLike ? filePath : 'already-safe', title: p, filePath };
    const snapshot = { ...original };
    const once = migrateLocalSong(original);
    assert.deepEqual(original, snapshot, '迁移不得修改入参');
    if (pathLike) assert.equal(once.id, localTrackId(filePath), '迁移后 id 应等于路径哈希');
    else assert.equal(once, original, '非路径形 id 应原引用返回');
    const twice = migrateLocalSong(once);
    assert.equal(twice, once, '已迁移的条目应原引用返回');
    const playlists = [{ id: 'pl1', songs: [original] }];
    const m1 = migrateLocalSongIds(playlists);
    const m2 = migrateLocalSongIds(m1.playlists);
    assert.equal(m2.changed, false, '第二次迁移不应再报告变更');
  }, { seed: 20261263, runs: 200 });
});
