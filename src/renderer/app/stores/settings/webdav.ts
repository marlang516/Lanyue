/**
 * stores/settings/webdav.ts —— WebDAV 云同步面板（R-05）
 */
import { callSafe } from '../../core/bridge';
import { startJobSession, jobErrorText } from '../../core/job';
import type { JobSession } from '../../core/job';
import { toast, errText } from '../../core/toast';
import { t } from '../../core/i18n';
import { settings } from './state';

/** 读取 WebDAV 配置（密码只回 hasPass，不回明文） */
export async function loadWebdavConfig(): Promise<void> {
  try {
    const r = await callSafe<Record<string, unknown> | null>('cloudSyncConfigGet', [], null);
    if (r && typeof r === 'object') {
      settings.webdav = {
        url: String(r.url || ''),
        user: String(r.user || ''),
        passDraft: '',
        hasPass: r.hasPass === true,
        allowInsecure: r.allowInsecure === true,
        lastSyncAt: typeof r.lastSyncAt === 'number' ? r.lastSyncAt : null,
      };
    }
  } catch (_e) { /* 读不到就保持空表单，不阻断页面 */ }
}

/** 保存 WebDAV 配置（密码留空＝保持原密码；主进程负责 URL 校验与密文存储） */
export async function saveWebdav(): Promise<void> {
  if (settings.webdavBusy) return;
  settings.webdavBusy = 'save';
  settings.webdavMsg = '';
  try {
    const cfg: Record<string, unknown> = {
      url: settings.webdav.url.trim(),
      user: settings.webdav.user.trim(),
      allowInsecure: settings.webdav.allowInsecure === true,
    };
    // 只有用户真的输入了新密码才带 pass 字段；否则主进程按「保持原密码」处理
    if (settings.webdav.passDraft) cfg.pass = settings.webdav.passDraft;
    else if (!settings.webdav.hasPass) cfg.pass = '';
    const r = await callSafe<{ success?: boolean; error?: unknown } | null>('cloudSyncConfigSet', [cfg], null);
    if (r && r.success === true) {
      settings.webdavMsg = t('settings.advanced.webdavSaved');
      toast.success(settings.webdavMsg);
      await loadWebdavConfig();
    } else {
      const err = String((r && r.error) || '');
      settings.webdavMsg = err === 'SECRET_STORAGE_UNAVAILABLE'
        ? t('settings.advanced.webdavSecretUnavailable')
        : (err || t('settings.advanced.webdavSaveFailed'));
      toast.error(settings.webdavMsg);
    }
  } catch (e) {
    settings.webdavMsg = errText(e);
    toast.error(settings.webdavMsg);
  } finally {
    settings.webdavBusy = '';
  }
}

function webdavErrorText(err: string): string {
  const known: Record<string, string> = {
    SECRET_STORAGE_UNAVAILABLE: t('settings.advanced.webdavSecretUnavailable'),
    INSECURE_HTTP_NEEDS_GRANT: t('settings.advanced.webdavInsecureNeedsGrant'),
    USER_DENIED_INSECURE_HTTP: t('settings.advanced.webdavInsecureDenied'),
  };
  return known[err] || t('settings.advanced.webdavSyncFailed', { msg: err || t('settings.advanced.webdavUnknownError') });
}

let syncSession: JobSession | null = null;

/** 立即同步一次 WebDAV 快照；明文 HTTP 的非回环地址会由主进程弹原生确认框 */
export async function syncWebdav(): Promise<void> {
  if (settings.webdavBusy) return;
  settings.webdavBusy = 'sync';
  settings.webdavMsg = t('settings.advanced.webdavSyncing');
  syncSession = null;
  const session = await startJobSession('cloud-sync', {}, {
    onProgress: (p) => {
      settings.webdavMsg = p.total > 0
        ? t('settings.advanced.webdavProgress', { done: p.done, total: p.total })
        : t('settings.advanced.webdavSyncing');
    },
    onFinished: (p) => {
      syncSession = null;
      settings.webdavBusy = '';
      if (p.status === 'cancelled') {
        settings.webdavMsg = t('settings.advanced.webdavSyncCancelled');
        toast.warn(settings.webdavMsg);
      } else if (p.status === 'error') {
        settings.webdavMsg = webdavErrorText(jobErrorText(p.error));
        toast.error(settings.webdavMsg);
      } else {
        const view = (p.result && typeof p.result === 'object' ? p.result : {}) as {
          summary?: { playlists?: unknown; templates?: unknown; historyTotal?: unknown };
        };
        const sum = view.summary || {};
        settings.webdavMsg = t('settings.advanced.webdavSynced', {
          p: Number(sum.playlists) || 0,
          t: Number(sum.templates) || 0,
          h: Number(sum.historyTotal) || 0,
        });
        toast.success(settings.webdavMsg);
        void loadWebdavConfig();
      }
    },
    onStartFailed: (err) => {
      settings.webdavBusy = '';
      const text = jobErrorText(err) || t('settings.advanced.webdavUnknownError');
      settings.webdavMsg = t('settings.advanced.webdavSyncFailed', { msg: text });
      toast.error(settings.webdavMsg);
    },
  });
  if (settings.webdavBusy) syncSession = session;
}

/** 取消正在进行的同步（job 层收到信号后不再推远端、不回写本地） */
export async function cancelWebdavSync(): Promise<void> {
  if (!syncSession) return;
  await syncSession.cancel();
}
