/**
 * stores/settings/sources.ts —— 音源插件与源可用性实测探测（R-06）
 */
import { callSafe, on } from '../../core/bridge';
import { rememberPlatformNames } from '../../core/format';
import { toast, errText } from '../../core/toast';
import { confirmDialog } from '../../core/dialog';
import { t } from '../../core/i18n';
import { settings } from './state';
import type { PlatformInfo } from '../types';
import type {
  BuiltinSourceInfo,
  ProbeResultItem,
  SourceCatalogEntry,
  SourcePluginsList,
  UserSourceInfo,
} from './types';

/* ── 源可用性实测探测入口（R-06）──────────────────────────── */

let probeJobId: string | null = null;
let probeUnsubscribers: Array<() => void> = [];
let probeStashed: Array<{ kind: 'progress' | 'finished'; payload: unknown }> = [];

function clearProbeListeners(): void {
  for (const off of probeUnsubscribers) {
    try { off(); } catch { /* 解绑失败不影响状态收尾 */ }
  }
  probeUnsubscribers = [];
}

function mapProbeResults(raw: unknown): ProbeResultItem[] {
  const probes = Array.isArray(raw) ? (raw as Array<Record<string, unknown>>) : [];
  return probes.map((p) => ({
    source: String(p.source || ''),
    ok: p.ok === true,
    stage: String(p.stage || ''),
    error: p.error != null ? String(p.error) : null,
  })).filter((p) => p.source.length > 0);
}

function finishProbe(payload: Record<string, unknown>): void {
  const status = String(payload.status || '');
  const result = (payload.result && typeof payload.result === 'object' ? payload.result : {}) as { probes?: unknown };
  if (status === 'done' || status === 'cancelled') {
    settings.probeResults = mapProbeResults(result.probes);
  }
  if (status === 'cancelled') {
    settings.probeMsg = t('settings.accounts.probeCancelled');
    toast.warn(settings.probeMsg);
  } else if (status === 'error') {
    const err = payload.error && typeof payload.error === 'object'
      ? (payload.error as { error?: unknown }).error : null;
    settings.probeMsg = err != null ? String(err) : t('settings.accounts.probeFail');
    toast.error(settings.probeMsg);
  } else {
    const okCount = settings.probeResults.filter((p) => p.ok).length;
    settings.probeMsg = settings.probeResults.length
      ? t('settings.accounts.probeDone', { ok: okCount, total: settings.probeResults.length })
      : t('settings.accounts.probeEmpty');
    toast.success(settings.probeMsg);
  }
  probeJobId = null;
  clearProbeListeners();
  settings.probeBusy = false;
}

function handleProbeEvent(kind: 'progress' | 'finished', payload: unknown): void {
  if (!probeJobId) {
    probeStashed.push({ kind, payload });
    return;
  }
  const p = (payload && typeof payload === 'object' ? payload : {}) as Record<string, unknown>;
  if (String(p.jobId || '') !== probeJobId) return;
  if (kind === 'progress') {
    const done = Number(p.done) || 0;
    const total = Number(p.total) || 0;
    settings.probeMsg = t('settings.accounts.probeProgress', { done, total });
    return;
  }
  finishProbe(p);
}

/** 主动探测各源（搜索通=可达 / 取流通=健康），结果只读展示不再参与本页其它逻辑 */
export async function runSourceProbe(): Promise<void> {
  if (settings.probeBusy) return;
  settings.probeBusy = true;
  settings.probeMsg = '';
  settings.probeResults = [];
  probeJobId = null;
  probeStashed = [];
  clearProbeListeners();
  probeUnsubscribers = [
    on('onJobProgress', (payload) => handleProbeEvent('progress', payload)),
    on('onJobFinished', (payload) => handleProbeEvent('finished', payload)),
  ];
  const r = await callSafe<{ jobId?: unknown; error?: unknown } | null>('startJob', ['probe-sources'], null);
  const jobId = r && typeof r.jobId === 'string' ? r.jobId : '';
  if (!jobId) {
    settings.probeMsg = r && r.error != null ? String(r.error) : errText(null);
    toast.error(settings.probeMsg);
    clearProbeListeners();
    settings.probeBusy = false;
    return;
  }
  probeJobId = jobId;
  const stashed = probeStashed;
  probeStashed = [];
  for (const ev of stashed) handleProbeEvent(ev.kind, ev.payload);
}

/** 取消正在进行的源探测（job 层收到信号后停止启动新源并推送 cancelled 终态） */
export async function cancelSourceProbe(): Promise<void> {
  if (!probeJobId) return;
  const r = await callSafe<{ ok?: unknown; error?: unknown } | null>('cancelJob', [probeJobId], null);
  if (!r || r.ok !== true) {
    settings.probeMsg = r && r.error != null ? String(r.error) : t('settings.accounts.probeCancelled');
  }
}

/* ── 音源插件（内置源 + 用户导入源） ───────────────────────── */

function normalizeSourcePlugins(raw: unknown): SourcePluginsList {
  const o = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  const builtin = Array.isArray(o.builtin) ? o.builtin as BuiltinSourceInfo[] : [];
  const user = Array.isArray(o.user) ? o.user as UserSourceInfo[] : [];
  const catalog = Array.isArray(o.catalog) ? o.catalog as SourceCatalogEntry[] : [];
  const proxySearchEnabled = o.proxySearchEnabled !== false;
  return { builtin, user, catalog, proxySearchEnabled, ...(typeof o.error === 'string' ? { error: o.error } : {}) };
}

export async function loadSourcePlugins(): Promise<void> {
  const [r, catalog] = await Promise.all([
    callSafe<SourcePluginsList, null>('sourcePluginsList', [], null),
    callSafe<SourceCatalogEntry[], SourceCatalogEntry[]>('sourcePluginsCatalogList', [], []),
  ]);
  const merged = normalizeSourcePlugins(r);
  if (Array.isArray(catalog) && catalog.length) merged.catalog = catalog;
  settings.sourcePlugins = merged;
}

export async function setProxySearchEnabled(enabled: boolean): Promise<void> {
  const r = await callSafe<{ success?: boolean; errors?: string[] }, null>(
    'sourcePluginsSetProxySearch', [enabled], null,
  );
  if (r && r.success) {
    toast.success(t(enabled ? 'settings.sources.proxySearchOnToast' : 'settings.sources.proxySearchOffToast'));
    await refreshPlatformsAfterSourceChange();
  } else {
    const errs = r && Array.isArray(r.errors) ? r.errors : [];
    toast.error(errs.length ? errs.join('；') : t('settings.sources.toggleFailed'));
  }
  await loadSourcePlugins();
}

export async function refreshSourceCatalog(): Promise<void> {
  await loadSourcePlugins();
  settings.sourceMsg = t('settings.sources.catalogRefreshed');
  toast.success(settings.sourceMsg);
}

export async function installCatalogSource(entryId: string): Promise<void> {
  if (!entryId || settings.sourceCatalogBusy) return;
  settings.sourceCatalogBusy = entryId;
  settings.sourceMsg = '';
  try {
    const r = await callSafe<{ success?: boolean; id?: string; name?: string; updated?: boolean; errors?: string[] }, null>(
      'sourcePluginsCatalogInstall', [entryId], null,
    );
    if (r && r.success) {
      settings.sourceMsg = t(r.updated ? 'settings.sources.catalogInstalledUpdated' : 'settings.sources.catalogInstalled', { name: r.name || entryId });
      toast.success(settings.sourceMsg);
      await refreshPlatformsAfterSourceChange();
    } else {
      const errs = r && Array.isArray(r.errors) ? r.errors : [];
      settings.sourceMsg = errs.length ? errs.join('；') : t('settings.sources.catalogInstallFailed');
      toast.error(settings.sourceMsg);
    }
  } catch (e) {
    settings.sourceMsg = errText(e);
    toast.error(settings.sourceMsg);
  } finally {
    settings.sourceCatalogBusy = '';
    await loadSourcePlugins();
  }
}

/** 导入后刷新平台清单（用户源注册进 registry 后搜索/换源下拉立即出现） */
async function refreshPlatformsAfterSourceChange(): Promise<void> {
  const platforms = await callSafe<PlatformInfo[], PlatformInfo[]>('getPlatforms', [], []);
  settings.platforms = Array.isArray(platforms) ? platforms : [];
  rememberPlatformNames(settings.platforms);
}

export async function pickUserSourceFile(): Promise<void> {
  const r = await callSafe<{ ok?: boolean; canceled?: boolean; name?: string; script?: string; error?: string }, null>(
    'sourcePluginsPickFile', [], null,
  );
  if (!r || r.canceled) return;
  if (r.ok && typeof r.script === 'string') {
    settings.sourceDraft = r.script;
    settings.sourceMsg = t('settings.sources.fileLoaded', { name: r.name || '' });
  } else {
    settings.sourceMsg = r.error || t('settings.sources.fileReadFailed');
    toast.error(settings.sourceMsg);
  }
}

export async function importUserSource(): Promise<void> {
  if (settings.sourceBusy) return;
  const script = settings.sourceDraft.trim();
  if (!script) {
    settings.sourceMsg = t('settings.sources.emptyScript');
    toast.warn(settings.sourceMsg);
    return;
  }
  settings.sourceBusy = true;
  settings.sourceMsg = '';
  try {
    const r = await callSafe<{ success?: boolean; id?: string; name?: string; updated?: boolean; errors?: string[] }, null>(
      'sourcePluginsImport', [script], null,
    );
    if (r && r.success) {
      settings.sourceDraft = '';
      settings.sourceMsg = t(r.updated ? 'settings.sources.importedUpdated' : 'settings.sources.imported', { name: r.name || r.id || '' });
      toast.success(settings.sourceMsg);
      await refreshPlatformsAfterSourceChange();
    } else {
      const errs = r && Array.isArray(r.errors) ? r.errors : [];
      settings.sourceMsg = errs.length ? errs.join('；') : t('settings.sources.importFailed');
      toast.error(settings.sourceMsg);
    }
  } catch (e) {
    settings.sourceMsg = errText(e);
    toast.error(settings.sourceMsg);
  } finally {
    settings.sourceBusy = false;
    await loadSourcePlugins();
  }
}

export async function removeUserSource(id: string): Promise<void> {
  if (!id) return;
  const ok = await confirmDialog({
    title: t('settings.sources.removeTitle'),
    body: t('settings.sources.removeConfirm', { name: id }),
    danger: true,
    okText: t('settings.sources.remove'),
  });
  if (!ok) return;
  const r = await callSafe<{ success?: boolean; errors?: string[] }, null>('sourcePluginsRemove', [id], null);
  if (r && r.success) {
    toast.success(t('settings.sources.removed'));
    await refreshPlatformsAfterSourceChange();
  } else {
    const errs = r && Array.isArray(r.errors) ? r.errors : [];
    toast.error(errs.length ? errs.join('；') : t('settings.sources.removeFailed'));
  }
  await loadSourcePlugins();
}

export async function toggleUserSource(id: string, enabled: boolean): Promise<void> {
  const r = await callSafe<{ success?: boolean; errors?: string[] }, null>('sourcePluginsSetEnabled', [id, enabled], null);
  if (r && r.success) {
    toast.success(t(enabled ? 'settings.sources.enabledToast' : 'settings.sources.disabledToast', { name: id }));
    await refreshPlatformsAfterSourceChange();
  } else {
    const errs = r && Array.isArray(r.errors) ? r.errors : [];
    toast.error(errs.length ? errs.join('；') : t('settings.sources.toggleFailed'));
  }
  await loadSourcePlugins();
}
