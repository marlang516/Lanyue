/**
 * 本地音乐库 IPC · domain · 扫描域
 * 纯业务逻辑：不含 electron / context / safeSend，所有外部依赖经 deps 注入。
 *
 * scanLocalLibrary(dirPath, { signal, report })：
 *   signal 在可中断点抛出取消错误（不落半成品索引、不回退全量），
 *   report 汇报扫描进度 { done, total }（total 未知时为 0）。
 */

const { isAborted, throwIfAborted } = require('../../../../utils/abort');

function register(deps) {
  const { fs, localLibrary, libraryIndex, fileRelink, logger, setLibraryWatchDir, importedLibrary, sandbox } = deps;

  // 外部导入（文件关联 / 拖拽）的曲目不在扫描目录里，单独落盘；读取曲库时按路径去重合并
  async function withImported(songs) {
    const base = Array.isArray(songs) ? songs : [];
    if (!importedLibrary || typeof importedLibrary.load !== 'function') return base;
    let imported = [];
    try { imported = await importedLibrary.load(); } catch (_e) { imported = []; }
    if (!Array.isArray(imported) || !imported.length) return base;
    const isWin = process.platform === 'win32';
    const keyOf = (p) => (isWin ? String(p).toLowerCase() : String(p));
    const seen = new Set(base.filter((s) => s && s.filePath).map((s) => keyOf(s.filePath)));
    const extra = imported.filter((s) => s && s.filePath && !seen.has(keyOf(s.filePath)));
    return extra.length ? [...base, ...extra] : base;
  }

  async function scanLocalLibrary(dirPath, opts = {}) {
    const { signal, report } = opts || {};
    const emit = (update) => { if (typeof report === 'function') report(update); };

    if (sandbox && !sandbox.isValidPath(dirPath)) return { error: '非法路径', songs: [] };
    if (sandbox && !sandbox.isInAllowedDir(dirPath)) return { error: '路径不可访问', songs: [] };
    if (!await fs.exists(dirPath)) return { error: '目录不存在', songs: [] };
    throwIfAborted(signal);

    // 扫描成功即（重新）武装目录监听：用户换目录后 watcher 自动跟随
    if (typeof setLibraryWatchDir === 'function') {
      try { setLibraryWatchDir(dirPath); } catch (_e) { /* watcher 未就绪不影响扫描 */ }
    }

    emit({ done: 0, total: 0 });
    let result;
    try {
      result = await libraryIndex.incrementalScan(
        dirPath,
        localLibrary.scanDirectory,
        localLibrary.readAudioMetadata,
        (p) => {
          if (!p) return;
          if (p.phase === 'metadata') emit({ done: p.current, total: p.total });
          else emit({ done: 0, total: 0 });
        },
        { signal },
      );
    } catch (e) {
      if (isAborted(signal)) throw e;
      logger.warn('[Library] 增量扫描失败，回退全量扫描:', e.message);
      result = null;
    }

    if (result) {
      let relinked = { fixed: 0, ambiguous: 0 };
      try {
        relinked = await fileRelink.reconcileScannedRefs(result.songs);
      } catch (e) {
        logger.warn('[scan-local-library] 外部改名对账失败:', e.message);
      }
      throwIfAborted(signal);
      const merged = await withImported(result.songs);
      return { songs: merged, count: merged.length, incremental: true, relinked };
    }

    // 回退到全量扫描
    try {
      const filePaths = await localLibrary.scanDirectory(
        dirPath,
        () => emit({ done: 0, total: 0 }),
        { signal },
      );
      throwIfAborted(signal);
      const songs = [];
      const BATCH = 20;
      for (let i = 0; i < filePaths.length; i += BATCH) {
        throwIfAborted(signal);
        const batch = filePaths.slice(i, i + BATCH);
        const metas = await Promise.allSettled(batch.map(fp => localLibrary.readAudioMetadata(fp)));
        for (const r of metas) {
          if (r.status === 'fulfilled') songs.push(r.value);
          else logger.warn('读取元数据失败:', r.reason?.message);
        }
        emit({ done: Math.min(i + BATCH, filePaths.length), total: filePaths.length });
        await new Promise(r => setImmediate(r));
      }
      let relinked = { fixed: 0, ambiguous: 0 };
      try {
        relinked = await fileRelink.reconcileScannedRefs(songs);
      } catch (e) {
        logger.warn('[Library] 外部改名对账失败:', e.message);
      }
      throwIfAborted(signal);
      const merged = await withImported(songs);
      return { songs: merged, count: merged.length, incremental: false, relinked };
    } catch (e2) {
      if (isAborted(signal)) throw e2;
      return { error: e2.message, songs: [] };
    }
  }

  async function loadLibraryIndex() {
    try {
      const index = await libraryIndex.loadIndex();
      return { songs: await withImported(index.songs || []), dirPath: index.dirPath, lastScan: index.lastScan };
    } catch (e) {
      return { songs: [], dirPath: '', lastScan: 0 };
    }
  }

  return { scanLocalLibrary, loadLibraryIndex };
}

module.exports = register;
