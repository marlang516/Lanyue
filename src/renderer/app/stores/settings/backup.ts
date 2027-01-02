/**
 * stores/settings/backup.ts —— 数据导入导出与诊断包
 */
import { callSafe } from '../../core/bridge';
import { toast } from '../../core/toast';
import { confirmDialog } from '../../core/dialog';
import { t } from '../../core/i18n';
import { loadSettings } from './lifecycle';
import { settings } from './state';
import type { MutationResult } from '../types';

export async function exportData(): Promise<void> {
  settings.busy = 'export';
  try {
    const r = await callSafe<MutationResult | null>('exportAllData', [], null);
    if (r && r.success) {
      toast.success(t('toast.exportDone', { path: r.path || t('settings.general.exportFallbackLocation') }));
    } else {
      toast.error((r && r.error) || t('toast.exportFailedShort'));
    }
  } finally {
    settings.busy = '';
  }
}

/** 导出诊断包（主进程生成前经用户确认，保存对话框取消不算失败） */
export async function exportDiagnostics(): Promise<void> {
  const ok = await confirmDialog({
    title: t('settings.advanced.exportDiagnostics'),
    body: t('settings.advanced.exportDiagnosticsConfirmBody'),
    okText: t('common.confirm'),
  });
  if (!ok) return;
  settings.busy = 'diagnostics';
  try {
    const r = await callSafe<MutationResult | null>('exportDiagnostics', [], null);
    if (r && r.success) {
      toast.success(t('toast.exportDone', { path: r.path || t('settings.general.exportFallbackLocation') }));
    } else if (r && r.canceled) { /* 用户取消 */ }
    else toast.error((r && r.error) || t('toast.exportFailedShort'));
  } finally {
    settings.busy = '';
  }
}

export async function importData(): Promise<void> {
  const ok = await confirmDialog({
    title: t('settings.advanced.importData'),
    body: t('settings.general.importDataBody'),
    okText: t('settings.general.importDataOk'),
  });
  if (!ok) return;
  settings.busy = 'import';
  try {
    const r = await callSafe<MutationResult | null>('importAllData', [], null);
    if (r && r.success) { toast.success(t('toast.importDone')); await loadSettings(); }
    else if (r && r.canceled) { /* 用户取消 */ }
    else toast.error((r && r.error) || t('toast.importFailedShort'));
  } finally {
    settings.busy = '';
  }
}
