/**
 * stores/settings/updater.ts —— 自动更新流水线与 beta 通道
 */
import { callSafe } from '../../core/bridge';
import { toast, errText } from '../../core/toast';
import { confirmDialog } from '../../core/dialog';
import { t } from '../../core/i18n';
import { settings } from './state';
import type { MutationResult } from '../types';

export async function checkUpdate(): Promise<void> {
  if (settings.checking) return;
  settings.checking = true;
  settings.updateMsg = '';
  try {
    const r = await callSafe<MutationResult | null>('checkForUpdate', [], null);
    if (r && r.success) {
      settings.updateMsg = t('settings.general.updateCheckDone');
      toast.success(t('toast.updateCheckDone'));
    } else {
      settings.updateMsg = (r && r.error) || t('settings.general.updateCheckFailed');
      toast.error(settings.updateMsg);
    }
  } finally {
    settings.checking = false;
  }
}

export async function downloadUpdate(): Promise<void> {
  settings.busy = 'update';
  try {
    const r = await callSafe<MutationResult | null>('downloadUpdate', [], null);
    if (r && r.success) toast.success(t('toast.updateDownloaded'));
    else toast.error((r && r.error) || t('download.failed'));
  } finally {
    settings.busy = '';
  }
}

export async function restartInstall(): Promise<void> {
  const ok = await confirmDialog({
    title: t('settings.advanced.restartInstall'),
    body: t('settings.general.restartInstallBody'),
    okText: t('settings.general.restartInstallOk'),
  });
  if (!ok) return;
  await callSafe('restartAndInstall', [], null);
}

/** set-update-channel 的回包（主进程已按偏好落定 autoUpdater 开关） */
interface UpdateChannelResult {
  success?: unknown;
  beta?: unknown;
  allowPrerelease?: unknown;
  allowDowngrade?: unknown;
  currentIsPrerelease?: unknown;
}

/**
 * 切换「参与测试版（beta）更新」通道（FR-C3）。
 *
 * 偏好持久化与 autoUpdater 开关落定都在主进程（set-update-channel），渲染层只同步 UI。
 * 关闭时按产品要求明示「若当前为更高预发布版本不会自动降级安装」——
 * 降级保护由主进程 updateChannel.js 的 allowDowngrade=false 保证。
 */
export async function changeBetaUpdates(on: boolean): Promise<void> {
  const want = on === true;
  // 检查更新在飞时切换会让本轮解析出的 provider 与通道开关错位，忽略这次点击
  if (settings.checking) return;
  try {
    const r = await callSafe<UpdateChannelResult | null>('setUpdateChannel', [want], null);
    if (r && r.success === true) {
      settings.betaUpdatesEnabled = r.beta === true;
      settings.channelMsg = settings.betaUpdatesEnabled
        ? t('settings.about.betaOnNotice')
        : t('settings.about.betaOffNotice');
      toast.success(settings.channelMsg);
    } else {
      settings.channelMsg = t('settings.about.betaSwitchFailed');
      toast.error(settings.channelMsg);
    }
  } catch (e) {
    settings.channelMsg = errText(e);
    toast.error(settings.channelMsg);
  }
}
