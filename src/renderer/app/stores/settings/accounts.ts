/**
 * stores/settings/accounts.ts —— 平台登录与 Cookie
 */
import { call, callSafe } from '../../core/bridge';
import { toast, errText } from '../../core/toast';
import { confirmDialog } from '../../core/dialog';
import { t } from '../../core/i18n';
import { settings } from './state';
import type { LoginWindowResult, SaveCookieResult, VerifyCookieResult } from '../types';

export function toggleCookieEditor(platform: string): void {
  settings.cookieOpen[platform] = !settings.cookieOpen[platform];
}

export async function saveCookie(platform: string): Promise<void> {
  const cookie = String(settings.cookieDraft[platform] || '').trim();
  if (!cookie) { toast.warn(t('toast.cookiePasteFirst')); return; }
  settings.busy = platform;
  try {
    const r = await call<SaveCookieResult>('saveCookie', platform, cookie);
    if (r && r.saved) {
      settings.cookies = await callSafe<Record<string, string>, Record<string, string>>('getCookies', [], {});
      settings.cookieDraft[platform] = '';
      settings.cookieOpen[platform] = false;
      toast.success(r.verify && r.verify.valid ? t('toast.cookieSavedVerified') : t('toast.cookieSavedPlain'));
    } else {
      toast.error((r && r.error) || t('toast.saveFailed'));
    }
  } catch (e) {
    toast.error(errText(e, t('toast.saveFailed')));
  } finally {
    settings.busy = '';
  }
}

export async function verifyCookie(platform: string): Promise<void> {
  const cookie = String(settings.cookieDraft[platform] || '').trim();
  if (!cookie) { toast.warn(t('toast.cookiePasteFirst')); return; }
  settings.busy = platform;
  try {
    const r = await callSafe<VerifyCookieResult | null>('verifyCookie', [platform, cookie], null);
    if (r && r.valid) toast.success(t('toast.cookieValid'));
    else toast.error((r && (r.error || t('toast.cookieInvalid'))) || t('toast.cookieInvalid'));
  } finally {
    settings.busy = '';
  }
}

export async function clearCookie(platform: string): Promise<void> {
  const ok = await confirmDialog({
    title: t('settings.general.clearCookieTitle'),
    body: t('settings.general.clearCookieBody'),
    danger: true,
    okText: t('settings.accounts.clear'),
  });
  if (!ok) return;
  await callSafe('clearCookie', [platform], null);
  settings.cookies = await callSafe<Record<string, string>, Record<string, string>>('getCookies', [], {});
  toast.success(t('toast.cleared'));
}

export async function openLogin(platform: string): Promise<void> {
  settings.busy = platform;
  try {
    const r = await callSafe<LoginWindowResult | null>('openLoginWindow', [platform], null);
    if (r && (r.saved || r.success)) {
      settings.cookies = await callSafe<Record<string, string>, Record<string, string>>('getCookies', [], {});
      toast.success(t('toast.loginSaved'));
    } else if (r && r.canceled) {
      toast.info(t('toast.loginCanceled'));
    } else {
      toast.warn((r && r.error) || t('toast.loginNoState'));
    }
  } finally {
    settings.busy = '';
  }
}
