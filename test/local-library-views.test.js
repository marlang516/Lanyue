/**
 * 本地曲库多视图（歌曲 / 专辑 / 歌手 / 文件夹）+ 格式补齐
 *
 * 覆盖三块：
 *   1. 格式表：OPUS / AIFF / APE 能被扫描收录；内核解不了的格式有独立判定；
 *   2. 聚合纯函数：专辑 / 歌手 / 文件夹分组与封面网格窗口计算（含 1000 首规模）；
 *   3. 播放前拦截：内核解不了的本地文件给出明确提示，而不是让 <audio> 抛泛泛错误。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import { readFileSync } from 'node:fs';
import { register } from 'node:module';

const hookSrc = readFileSync(new URL('./search-failed-notice.test.js', import.meta.url), 'utf8');
const hookMatch = hookSrc.match(/const HOOK = (`[\s\S]*?`)\s*;/);
if (!hookMatch) throw new Error('找不到 JSON/TS 加载钩子');
const HOOK = vm.runInNewContext(hookMatch[1]);
register('data:text/javascript,' + encodeURIComponent(HOOK), { parentURL: import.meta.url });

const { scanDirectory, estimateDuration } = await import('../src/utils/localLibrary.js');
const formats = await import('../src/shared/audioFormats.mjs');
const {
  groupByAlbum, groupByArtist, groupByFolder, splitArtists, buildGroups,
  relativeFolder, computeGridWindow,
} = await import('../src/renderer/app/core/libraryGroups.ts');
const { createPlayableResolver } = await import('../src/renderer/app/core/wire.ts');
const { setTranslate } = await import('../src/renderer/app/core/translate.ts');

function song(over = {}) {
  const { filePath = '', ...rest } = over;
  const ext = rest.ext || path.extname(filePath);
  return {
    filePath,
    ext,
    title: rest.title || path.basename(filePath || 'untitled'),
    artist: rest.artist ?? '',
    album: rest.album ?? '',
    cover: rest.cover ?? '',
    fileSize: rest.fileSize ?? 1000,
    durationMs: rest.durationMs ?? 180000,
    ...rest,
  };
}

/* ── 1. 格式表 ─────────────────────────────────────────── */

test('格式表补齐 OPUS / AIFF / APE，扫描目录能收录它们', async () => {
  for (const ext of ['.opus', '.aiff', '.aif', '.ape']) {
    assert.equal(formats.AUDIO_EXTS.has(ext), true, `${ext} 应在扫描格式表里`);
  }
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ly-formats-'));
  try {
    for (const name of ['a.mp3', 'b.opus', 'c.aiff', 'd.aif', 'e.ape', 'readme.txt']) {
      fs.writeFileSync(path.join(dir, name), 'x');
    }
    const found = (await scanDirectory(dir)).map((p) => path.basename(p)).sort();
    assert.deepEqual(found, ['a.mp3', 'b.opus', 'c.aiff', 'd.aif', 'e.ape']);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('内核不能解码的格式单独判定（APE / AIFF / WMA 拦，OPUS / FLAC 放行）', () => {
  for (const ext of ['ape', '.APE', '.aiff', '.aif', 'wma']) {
    assert.equal(formats.isUndecodableExt(ext), true, `${ext} 应判为内核不可解码`);
  }
  for (const ext of ['opus', '.flac', '.mp3', '.m4a', '.ogg', '.wav', '']) {
    assert.equal(formats.isUndecodableExt(ext), false, `${ext} 不应被判为不可解码`);
  }
  assert.equal(formats.isUndecodablePath('D:\\Music\\A\\x.APE'), true);
  assert.equal(formats.isUndecodablePath('D:/Music/A/x.opus'), false);
  assert.equal(formats.extOf('D:\\Music\\A\\x.OPUS'), '.opus');
});

test('拖入导入 / 文件关联清单与扫描清单同源（OPUS / AIFF / APE 也能拖入与关联）', async () => {
  const { AUDIO_EXTENSIONS, isAudioExt } = await import('../src/shared/audioExtensions.js');
  for (const ext of ['.opus', '.aiff', '.aif', '.ape']) {
    assert.equal(AUDIO_EXTENSIONS.includes(ext), true, `${ext} 应进入文件关联/拖入清单`);
    assert.equal(isAudioExt(`song${ext}`), true, `${ext} 文件应被认作音频`);
  }
  assert.equal(isAudioExt('cover.jpg'), false);
});

test('时长估算对新格式不再全走 192kbps 默认值', () => {
  const size = 4 * 1024 * 1024;
  assert.equal(estimateDuration('a.ape', '.ape', size), Math.round((size * 8) / 800000 * 1000));
  assert.equal(estimateDuration('a.opus', '.opus', size), Math.round((size * 8) / 128000 * 1000));
  assert.equal(estimateDuration('a.aiff', '.aiff', size), Math.round((size * 8) / 1411000 * 1000));
});

/* ── 2. 聚合纯函数 ─────────────────────────────────────── */

test('专辑分组：同名不同歌手分开；未知专辑沉底；封面取首张非空', () => {
  const songs = [
    song({ filePath: 'D:/m/1.mp3', album: '叶惠美', artist: '周杰伦', cover: '', fileSize: 10 }),
    song({ filePath: 'D:/m/2.mp3', album: '叶惠美', artist: '周杰伦', cover: 'data:cover2', fileSize: 20 }),
    song({ filePath: 'D:/m/3.mp3', album: '叶惠美', artist: '翻唱歌手', cover: 'data:other', fileSize: 30 }),
    song({ filePath: 'D:/m/4.mp3', album: '', artist: '某人', fileSize: 40 }),
  ];
  const groups = groupByAlbum(songs);
  const zh = groups.find((g) => g.title === '叶惠美' && g.subtitle === '周杰伦');
  assert.ok(zh, '周杰伦的叶惠美应成组');
  assert.equal(zh.count, 2);
  assert.equal(zh.size, 30);
  assert.equal(zh.cover, 'data:cover2');
  assert.equal(groups.find((g) => g.subtitle === '翻唱歌手').count, 1);
  assert.equal(groups[groups.length - 1].title, '', '未知专辑沉底');
  assert.equal(groups[groups.length - 1].count, 1);
});

test('歌手分组：常见合唱分隔拆开、逗号与 & 不拆；未知歌手单独成桶', () => {
  assert.deepEqual(splitArtists('周杰伦 / 费玉清'), ['周杰伦', '费玉清']);
  assert.deepEqual(splitArtists('A feat. B'), ['A', 'B']);
  assert.deepEqual(splitArtists('Earth, Wind & Fire'), ['Earth, Wind & Fire']);
  assert.deepEqual(splitArtists(''), []);

  const songs = [
    song({ filePath: 'D:/m/1.mp3', artist: '周杰伦 / 费玉清' }),
    song({ filePath: 'D:/m/2.mp3', artist: '周杰伦' }),
    song({ filePath: 'D:/m/3.mp3', artist: '' }),
  ];
  const groups = groupByArtist(songs);
  const jay = groups.find((g) => g.title === '周杰伦');
  const fei = groups.find((g) => g.title === '费玉清');
  assert.equal(jay.count, 2, '合唱曲同时计入两位歌手');
  assert.equal(fei.count, 1);
  const unknown = groups.find((g) => g.title === '');
  assert.ok(unknown);
  assert.equal(unknown.count, 1);
  assert.equal(groups[groups.length - 1].title, '', '未知歌手沉底');
});

test('文件夹分组：按所在目录聚合，标题是相对曲库根目录的路径', () => {
  assert.equal(relativeFolder('D:\\Music\\周杰伦\\叶惠美', 'D:\\Music'), '周杰伦/叶惠美');
  assert.equal(relativeFolder('D:\\Music', 'D:\\Music\\'), '');
  assert.equal(relativeFolder('E:\\Other', 'D:\\Music'), 'E:/Other');

  const songs = [
    song({ filePath: 'D:/Music/周杰伦/叶惠美/01.mp3', fileSize: 100 }),
    song({ filePath: 'D:/Music/周杰伦/叶惠美/02.flac', fileSize: 200 }),
    song({ filePath: 'D:/Music/根目录.mp3', fileSize: 50 }),
    song({ filePath: 'E:/Elsewhere/x.opus', fileSize: 70 }),
  ];
  const groups = groupByFolder(songs, 'D:/Music');
  const albumDir = groups.find((g) => g.title === '周杰伦/叶惠美');
  assert.ok(albumDir);
  assert.equal(albumDir.count, 2);
  assert.equal(albumDir.size, 300);

  const root = groups.find((g) => g.title === 'Music');
  assert.ok(root, '曲库根目录下的曲子按根目录名成组');
  assert.equal(root.count, 1);

  const outside = groups.find((g) => g.title === 'E:/Elsewhere');
  assert.ok(outside, '不在曲库根下的目录退回绝对路径');
  assert.equal(outside.count, 1);
});

test('buildGroups 分派 + 1000 首聚合规模', () => {
  assert.deepEqual(buildGroups('songs', []), []);
  const songs = Array.from({ length: 1000 }, (_, i) => song({
    filePath: `D:/Music/艺人${i % 20}/专辑${i % 100}/${i}.mp3`,
    title: `歌${i}`,
    artist: `艺人${i % 20}`,
    album: `专辑${i % 100}`,
    fileSize: 1024,
  }));
  const t0 = Date.now();
  const albums = buildGroups('albums', songs, 'D:/Music');
  const artists = buildGroups('artists', songs, 'D:/Music');
  const folders = buildGroups('folders', songs, 'D:/Music');
  const elapsed = Date.now() - t0;
  assert.equal(albums.length, 100);
  assert.equal(albums.reduce((n, g) => n + g.count, 0), 1000);
  assert.equal(artists.length, 20);
  assert.equal(folders.length, 100);
  assert.equal(folders.reduce((n, g) => n + g.count, 0), 1000);
  assert.ok(elapsed < 1000, `1000 首聚合耗时 ${elapsed}ms 超出预算`);
});

test('封面网格窗口计算：只渲染可视区附近的行，边界安全', () => {
  assert.deepEqual(computeGridWindow({ scrollTop: 0, viewportHeight: 600, rowHeight: 200, columns: 4, total: 0 }),
    { startRow: 0, endRow: 0, start: 0, end: 0, totalHeight: 0 });
  assert.deepEqual(computeGridWindow({ scrollTop: 0, viewportHeight: 600, rowHeight: 0, columns: 4, total: 10 }),
    { startRow: 0, endRow: 0, start: 0, end: 0, totalHeight: 0 });

  // 1000 张卡片 / 4 列 / 行高 200 → 250 行，滚到第 120 行时只给出附近几行
  const w = computeGridWindow({ scrollTop: 24000, viewportHeight: 600, rowHeight: 200, columns: 4, total: 1000, overscan: 2 });
  assert.equal(w.totalHeight, 250 * 200);
  assert.equal(w.startRow, 118);
  assert.equal(w.endRow, 125);
  assert.equal(w.start, 118 * 4);
  assert.equal(w.end, 125 * 4);
  assert.ok(w.end - w.start < 40, '窗口只渲染可视行 + overscan');

  // 滚过末尾时夹回最后一屏，不越界
  const tail = computeGridWindow({ scrollTop: 999999, viewportHeight: 600, rowHeight: 200, columns: 4, total: 1000, overscan: 2 });
  assert.equal(tail.endRow, 250);
  assert.ok(tail.end <= 1000);
  assert.ok(tail.startRow >= 0);

  // columns 非法（0 / NaN）按 1 列处理
  const one = computeGridWindow({ scrollTop: 0, viewportHeight: 400, rowHeight: 100, columns: 0, total: 5 });
  assert.equal(one.endRow, 4);
  assert.equal(one.end, 4);
});

/* ── 3. 播放前拦截不支持格式 ───────────────────────────── */

test('内核解不了的本地格式返回明确提示，可解码格式照常返回 file URL', async () => {
  const calls = [];
  const resolve = createPlayableResolver({
    async invoke(method) {
      calls.push(method);
      throw new Error('不应走到取流：' + method);
    },
  });
  setTranslate((key, params) => `T:${key}:${params && params.ext ? params.ext : ''}`);
  try {
    const ape = await resolve({ id: '1', source: 'local', filePath: 'D:/a/song.ape' }, 'lossless');
    assert.equal(ape.error, 'T:local.unsupportedFormat:APE');
    assert.equal(ape.fileUrl, undefined);

    const aiff = await resolve({ id: '2', source: 'local', filePath: 'D:/a/song.aiff' }, 'lossless');
    assert.equal(aiff.error, 'T:local.unsupportedFormat:AIFF');

    const opus = await resolve({ id: '3', source: 'local', filePath: 'D:/a/song.opus' }, 'lossless');
    assert.equal(opus.fileUrl, 'file://D:/a/song.opus');
    assert.equal(opus.source, 'local');
    assert.equal(calls.length, 0);

    // 本地同曲回退（degradedLocal）同样过格式闸门，不能绕过上面的判定
    const fallback = createPlayableResolver({
      async invoke() {
        return { url: 'file://D:/a/song.ape', source: 'local', degradedLocal: true };
      },
    });
    const degraded = await fallback({ id: '9', source: 'qq', title: '晴天' }, 'standard');
    assert.equal(degraded.error, 'T:local.unsupportedFormat:APE');
    assert.equal(degraded.fileUrl, undefined);

    const fallbackOk = createPlayableResolver({
      async invoke() {
        return { url: 'file://D:/a/song.opus', source: 'local', degradedLocal: true };
      },
    });
    const degradedOk = await fallbackOk({ id: '10', source: 'qq', title: '晴天' }, 'standard');
    assert.equal(degradedOk.fileUrl, 'file://D:/a/song.opus');
    assert.equal(degradedOk.degradedLocal, true);
  } finally {
    setTranslate((key) => key);
  }
});

/* ── 4. 视图接线静态门禁 ───────────────────────────────── */

test('曲库视图接线了四视图切换、网格组件与不支持格式提示', () => {
  const read = (rel) => readFileSync(new URL(rel, import.meta.url), 'utf8');
  const view = read('../src/renderer/app/views/LibraryView.vue');
  for (const id of ["'albums'", "'artists'", "'folders'"]) assert.ok(view.includes(id), `视图缺少 ${id}`);
  assert.match(view, /LIBRARY_VIEWS/);
  assert.match(view, /LibraryGrid/);
  assert.match(view, /local\.unsupportedFormat/);
  assert.match(view, /t\('library\.tabFiles'\)/);

  const grid = read('../src/renderer/app/components/data/LibraryGrid.vue');
  assert.match(grid, /computeGridWindow/);

  const store = read('../src/renderer/app/stores/library.ts');
  assert.match(store, /buildGroups/);
  assert.match(store, /visibleSongs/);

  const table = read('../src/renderer/app/components/data/LocalSongTable.vue');
  assert.match(table, /isUndecodableExt/);
  assert.match(table, /local\.unsupportedFormat/);

  const zh = JSON.parse(read('../src/renderer/app/core/lang/zh.json'));
  const en = JSON.parse(read('../src/renderer/app/core/lang/en.json'));
  for (const key of ['local.viewSongs', 'local.viewAlbums', 'local.viewArtists', 'local.viewFolders', 'local.unsupportedFormat', 'local.unknownAlbum']) {
    assert.ok(zh[key], `zh 缺少 ${key}`);
    assert.ok(en[key], `en 缺少 ${key}`);
  }
  assert.ok(zh['local.unsupportedFormat'].includes('{ext}'));
  assert.ok(en['local.unsupportedFormat'].includes('{ext}'));
});
