/**
 * stores/settings/templates.ts —— 下载目录模板
 */
import { callSafe } from '../../core/bridge';
import { toast } from '../../core/toast';
import { confirmDialog } from '../../core/dialog';
import { t } from '../../core/i18n';
import { settings } from './state';
import type { DownloadTemplate, MutationResult, TemplatesResult } from '../types';

export async function saveTemplate({ name, path }: { name: string; path: string }): Promise<void> {
  const r = await callSafe<MutationResult | null>('saveDownloadTemplate', [{ name, path }], null);
  if (r && r.success) {
    await reloadTemplates();
    toast.success(t('toast.templateSaved'));
  } else {
    toast.error((r && r.error) || t('toast.saveFailed'));
  }
}

export async function deleteTemplate(id: string): Promise<void> {
  const ok = await confirmDialog({
    title: t('settings.general.deleteTemplateTitle'),
    body: t('settings.general.deleteTemplateBody'),
    danger: true,
    okText: t('pl.card.delete'),
  });
  if (!ok) return;
  const r = await callSafe<MutationResult | null>('deleteDownloadTemplate', [id], null);
  if (r && r.success !== false) {
    await reloadTemplates();
    toast.success(t('toast.templateDeleted'));
  }
}

export async function activateTemplate(id: string): Promise<void> {
  const r = await callSafe<MutationResult | null>('setActiveDownloadTemplate', [id], null);
  if (r && r.success !== false) {
    settings.activeTemplate = id;
    toast.success(t('toast.templateSetDefault'));
  }
}

async function reloadTemplates(): Promise<void> {
  const tpl = await callSafe<TemplatesResult, TemplatesResult>('getDownloadTemplates', [], { templates: [], active: null });
  settings.templates = Array.isArray(tpl && tpl.templates) ? (tpl.templates as DownloadTemplate[]) : [];
  settings.activeTemplate = (tpl && tpl.active) || null;
}
