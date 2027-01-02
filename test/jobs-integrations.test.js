'use strict';

/**
 * 统一 job 层（src/main/jobs.js）的三个接入者：
 *   - cloudSync（utils/cloudSyncCore.js 的 syncOnce）
 *   - 曲库扫描（main/ipc/library/domain/scan.js）
 *   - 批量歌词（main/ipc/library/domain/lyrics.js 的 fetchBatch）
 *
 * 每处都覆盖：可取消（真停下、不留半成品）、进度推进、终态错误走 fail 形状。
 */

const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const { createJobManager } = require(path.join(ROOT, 'src/main/jobs.js'));
const { syncOnce } = require(path.join(ROOT, 'src/utils/cloudSyncCore.js'));
const { ERROR_CODES } = require(path.join(ROOT, 'src/shared/errors.js'));
const libraryIndex = require(path.join(ROOT, 'src/utils/libraryIndex.js'));
const scanRegister = require(path.join(ROOT, 'src/main/ipc/library/domain/scan.js'));
const lyricsRegister = require(path.join(ROOT, 'src/main/ipc/library/domain/lyrics.js'));

const delay = (ms) => new Promise((r) => setTimeout(r, ms));

function deferred() {
  let resolve;
  const promise = new Promise((r) => { resolve = r; });
  return { promise, resolve };
}

function makeManager() {
  const progress = [];
  const finished = deferred();
  const mgr = createJobManager({
    emitProgress: (p) => progress.push({ ...p }),
    emitFinished: (p) => finished.resolve(p),
  });
  return { mgr, progress, finished };
}

/* ── cloudSync ─────────────────────────────────────────────── */

function registerCloudRunner(mgr, deps) {
  mgr.register('cloud-sync', async ({ signal, report }) => {
    const result = await syncOnce({ ...deps, signal, report });
    if (signal && signal.aborted) throw new Error('任务已取消');
    if (result && result.success) return result;
    throw new Error((result && result.error) || '同步失败');
  });
}

const SYNC_LOCAL = {
  userPlaylists: [{ id: 'p1', songs: [] }],
  downloadTemplates: [{ id: 't1' }],
  downloadHistory: [{ id: 'h1' }],
};

test('cloud-sync：进度按拉取/推送/回写三步推进，终态带同步结果', async () => {
  const { mgr, progress, finished } = makeManager();
  let applied = null;
  registerCloudRunner(mgr, {
    config: { url: 'https://nas.test/dav', user: 'u', pass: 'p' },
    localData: SYNC_LOCAL,
    fetchSnapshot: async () => ({ exists: false }),
    pushSnapshot: async () => ({ ok: true }),
    applyMerged: (m) => { applied = m; },
  });
  mgr.start('cloud-sync', {});
  const fin = await finished.promise;
  assert.strictEqual(fin.status, 'done');
  assert.strictEqual(fin.result.success, true);
  assert.ok(applied, '推送成功后必须回写本地');
  assert.deepStrictEqual(progress.map((p) => p.done), [0, 1, 2, 3]);
  assert.ok(progress.every((p) => p.total === 3));
});

test('cloud-sync：取消后不推远端、不回写本地，job 立即落 cancelled', async () => {
  const { mgr, finished } = makeManager();
  let releaseFetch;
  const fetchStarted = deferred();
  let pushed = 0;
  let applied = false;
  registerCloudRunner(mgr, {
    config: { url: 'https://nas.test/dav' },
    localData: SYNC_LOCAL,
    fetchSnapshot: () => new Promise((resolve) => {
      releaseFetch = resolve;
      fetchStarted.resolve();
    }),
    pushSnapshot: async () => { pushed += 1; return { ok: true }; },
    applyMerged: () => { applied = true; },
  });
  const { jobId } = mgr.start('cloud-sync', {});
  await fetchStarted.promise;
  const t0 = Date.now();
  assert.deepStrictEqual(mgr.cancel(jobId), { ok: true });
  const fin = await finished.promise;
  assert.ok(Date.now() - t0 < 100, '取消应立即落终态');
  assert.strictEqual(fin.status, 'cancelled');
  assert.strictEqual(fin.error.code, ERROR_CODES.CANCELLED);
  assert.strictEqual(fin.error.fatal, false);

  releaseFetch({ exists: false });
  await delay(30);
  assert.strictEqual(pushed, 0, '取消后不得推远端');
  assert.strictEqual(applied, false, '取消后不得回写本地');
});

test('cloud-sync：远端快照无效走终态错误（fail 形状）', async () => {
  const { mgr, finished } = makeManager();
  registerCloudRunner(mgr, {
    config: { url: 'https://nas.test/dav' },
    localData: SYNC_LOCAL,
    fetchSnapshot: async () => ({
      exists: true,
      etag: 'e1',
      snapshot: { app: 'someone-else', version: 2, data: {} },
    }),
    pushSnapshot: async () => ({ ok: true }),
    applyMerged: () => { throw new Error('不应回写'); },
  });
  mgr.start('cloud-sync', {});
  const fin = await finished.promise;
  assert.strictEqual(fin.status, 'error');
  assert.deepStrictEqual(fin.error, {
    error: '远端文件不是本应用的备份（app 字段不匹配），已中止',
    code: ERROR_CODES.INTERNAL_ERROR,
    fatal: true,
  });
});

/* ── 曲库扫描 ──────────────────────────────────────────────── */

function makeScanDomain(overrides = {}) {
  const calls = { watch: null };
  const deps = {
    fs: { exists: async () => true },
    localLibrary: {
      scanDirectory: async () => [],
      readAudioMetadata: async () => ({}),
    },
    libraryIndex: {
      incrementalScan: async () => ({ songs: [{ filePath: 'a.flac' }], added: 1, removed: 0, updated: 0 }),
    },
    fileRelink: { reconcileScannedRefs: async () => ({ fixed: 0, ambiguous: 0 }) },
    logger: { warn: () => {} },
    setLibraryWatchDir: (d) => { calls.watch = d; },
    importedLibrary: { load: async () => [] },
    sandbox: { isValidPath: (p) => typeof p === 'string' && !!p, isInAllowedDir: () => true },
    ...overrides,
  };
  return { domain: scanRegister(deps), calls };
}

function registerScanRunner(mgr, domain) {
  mgr.register('library-scan', async ({ params, signal, report }) => {
    const result = await domain.scanLocalLibrary(params && params.dirPath, { signal, report });
    if (result && result.error) throw new Error(result.error);
    return result;
  });
}

test('library-scan：进度推进（元数据阶段带 total）且结果形状与原来一致', async () => {
  const { mgr, progress, finished } = makeManager();
  const { domain, calls } = makeScanDomain({
    libraryIndex: {
      incrementalScan: async (_dir, _scan, _read, onProgress) => {
        onProgress({ phase: 'metadata', current: 1, total: 2 });
        onProgress({ phase: 'metadata', current: 2, total: 2 });
        return { songs: [{ filePath: 'a.flac' }, { filePath: 'b.flac' }], added: 2, removed: 0, updated: 0 };
      },
    },
  });
  registerScanRunner(mgr, domain);
  mgr.start('library-scan', { dirPath: 'D:/Music' });
  const fin = await finished.promise;
  assert.strictEqual(fin.status, 'done');
  assert.strictEqual(fin.result.incremental, true);
  assert.strictEqual(fin.result.count, 2);
  assert.strictEqual(calls.watch, 'D:/Music');
  const doneSeq = progress.map((p) => p.done);
  assert.deepStrictEqual(doneSeq.slice(0, 1), [0]);
  assert.ok(doneSeq.includes(1) && doneSeq.includes(2), `应汇报元数据进度: ${doneSeq}`);
});

test('library-scan：取消后停止扫描且不落盘半成品索引', async () => {
  const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'musictest-scanjob-'));
  libraryIndex.init(userDataDir);
  try {
    const gate = deferred();
    const firstRead = deferred();
    const { mgr, finished } = makeManager();
    const { domain } = makeScanDomain({
      libraryIndex,
      localLibrary: {
        scanDirectory: async () => ['a.flac', 'b.flac'],
        readAudioMetadata: async (fp) => {
          firstRead.resolve();
          await gate.promise;
          return { filePath: fp, title: 'x' };
        },
      },
    });
    registerScanRunner(mgr, domain);
    const { jobId } = mgr.start('library-scan', { dirPath: 'D:/Music' });
    await firstRead.promise;
    const t0 = Date.now();
    assert.deepStrictEqual(mgr.cancel(jobId), { ok: true });
    const fin = await finished.promise;
    assert.ok(Date.now() - t0 < 100, '取消应立即落终态');
    assert.strictEqual(fin.status, 'cancelled');
    assert.strictEqual(fin.error.code, ERROR_CODES.CANCELLED);

    gate.resolve();
    await delay(30);
    const index = await libraryIndex.loadIndex();
    assert.deepStrictEqual(index.songs, [], '取消的扫描不得把半成品索引写盘');
  } finally {
    fs.rmSync(userDataDir, { recursive: true, force: true });
  }
});

test('library-scan：目录不存在等终态错误走 fail 形状', async () => {
  const { mgr, finished } = makeManager();
  const { domain } = makeScanDomain({ fs: { exists: async () => false } });
  registerScanRunner(mgr, domain);
  mgr.start('library-scan', { dirPath: 'D:/Missing' });
  const fin = await finished.promise;
  assert.strictEqual(fin.status, 'error');
  assert.deepStrictEqual(fin.error, {
    error: '目录不存在',
    code: ERROR_CODES.INTERNAL_ERROR,
    fatal: true,
  });
});

/* ── 批量歌词 ──────────────────────────────────────────────── */

function makeLyricsDomain(fetchOnlineLrc, isAllowedPath) {
  return lyricsRegister({
    fs: { exists: async () => true, statOrNull: async () => null, fsp: {} },
    localLibrary: { readAudioMetadata: async () => ({}), readEmbeddedLyrics: async () => '' },
    relink: { sidecarPathFor: (p) => `${p}.lrc` },
    online: {
      getLyrics: async () => ({ lrc: '' }),
      scheduleOnlineLrcFetch: async () => {},
      fetchOnlineLrc,
    },
    isAllowedPath: isAllowedPath || ((p) => typeof p === 'string' && p.startsWith('C:/lib/')),
  });
}

function registerLyricsRunner(mgr, domain) {
  mgr.register('batch-lyrics', ({ params, signal, report }) => (
    domain.fetchBatch(params && params.songs, { signal, report })
  ));
}

test('batch-lyrics：逐曲等待并汇报进度，结果与旧逐曲回包形状一致', async () => {
  const { mgr, progress, finished } = makeManager();
  const fetched = [];
  const domain = makeLyricsDomain(async (filePath) => {
    fetched.push(filePath);
    await delay(5);
    return { title: 't', lrc: '' };
  });
  registerLyricsRunner(mgr, domain);
  mgr.start('batch-lyrics', {
    songs: [
      { filePath: 'C:/lib/a.flac' },
      { filePath: 'D:/outside/b.flac' },
      { filePath: 'C:/lib/c.flac' },
    ],
  });
  const fin = await finished.promise;
  assert.strictEqual(fin.status, 'done');
  assert.deepStrictEqual(fin.result, [
    { filePath: 'C:/lib/a.flac', ok: true },
    { filePath: 'D:/outside/b.flac', ok: false, error: '路径不可访问' },
    { filePath: 'C:/lib/c.flac', ok: true },
  ]);
  assert.deepStrictEqual(fetched, ['C:/lib/a.flac', 'C:/lib/c.flac'], '沙箱外曲目不得触发下载');
  assert.deepStrictEqual(progress.map((p) => p.done), [0, 1, 2, 3]);
  assert.ok(progress.every((p) => p.total === 3));
});

test('batch-lyrics：取消后不再处理剩余曲目，job 立即落 cancelled', async () => {
  const { mgr, finished } = makeManager();
  const started = deferred();
  const gate = deferred();
  const fetched = [];
  const domain = makeLyricsDomain(async (filePath) => {
    fetched.push(filePath);
    if (fetched.length === 1) started.resolve();
    await gate.promise;
    return { title: 't', lrc: '' };
  });
  registerLyricsRunner(mgr, domain);
  const { jobId } = mgr.start('batch-lyrics', {
    songs: [
      { filePath: 'C:/lib/a.flac' },
      { filePath: 'C:/lib/b.flac' },
      { filePath: 'C:/lib/c.flac' },
    ],
  });
  await started.promise;
  assert.deepStrictEqual(mgr.cancel(jobId), { ok: true });
  const fin = await finished.promise;
  assert.strictEqual(fin.status, 'cancelled');
  assert.strictEqual(fin.error.code, ERROR_CODES.CANCELLED);
  gate.resolve();
  await delay(30);
  assert.deepStrictEqual(fetched, ['C:/lib/a.flac'], '取消后排队中的曲目不得再启动');
});

test('batch-lyrics：参数非法走终态错误（fail 形状）', async () => {
  const { mgr, finished } = makeManager();
  const domain = makeLyricsDomain(async () => ({ title: 't', lrc: '' }));
  registerLyricsRunner(mgr, domain);
  mgr.start('batch-lyrics', { songs: 'not-an-array' });
  const fin = await finished.promise;
  assert.strictEqual(fin.status, 'error');
  assert.deepStrictEqual(fin.error, {
    error: '参数非法',
    code: ERROR_CODES.INTERNAL_ERROR,
    fatal: true,
  });
});
