import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';

const require = createRequire(import.meta.url);

/**
 * 封面缩略图（M-8）：内嵌封面必须压到索引能承受的大小。
 *
 * 纯 Node 下没有 electron.nativeImage，走的是「原图 ≤ 48KB 才保留」的兜底
 * 分支 —— 本文件钉的就是这条：宁可没有封面，也不让索引随曲库单调膨胀。
 */
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const thumb = await import(pathToFileURL(path.join(ROOT, 'src/utils/coverThumb.js')).href);
const { toCoverThumb, isOversizedDataCover, MAX_COVER_DATAURL_CHARS } = thumb;

const bigDataUrl = () => 'data:image/jpeg;base64,' + 'A'.repeat(MAX_COVER_DATAURL_CHARS);
const smallDataUrl = () => 'data:image/jpeg;base64,' + 'A'.repeat(200);

test('小图（≤48KB）原样转成 data URL，且保留声明的 mime', () => {
  const out = toCoverThumb(Buffer.alloc(1024, 1), 'image/png');
  assert.ok(out && out.startsWith('data:image/png;base64,'), '小图应保留为 data URL');
});

test('大图在拿不到 nativeImage 时被丢弃（不是把索引撑爆）', () => {
  assert.equal(toCoverThumb(Buffer.alloc(200 * 1024, 2), 'image/jpeg'), null,
    '200KB 原图在没有缩放能力时必须返回 null');
});

test('空数据/非图片不产生 data URL', () => {
  assert.equal(toCoverThumb(Buffer.alloc(0), 'image/jpeg'), null);
  assert.equal(toCoverThumb(null, 'image/jpeg'), null);
});

test('isOversizedDataCover 只认超预算的 data:，不误伤远程 URL', () => {
  assert.equal(isOversizedDataCover(bigDataUrl()), true);
  assert.equal(isOversizedDataCover(smallDataUrl()), false);
  assert.equal(isOversizedDataCover('https://cdn.example/cover.jpg'), false);
  assert.equal(isOversizedDataCover(''), false);
});

test('索引加载时丢弃超预算封面，小封面与远程 URL 原样保留', async () => {
  delete require.cache[require.resolve(path.join(ROOT, 'src/utils/libraryIndex.js'))];
  const libraryIndex = require(path.join(ROOT, 'src/utils/libraryIndex.js'));
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cover-index-'));
  try {
    libraryIndex.init(dir);
    fs.writeFileSync(path.join(dir, 'library-index.json'), JSON.stringify({
      dirPath: dir,
      lastScan: 1,
      songs: [
        { filePath: path.join(dir, 'a.mp3'), title: 'A', cover: bigDataUrl() },
        { filePath: path.join(dir, 'b.mp3'), title: 'B', cover: smallDataUrl() },
        { filePath: path.join(dir, 'c.mp3'), title: 'C', cover: 'https://cdn.example/c.jpg' },
      ],
    }), 'utf8');

    const idx = await libraryIndex.loadIndex();
    assert.equal(idx.songs[0].cover, '', '超预算封面必须被就地丢弃');
    assert.equal(idx.songs[1].cover, smallDataUrl(), '小封面不受影响');
    assert.equal(idx.songs[2].cover, 'https://cdn.example/c.jpg', '远程 URL 不参与该判据');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});