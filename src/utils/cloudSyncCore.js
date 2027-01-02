/**
 * WebDAV 一次同步的编排（纯逻辑，依赖注入，无 IO / 无 electron）
 *
 * 流程：拉取远端 → 与本地合并 → 推回远端 → 推成功后才回写本地。
 * 回写放在推送之后是刻意的：写失败（403/断网）时本地数据不被半途合并污染；
 * 已有快照用 ETag 乐观锁，首次创建用 If-None-Match 防并发覆盖（见 utils/webdav.js）；
 * 收到 412 时重拉重并再推一次。
 *
 * 与 export/import 手动备份的关系：同步只覆盖可合并的三类数据
 * （歌单/下载模板/下载历史）。saveDir、审批目录等机器相关设置**不参与同步**。
 */

const { mergeSnapshotData } = require('./syncMerge');
const { isAborted, throwIfAborted } = require('./abort');

const CLOUD_SYNC_SCHEMA_VERSION = 2;
const SYNC_STEPS = 3;

/**
 * @typedef {{
 *   exists: boolean,
 *   etag?: string|null,
 *   snapshot?: Record<string, unknown>,
 * }} SnapshotResult
 * @typedef {{ userPlaylists: Array<{updatedAt?: unknown}>, downloadTemplates: Array<{updatedAt?: unknown}>, downloadHistory: Array<{finishedAt?: unknown}> }} SnapshotData
 * @typedef {(config: { url: string, user?: string, pass?: string, allowInsecure?: boolean } | null | undefined) => Promise<SnapshotResult>} FetchSnapshot
 * @typedef {(config: { url: string, user?: string, pass?: string, allowInsecure?: boolean } | null | undefined, snapshot: unknown, opts?: { etag?: string|null, ifNoneMatch?: string|boolean }) => Promise<{ ok?: boolean, conflict?: boolean }>} PushSnapshot
 */

/** @param {unknown} data @param {() => number} now @returns {Record<string, unknown>} */
function _envelope(data, now) {
  return {
    app: 'music-downloader',
    version: CLOUD_SYNC_SCHEMA_VERSION,
    exportedAt: new Date(now()).toISOString(),
    data,
  };
}

/**
 * @param {SnapshotResult} remote
 * @returns {Record<string, unknown>}
 */
function _remoteDataOrThrow(remote) {
  if (!remote.exists) return {};
  const snap = remote.snapshot;
  if (!snap || snap.app !== 'music-downloader') {
    throw new Error('远端文件不是本应用的备份（app 字段不匹配），已中止');
  }
  if (Object.prototype.hasOwnProperty.call(snap, 'version')) {
    const rawVersion = snap.version;
    const version = typeof rawVersion === 'number' || typeof rawVersion === 'string'
      ? Number(rawVersion)
      : NaN;
    if (!Number.isInteger(version) || version < 1) {
      throw new Error('远端快照版本无效，已中止');
    }
    if (version > CLOUD_SYNC_SCHEMA_VERSION) {
      throw new Error('远端快照版本高于当前客户端支持的版本，已中止');
    }
  }
  return snap.data && typeof snap.data === 'object' ? /** @type {Record<string, unknown>} */ (snap.data) : {};
}

/**
 * @param {{
 *   config: { url: string, user?: string, pass?: string },
 *   localData: unknown,
 *   fetchSnapshot: FetchSnapshot,
 *   pushSnapshot: PushSnapshot,
 *   applyMerged: (merged: SnapshotData) => void,
 *   now?: () => number,
 *   signal?: AbortSignal,
 *   report?: (update: { done?: number, total?: number }) => void,
 * }} deps
 */
async function syncOnce(deps) {
  const { config, localData, fetchSnapshot, pushSnapshot, applyMerged, signal } = deps;
  const now = deps.now || (() => Date.now());
  const report = typeof deps.report === 'function' ? deps.report : () => {};
  try {
    throwIfAborted(signal);
    report({ done: 0, total: SYNC_STEPS });
    if (!config || !config.url) throw new Error('未配置 WebDAV 同步 URL');

    const remote1 = await fetchSnapshot(config);
    throwIfAborted(signal);
    report({ done: 1, total: SYNC_STEPS });
    let merged = mergeSnapshotData(localData, _remoteDataOrThrow(remote1));
    let put = await pushSnapshot(
      config, _envelope(merged, now),
      remote1.exists ? { etag: remote1.etag } : { ifNoneMatch: '*' },
    );
    let conflictRetried = false;
    if (put && put.ok === false && put.conflict) {
      conflictRetried = true;
      const remote2 = await fetchSnapshot(config);
      throwIfAborted(signal);
      merged = mergeSnapshotData(merged, _remoteDataOrThrow(remote2));
      // P2-4（2026-10-13 复审）：重拉之后必须**重新上锁**。
      // 旧实现这里传 {}，webdav.js 因 opts.etag 为空省略 If-Match ⇒ 无锁覆盖：
      // 若此刻还有第三台设备在写，它的修改被静默吞掉且不产生任何冲突提示
      // （最后一写赢），等于把「412 时重拉重并再推一次」的语义变成了「重推一次，
      // 不管别人刚写了什么」。既然重拉了，就拿重拉到的 ETag 当新的前置条件。
      put = await pushSnapshot(config, _envelope(merged, now),
        remote2.exists ? { etag: remote2.etag } : { ifNoneMatch: '*' });
    }
    if (!put || put.ok !== true) throw new Error('远端快照写入未成功，已放弃回写本地');
    // 推送已完成，取消不再回写本地：合并是幂等的，下次同步会重新拿到同一份远端。
    throwIfAborted(signal);
    report({ done: 2, total: SYNC_STEPS });

    applyMerged(merged);
    report({ done: 3, total: SYNC_STEPS });
    /** @type {{ success: boolean, summary: { playlists: number, templates: number, historyTotal: number }, conflictRetried?: boolean }} */
    const out = {
      success: true,
      summary: {
        playlists: merged.userPlaylists.length,
        templates: merged.downloadTemplates.length,
        historyTotal: merged.downloadHistory.length,
      },
    };
    if (conflictRetried) out.conflictRetried = true;
    return out;
  } catch (e) {
    if (isAborted(signal)) throw e;
    return { success: false, error: e instanceof Error ? e.message : String(e) };
  }
}

module.exports = { syncOnce };
