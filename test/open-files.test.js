/**
 * 文件关联 + 拖拽导入：
 *   - 共享音频扩展名清单 ↔ 打包配置 fileAssociations 一致
 *   - argv / second-instance / open-file 的路径挑选与去重
 *   - pending → drain → 实时推送的状态机
 *   - import-audio-files 的校验与元数据映射（不写盘、不枚举目录）
 */
'use strict';

const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { EventEmitter } = require('node:events');

const { AUDIO_EXTENSIONS, isAudioExt } = require('../src/shared/audioExtensions');
const { isAudioPath, extractAudioPaths, createOpenFiles } = require('../src/main/openFiles');
const { importAudioFiles } = require('../src/main/importAudioFiles');
const CONFIG = require('../build/config.cjs');

const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'lanyue-open-files-'));
test.after(() => {
  try { fs.rmSync(tmpRoot, { recursive: true, force: true }); } catch (_e) { /* ignore */ }
});

test('打包配置为每种可导入音频格式声明文件关联', () => {
  const assoc = Array.isArray(CONFIG.fileAssociations) ? CONFIG.fileAssociations : [];
  const exts = assoc.map((a) => String(a.ext || '').toLowerCase()).sort();
  assert.deepStrictEqual(exts, AUDIO_EXTENSIONS.map((e) => e.slice(1)).sort());
  for (const a of assoc) {
    assert.ok(a.name && a.description, `${a.ext}: 缺少 name/description`);
    assert.strictEqual(a.role, 'Viewer');
  }
});

test('isAudioExt / isAudioPath：只认音频扩展名，拒绝 URI 与空值', () => {
  assert.strictEqual(isAudioExt('song.mp3'), true);
  assert.strictEqual(isAudioExt('SONG.FLAC'), true);
  assert.strictEqual(isAudioExt('noext'), false);
  assert.strictEqual(isAudioExt('cover.jpg'), false);
  assert.strictEqual(isAudioPath('C:\\Music\\a.mp3'), true);
  assert.strictEqual(isAudioPath('file:///C:/Music/a.mp3'), false);
  assert.strictEqual(isAudioPath(''), false);
  assert.strictEqual(isAudioPath(null), false);
});

test('extractAudioPaths：过滤标志/非音频/不存在项并去重', () => {
  const a = path.join(tmpRoot, 'a.mp3');
  const b = path.join(tmpRoot, 'b.flac');
  const jpg = path.join(tmpRoot, 'cover.jpg');
  const missing = path.join(tmpRoot, 'missing.wav');
  const exists = new Set([a, b, jpg]);
  const argv = [
    'C:\\Apps\\Lanyue.exe', '--no-sandbox', '.', a, b, jpg, missing, a, 'file:///x.mp3', '',
  ];
  const got = extractAudioPaths(argv, { isFile: (p) => exists.has(p), appPath: 'C:\\Apps' });
  assert.deepStrictEqual(got, [a, b]);
});

test('extractAudioPaths：相对路径按 workingDirectory 解析', () => {
  const rel = path.join('music', 'x.mp3');
  const abs = path.resolve(tmpRoot, rel);
  const got = extractAudioPaths(['x.mp3', rel], { cwd: tmpRoot, isFile: (p) => p === abs });
  assert.deepStrictEqual(got, [abs]);
});

test('openFiles 状态机：就绪前积压，drain 只交付一次，就绪后实时推送', () => {
  const app = new EventEmitter();
  const sent = [];
  const ctrl = createOpenFiles({ app, logger: { warn() {} }, send: (p) => sent.push(p) });
  const a = path.join(tmpRoot, 'a.mp3');
  const b = path.join(tmpRoot, 'b.mp3');

  ctrl.queuePaths([a, a, path.join(tmpRoot, 'note.txt')]);
  assert.deepStrictEqual(sent, [], '渲染层未就绪前不推送');
  assert.deepStrictEqual(ctrl.drain(), [a]);
  assert.deepStrictEqual(ctrl.drain(), [], 'pending 只能交付一次');

  ctrl.queuePaths([b]);
  assert.deepStrictEqual(sent, [{ paths: [b] }]);
});

test('openFiles reset：渲染层刷新期间挂起推送，等新渲染层 drain 认领', () => {
  const app = new EventEmitter();
  const sent = [];
  const ctrl = createOpenFiles({ app, logger: { warn() {} }, send: (p) => sent.push(p) });
  const a = path.join(tmpRoot, 'r1.mp3');
  const b = path.join(tmpRoot, 'r2.mp3');
  ctrl.drain();
  ctrl.reset();
  ctrl.queuePaths([a]);
  assert.deepStrictEqual(sent, [], '刷新期间不直接推送');
  assert.deepStrictEqual(ctrl.drain(), [a]);
  ctrl.queuePaths([b]);
  assert.deepStrictEqual(sent, [{ paths: [b] }]);
});

test('openFiles 接管 macOS open-file 事件并 preventDefault', () => {
  const app = new EventEmitter();
  const sent = [];
  const ctrl = createOpenFiles({ app, logger: { warn() {} }, send: (p) => sent.push(p) });
  const a = path.join(tmpRoot, 'mac.mp3');
  let prevented = false;
  app.emit('open-file', { preventDefault() { prevented = true; } }, a);
  assert.strictEqual(prevented, true);
  assert.deepStrictEqual(ctrl.drain(), [a]);
});

test('second-instance 命令行路径进入 pending', () => {
  const app = new EventEmitter();
  const ctrl = createOpenFiles({ app, logger: { warn() {} }, send() {} });
  const a = path.join(tmpRoot, 'inst.mp3');
  const exists = new Set([a]);
  ctrl.queueArgv(['app.exe', a], { isFile: (p) => exists.has(p) });
  assert.deepStrictEqual(ctrl.drain(), [a]);
});

test('importAudioFiles：解析有效文件、跳过非音频/重复/空文件，并合成本地曲目字段', async () => {
  const good = path.join(tmpRoot, 'good.mp3');
  const empty = path.join(tmpRoot, 'empty.mp3');
  const jpg = path.join(tmpRoot, 'x.jpg');
  const missing = path.join(tmpRoot, 'nope.mp3');
  fs.writeFileSync(good, Buffer.from('ID3fake'));
  fs.writeFileSync(empty, Buffer.alloc(0));
  fs.writeFileSync(jpg, Buffer.from('jpg'));

  const calls = [];
  const r = await importAudioFiles(
    [good, good, empty, jpg, missing, 42, 'file:///x.mp3'],
    {
      readAudioMetadata: async (p) => {
        calls.push(p);
        return { filePath: p, title: '晴天', artist: '周杰伦', durationMs: 269000, ext: '.mp3' };
      },
    },
  );
  assert.strictEqual(calls.length, 1);
  assert.strictEqual(r.songs.length, 1);
  assert.strictEqual(r.ignored, 6);
  const s = r.songs[0];
  assert.strictEqual(s.source, 'local');
  assert.strictEqual(s.filePath, path.resolve(good));
  assert.strictEqual(s.duration, 269000);
  assert.match(s.id, /^l[0-9a-f]{16}$/, '本地 id 必须是去路径化哈希');
});

test('importAudioFiles：元数据读取报错计为 ignored，不抛出', async () => {
  const bad = path.join(tmpRoot, 'bad.mp3');
  fs.writeFileSync(bad, Buffer.from('broken'));
  const r = await importAudioFiles([bad], {
    readAudioMetadata: async () => { throw new Error('decode failed'); },
    logger: { warn() {} },
  });
  assert.deepStrictEqual(r, { songs: [], ignored: 1 });
});

test('importAudioFiles：超过上限的条目计入 ignored', async () => {
  const r = await importAudioFiles(new Array(205).fill(''), { readAudioMetadata: async () => ({}) });
  assert.strictEqual(r.songs.length, 0);
  assert.strictEqual(r.ignored, 205);
});

test('importedLibrary：按 filePath 去重、覆盖旧条目并落盘可再读', async () => {
  const lib = require('../src/utils/importedLibrary');
  const dir = path.join(tmpRoot, 'userdata');
  fs.mkdirSync(dir, { recursive: true });
  lib.init(dir);
  const a = path.join(tmpRoot, 'imp-a.mp3');
  const b = path.join(tmpRoot, 'imp-b.mp3');
  await lib.add([{ filePath: a, title: '旧' }, { filePath: b, title: 'B' }]);
  const r = await lib.add([{ filePath: a, title: '新' }, { filePath: b, title: 'B' }]);
  assert.strictEqual(r.added, 0);
  assert.strictEqual(r.total, 2);
  const songs = await lib.load();
  assert.strictEqual(songs.length, 2);
  assert.strictEqual(songs.find((s) => s.filePath === a).title, '新');
});

test('importedLibrary：并发 add 串行合并且 remove 可移除记录', async () => {
  const lib = require('../src/utils/importedLibrary');
  const dir = path.join(tmpRoot, 'userdata2');
  fs.mkdirSync(dir, { recursive: true });
  lib.init(dir);
  const a = path.join(tmpRoot, 'cc-a.mp3');
  const b = path.join(tmpRoot, 'cc-b.mp3');
  await Promise.all([
    lib.add([{ filePath: a, title: 'A' }]),
    lib.add([{ filePath: b, title: 'B' }]),
  ]);
  const songs = await lib.load();
  assert.strictEqual(songs.length, 2, '并发 add 不允许互相覆盖');
  const r = await lib.remove(a);
  assert.strictEqual(r.removed, 1);
  const after = await lib.load();
  assert.deepStrictEqual(after.map((s) => s.filePath), [b]);
});

test('deleteFile 成功后同步移除导入曲库记录', async () => {
  const register = require('../src/main/ipc/library/domain/files');
  const removed = [];
  const domain = register({
    fs: { exists: async () => true },
    relink: {},
    logger: { warn() {} },
    trashItem: async () => {},
    importedLibrary: { remove: async (p) => { removed.push(p); } },
  });
  const r = await domain.deleteFile('C:/M/x.mp3');
  assert.strictEqual(r.success, true);
  assert.deepStrictEqual(removed, ['C:/M/x.mp3']);
});

test('曲库读取合并导入曲目并按路径去重（扫描结果优先）', async () => {
  const register = require('../src/main/ipc/library/domain/scan');
  const domain = register({
    fs: {},
    localLibrary: {},
    libraryIndex: {
      loadIndex: async () => ({ songs: [{ filePath: 'C:/M/a.mp3', title: '扫描' }], dirPath: 'C:/M', lastScan: 1 }),
    },
    fileRelink: {},
    logger: { warn() {} },
    setLibraryWatchDir() {},
    importedLibrary: {
      load: async () => [
        { filePath: 'C:/M/a.mp3', title: '导入重复' },
        { filePath: 'D:/Other/b.mp3', title: '导入独有' },
      ],
    },
  });
  const r = await domain.loadLibraryIndex();
  assert.strictEqual(r.songs.length, 2);
  assert.strictEqual(r.songs.filter((s) => s.filePath === 'C:/M/a.mp3').length, 1);
  assert.strictEqual(r.songs[0].title, '扫描');
  assert.ok(r.songs.some((s) => s.filePath === 'D:/Other/b.mp3'));
});
