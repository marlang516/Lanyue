/**
 * stores/settings/lifecycle.ts —— 设置页骨架：侧栏标签、整体加载与切页
 */
import { computed } from 'vue';
import type { ComputedRef } from 'vue';
import { callSafe } from '../../core/bridge';
import { getPrefBool, getPrefNumber, getPrefString } from '../../core/prefs';
import { rememberPlatformNames } from '../../core/format';
import { lyrics } from '../lyrics';
import { settings } from './state';
import { loadWebdavConfig } from './webdav';
import { loadScrobbleStatus } from './scrobble';
import { loadSourcePlugins } from './sources';
import type { DownloadTemplate, PlatformInfo, TemplatesResult } from '../types';
import type { SettingsTab } from './types';

export const TABS: readonly SettingsTab[] = Object.freeze([
  { id: 'appearance', labelKey: 'settings.appearance', icon: 'palette' },
  { id: 'playback', labelKey: 'settings.playback', icon: 'equalizer' },
  { id: 'download', labelKey: 'settings.download', icon: 'download' },
  { id: 'accounts', labelKey: 'settings.accounts', icon: 'cloud' },
  { id: 'sources', labelKey: 'settings.sources', icon: 'layers' },
  { id: 'scrobble', labelKey: 'settings.integrations', icon: 'rss' },
  { id: 'advanced', labelKey: 'settings.advanced', icon: 'shield' },
  { id: 'about', labelKey: 'settings.about', icon: 'info' },
]);

/** 设置页「账号」只展示内置平台：用户音源没有 Cookie 登录体系 */
export const builtinPlatforms: ComputedRef<PlatformInfo[]> = computed(
  () => settings.platforms.filter((p) => {
    const id = String(p.id || '');
    return !id.startsWith('user:') && !id.startsWith('lx:');
  }),
);

export async function loadSettings(): Promise<void> {
  settings.loading = true;
  try {
    const [version, platforms, cookies, tpl, defDir, saveDir, off, heartbeat, betaUpdates] = await Promise.all([
      callSafe<string, string>('getVersion', [], ''),
      callSafe<PlatformInfo[], PlatformInfo[]>('getPlatforms', [], []),
      callSafe<Record<string, string>, Record<string, string>>('getCookies', [], {}),
      callSafe<TemplatesResult, TemplatesResult>('getDownloadTemplates', [], { templates: [], active: null }),
      callSafe<string, string>('getDefaultDir', [], ''),
      getPrefString('saveDir', ''),
      getPrefNumber('lyricOffset', 0),
      getPrefBool('heartbeatEnabled', false),
      getPrefBool('betaUpdatesEnabled', false),
    ]);
    settings.version = version || '';
    settings.platforms = Array.isArray(platforms) ? platforms : [];
    rememberPlatformNames(settings.platforms);
    settings.cookies = cookies && typeof cookies === 'object' ? cookies : {};
    settings.templates = Array.isArray(tpl && tpl.templates) ? (tpl.templates as DownloadTemplate[]) : [];
    settings.activeTemplate = (tpl && tpl.active) || null;
    settings.defaultDir = defDir || '';
    settings.saveDir = saveDir || '';
    settings.heartbeatEnabled = heartbeat === true;
    settings.betaUpdatesEnabled = betaUpdates === true;
    lyrics.offsetMs = Number(off) || 0;
    await loadWebdavConfig();
    await loadScrobbleStatus();
    await loadSourcePlugins();
  } catch (_e) { /* 各字段独立兜底 */ } finally {
    settings.loading = false;
  }
}

export function setTab(id: string): void {
  settings.tab = id;
}
