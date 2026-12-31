/**
 * stores/settings.ts —— 设置页状态（偏好 / 账号 / 模板 / 更新 / 数据）
 */
import { reactive, computed } from 'vue';
import type { ComputedRef } from 'vue';
import { call, callSafe, invoke } from '../core/bridge';
import { getPrefBool, getPrefNumber, getPrefString, setPref } from '../core/prefs';
import { rememberPlatformNames } from '../core/format';
import { toast, errText } from '../core/toast';
import { confirmDialog } from '../core/dialog';
import { t } from '../core/i18n';
import { ui, applyTheme, setLanguage as setUiLanguage } from './ui';
import {
  setCoverParticles, setCrossfadeMs, setGaplessEnabled, setQuality, setSingleSourceHandoff, setSpectrumAtmosphere, setVolume,
} from './player';
import { lyrics, setOffset } from './lyrics';
import type {
  DownloadTemplate,
  LoginWindowResult,
  MutationResult,
  PlatformInfo,
  SaveCookieResult,
  TemplatesResult,
  VerifyCookieResult,
} from './types';

/**
 * MCP 服务状态。
 *
 * 注意这里**没有** token 字段：主进程回的令牌是明文，界面只显示「有没有」。
 */
export interface McpStatus {
  /** 偏好里是否打开了「启用服务」 */
  enabled: boolean;
  /** 服务当前是否真的在监听 */
  running: boolean;
  /** 被限流次数 */
  rateLimited: number;
  /** 当前生效的端口 */
  port: number;
  /** 本地服务地址 */
  url: string;
}

/** 主进程 mcp-status 的原始回包 */
interface McpStatusRaw {
  enabled?: unknown;
  running?: unknown;
  rateLimited?: unknown;
  port?: unknown;
  url?: unknown;
  /** 是否已配置令牌（主进程只回这一位，明文不出主进程） */
  hasToken?: unknown;
}

/** 一条调用审计（内容由外部 Agent 决定，只当纯文本渲染） */
export interface McpAuditItem {
  ts: number;
  tool: string;
  ok: boolean;
  summary?: string;
  err?: string;
}

/** mcp-set-config / mcp-audit-clear 的回包 */
interface McpMutation {
  success?: unknown;
  error?: unknown;
}

/** MCP 面板状态 */
interface McpState {
  /** 服务状态；还没读到时为 null */
  status: McpStatus | null;
  /** 端口输入框草稿：改了不点「应用」就还没生效 */
  portDraft: string;
  /** 访问令牌是否已配置。只存这个布尔值，明文永远不进状态 */
  tokenConfigured: boolean;
  /** 一键接入片段（含令牌，用户主动复制） */
  snippet: string;
  /** 片段取不到时的原因 */
  snippetError: string;
  /** 最近 20 条调用审计 */
  audit: McpAuditItem[];
  auditCount: number;
  auditMax: number;
  auditRateLimited: number;
}

/** WebDAV 云同步表单（R-05：设置 → 高级面板） */
export interface WebdavState {
  url: string;
  user: string;
  /** 密码草稿：留空表示「保持已保存的密码不变」 */
  passDraft: string;
  hasPass: boolean;
  allowInsecure: boolean;
  lastSyncAt: number | null;
}

/** 听歌记录（Last.fm / ListenBrainz）状态：主进程只回「配过没有」，凭证永不进渲染层 */
export interface ScrobbleStatus {
  lastfm: {
    enabled: boolean;
    apiKeySet: boolean;
    apiSecretSet: boolean;
    connected: boolean;
    username: string;
    pendingAuth: boolean;
  };
  listenbrainz: {
    enabled: boolean;
    connected: boolean;
    username: string;
  };
}

export interface ScrobbleState extends ScrobbleStatus {
  lastfmApiKeyDraft: string;
  lastfmApiSecretDraft: string;
  listenbrainzTokenDraft: string;
  busy: string;
  message: string;
}

/** 内置音源（音源插件页展示） */
export interface BuiltinSourceInfo {
  id: string;
  name: string;
  nameEn?: string;
  icon?: string;
  caps: string[];
  order?: number;
}

/** 用户导入的音源插件 */
export interface UserSourceInfo {
  id: string;
  fullId: string;
  name: string;
  version: string;
  enabled: boolean;
  active: boolean;
  error: string | null;
  caps: string[];
  origins: string[];
  kind?: 'user' | 'lx';
  platforms?: string[];
  catalogId?: string | null;
  author?: string;
  homepage?: string;
  repo?: string;
  searchable?: boolean;
  searchPlatforms?: string[];
  installedAt: number;
  updatedAt: number;
}

export interface SourcePluginsList {
  builtin: BuiltinSourceInfo[];
  user: UserSourceInfo[];
  catalog: SourceCatalogEntry[];
  proxySearchEnabled: boolean;
  error?: string;
}

/** LX 在线音源目录条目 */
export interface SourceCatalogEntry {
  id: string;
  name: string;
  author: string;
  repo: string;
  homepage: string;
  url: string;
  description: string;
  platforms: string[];
  installed: boolean;
  installedId: string | null;
  enabled: boolean;
}

/** 源可用性实测（R-06）单条结果 */
export interface ProbeResultItem {
  source: string;
  ok: boolean;
  stage: string;
  error: string | null;
}

/** 设置页状态 */
interface SettingsState {
  tab: string;
  loading: boolean;
  version: string;
  platforms: PlatformInfo[];
  cookies: Record<string, string>;
  cookieDraft: Record<string, string>;
  cookieOpen: Record<string, boolean>;
  templates: DownloadTemplate[];
  activeTemplate: string | null;
  defaultDir: string;
  saveDir: string;
  /** 心动模式：队列播完后自动续播相似歌曲。默认关 */
  heartbeatEnabled: boolean;
  /** 参与 beta 预发布更新通道：默认关，打开后主进程才允许 allowPrerelease（FR-C3） */
  betaUpdatesEnabled: boolean;
  /** 切换更新通道后的一次性提示（含「不会自动降级安装」说明） */
  channelMsg: string;
  /** WebDAV 云同步配置面（R-05） */
  webdav: WebdavState;
  webdavBusy: '' | 'save' | 'sync';
  webdavMsg: string;
  /** 源可用性实测入口（R-06） */
  probeBusy: boolean;
  probeResults: ProbeResultItem[];
  probeMsg: string;
  /** 音源插件：内置源与用户导入源 */
  sourcePlugins: SourcePluginsList;
  sourceDraft: string;
  sourceBusy: boolean;
  sourceCatalogBusy: string;
  sourceMsg: string;
  checking: boolean;
  updateMsg: string;
  busy: string;
  /** MCP 本地服务（AI Agent 接入） */
  mcp: McpState;
  /** 听歌记录（Last.fm / ListenBrainz） */
  scrobble: ScrobbleState;
  /** 仅在 chooseTheme 后写入（旧层无初始键，保持可选） */
  theme?: string;
}

export const settings = reactive<SettingsState>({
  tab: 'appearance',
  loading: true,
  version: '',
  platforms: [],
  cookies: {},
  cookieDraft: {},
  cookieOpen: {},
  templates: [],
  activeTemplate: null,
  defaultDir: '',
  saveDir: '',
  heartbeatEnabled: false,
  betaUpdatesEnabled: false,
  channelMsg: '',
  webdav: {
    url: '',
    user: '',
    passDraft: '',
    hasPass: false,
    allowInsecure: false,
    lastSyncAt: null,
  },
  webdavBusy: '',
  webdavMsg: '',
  probeBusy: false,
  probeResults: [],
  probeMsg: '',
  sourcePlugins: { builtin: [], user: [], catalog: [], proxySearchEnabled: true },
  sourceDraft: '',
  sourceBusy: false,
  sourceCatalogBusy: '',
  sourceMsg: '',
  checking: false,
  updateMsg: '',
  busy: '',
  mcp: {
    status: null,
    portDraft: '',
    tokenConfigured: false,
    snippet: '',
    snippetError: '',
    audit: [],
    auditCount: 0,
    auditMax: 0,
    auditRateLimited: 0,
  },
  scrobble: {
    lastfm: {
      enabled: false,
      apiKeySet: false,
      apiSecretSet: false,
      connected: false,
      username: '',
      pendingAuth: false,
    },
    listenbrainz: { enabled: false, connected: false, username: '' },
    lastfmApiKeyDraft: '',
    lastfmApiSecretDraft: '',
    listenbrainzTokenDraft: '',
    busy: '',
    message: '',
  },
});

/** 设置页侧栏标签 */
export interface SettingsTab {
  id: string;
  /**
   * 标签的**词典键**，不是文案本身。
   * 模块级常量在加载时只求值一次：把中文写死在这里，语言切到 English
   * 后侧栏还是中文。渲染时再取词（`t(tab.labelKey)`）才会跟着变。
   */
  labelKey: string;
  icon: string;
}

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

export const activePlatforms: ComputedRef<PlatformInfo[]> = computed(() => settings.platforms);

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

/* ── 外观 ─────────────────────────────────────────────────── */

export async function chooseTheme(mode: string): Promise<void> {
  applyTheme(mode);
  settings.theme = ui.theme;
  toast.success(mode === 'dark' ? t('toast.themeDark') : t('toast.themeLight'));
}

const LANGUAGE_TOAST_KEYS: Record<string, string> = {
  en: 'toast.languageEn',
  'zh-Hant': 'toast.languageZhHant',
  zh: 'toast.languageZh',
};

export async function chooseLanguage(code: string): Promise<void> {
  await setUiLanguage(code);
  toast.success(t(LANGUAGE_TOAST_KEYS[code] || 'toast.languageZh'));
}

/* ── 播放 ─────────────────────────────────────────────────── */

export async function chooseQuality(q: string): Promise<void> {
  setQuality(q);
}

export async function changeVolume(v: number | string): Promise<void> {
  setVolume(Number(v) / 100);
}

export async function changeRate(v: number | string): Promise<void> {
  const { setRate } = await import('./player');
  setRate(v);
}

/** 无缝交叉档位。只接受播放器收进来的那几档，脏值会在那边被当成关。 */
export function changeCrossfade(ms: number): void {
  setCrossfadeMs(ms);
}

/** 单源交接。与交叉档位并列，打开后这一次切歌不再重叠。 */
export function changeHandoff(on: boolean): void {
  setSingleSourceHandoff(on);
}

/** 无缝播放。列表内自动连播在曲末交界点接上下一首，不留静音缝。 */
export function changeGapless(on: boolean): void {
  setGaplessEnabled(on);
}

/** 封面微尘。默认关，只叠在现有封面和桌面舞台上。 */
export function changeCoverParticles(on: boolean): void {
  setCoverParticles(on);
}

/** 舞台频谱。默认关，只在正在出声时叠在现有舞台上。 */
export function changeSpectrumAtmosphere(on: boolean): void {
  setSpectrumAtmosphere(on);
}

/**
 * 心动模式开关。写的是同一个偏好键 `heartbeatEnabled`，
 * 播放链路（stores/player.ts）在队列走空时读它决定要不要续播。
 */
export async function changeHeartbeat(on: boolean): Promise<void> {
  settings.heartbeatEnabled = on === true;
  await setPref('heartbeatEnabled', settings.heartbeatEnabled);
}

export async function changeLyricOffset(ms: number): Promise<void> {
  await setOffset(lyrics.offsetMs + ms);
}

/* ── 下载 ─────────────────────────────────────────────────── */

export async function chooseSaveDir(): Promise<void> {
  const dir = await callSafe<string | null>('selectDir', [], null);
  if (!dir) return;
  settings.saveDir = dir;
  await setPref('saveDir', dir);
  toast.success(t('toast.saveDirUpdated'));
}

/* ── 账号 ─────────────────────────────────────────────────── */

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

/* ── 模板 ─────────────────────────────────────────────────── */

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

/* ── 高级 ─────────────────────────────────────────────────── */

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

/* ── WebDAV 云同步面板（R-05）────────────────────────────── */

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

/** 立即同步一次 WebDAV 快照；明文 HTTP 的非回环地址会由主进程弹原生确认框 */
export async function syncWebdav(): Promise<void> {
  if (settings.webdavBusy) return;
  settings.webdavBusy = 'sync';
  settings.webdavMsg = '';
  try {
    const r = await callSafe<{
      success?: boolean;
      error?: unknown;
      summary?: { playlists?: unknown; templates?: unknown; historyTotal?: unknown };
    } | null>('cloudSyncNow', [], null);
    if (r && r.success === true) {
      const sum = r.summary || {};
      settings.webdavMsg = t('settings.advanced.webdavSynced', {
        p: Number(sum.playlists) || 0,
        t: Number(sum.templates) || 0,
        h: Number(sum.historyTotal) || 0,
      });
      toast.success(settings.webdavMsg);
      await loadWebdavConfig();
    } else {
      const err = String((r && r.error) || '');
      const known: Record<string, string> = {
        SECRET_STORAGE_UNAVAILABLE: t('settings.advanced.webdavSecretUnavailable'),
        INSECURE_HTTP_NEEDS_GRANT: t('settings.advanced.webdavInsecureNeedsGrant'),
        USER_DENIED_INSECURE_HTTP: t('settings.advanced.webdavInsecureDenied'),
      };
      settings.webdavMsg = known[err]
        || t('settings.advanced.webdavSyncFailed', { msg: err || t('settings.advanced.webdavUnknownError') });
      toast.error(settings.webdavMsg);
    }
  } catch (e) {
    settings.webdavMsg = errText(e);
    toast.error(settings.webdavMsg);
  } finally {
    settings.webdavBusy = '';
  }
}

/* ── 源可用性实测探测入口（R-06）──────────────────────────── */

/** 主动探测各源（搜索通=可达 / 取流通=健康），结果只读展示不再参与本页其它逻辑 */
export async function runSourceProbe(): Promise<void> {
  if (settings.probeBusy) return;
  settings.probeBusy = true;
  settings.probeMsg = '';
  try {
    const r = await callSafe<{ probes?: unknown } | null>('probeSources', [], null);
    const probes = r && Array.isArray(r.probes) ? (r.probes as Array<Record<string, unknown>>) : [];
    settings.probeResults = probes.map((p) => ({
      source: String(p.source || ''),
      ok: p.ok === true,
      stage: String(p.stage || ''),
      error: p.error != null ? String(p.error) : null,
    })).filter((p) => p.source.length > 0);
    const okCount = settings.probeResults.filter((p) => p.ok).length;
    settings.probeMsg = settings.probeResults.length
      ? t('settings.accounts.probeDone', { ok: okCount, total: settings.probeResults.length })
      : t('settings.accounts.probeEmpty');
    toast.success(settings.probeMsg);
  } catch (e) {
    settings.probeMsg = errText(e);
    toast.error(settings.probeMsg);
  } finally {
    settings.probeBusy = false;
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

/* ── MCP 本地服务（AI Agent 接入） ─────────────────────────── */

/**
 * MCP 的通道不在 preload 的 METHODS 契约里（mcp-* 是直连通道），
 * 所以只能走 core/bridge.ts 的 invoke —— 那里有注释说明这件事。
 */

/**
 * 读 MCP 服务状态。
 *
 * 安全口径：主进程回的 token 是明文，这里**只取「有没有」这一位**，
 * 明文不进 store、不上界面。旧层把明文塞进只读输入框的做法不再沿用。
 */
export async function loadMcp(): Promise<void> {
  let raw: McpStatusRaw;
  try {
    raw = await invoke<McpStatusRaw>('mcp-status');
  } catch (e) {
    toast.error(t('toast.mcpFailed', { msg: errText(e) }));
    return;
  }
  if (!raw || typeof raw !== 'object') return;

  const port = Number(raw.port) || 0;
  const prevPort = settings.mcp.status ? settings.mcp.status.port : 0;
  settings.mcp.status = {
    enabled: raw.enabled === true,
    running: raw.running === true,
    rateLimited: Number(raw.rateLimited) || 0,
    port,
    url: String(raw.url || ''),
  };
  // 主进程只回 hasToken（明文令牌不再离开主进程）。
  settings.mcp.tokenConfigured = raw.hasToken === true;

  // 用户改过端口就保留草稿：别在别的操作刷新状态时把输入框抹回旧值
  const draft = Number(settings.mcp.portDraft);
  const draftEdited = settings.mcp.portDraft !== '' && draft !== prevPort;
  if (!draftEdited) settings.mcp.portDraft = port ? String(port) : '';

  await Promise.all([loadMcpSnippet(), loadMcpAudit()]);
}

/** 一键接入片段：主进程把令牌拼进片段，用户主动复制 */
export async function loadMcpSnippet(): Promise<void> {
  try {
    const r = await invoke<{ text?: unknown; error?: unknown }>('mcp-connect-snippet');
    settings.mcp.snippet = String((r && r.text) || '');
    settings.mcp.snippetError = String((r && r.error) || '');
  } catch (e) {
    settings.mcp.snippet = '';
    settings.mcp.snippetError = errText(e);
  }
}

/** 最近 20 条调用审计。条目内容由外部 Agent 决定，只当纯文本渲染。 */
export async function loadMcpAudit(): Promise<void> {
  try {
    const r = await invoke<{
      items?: unknown; count?: unknown; maxEntries?: unknown; rateLimited?: unknown;
    }>('mcp-audit', { limit: 20 });
    const items = r && Array.isArray(r.items) ? r.items : [];
    settings.mcp.audit = items as McpAuditItem[];
    settings.mcp.auditCount = Number(r && r.count) || 0;
    settings.mcp.auditMax = Number(r && r.maxEntries) || 0;
    settings.mcp.auditRateLimited = Number(r && r.rateLimited) || 0;
  } catch (e) {
    // 审计读不到就当没有记录，不在这里弹提示（每次刷新都会读一次）
    settings.mcp.audit = [];
    settings.mcp.auditCount = 0;
    settings.mcp.auditMax = 0;
    settings.mcp.auditRateLimited = 0;
    console.warn('[mcp] 读取调用审计失败:', e);
  }
}

/**
 * 改 MCP 配置：端口 / 启停 / 重置令牌都走这一个通道。
 *
 * 端口与令牌要等服务重启才生效 —— 主进程在服务运行时改这两样会自己
 * 先停后起，界面上的提示与这个行为对齐。
 */
async function applyMcpConfig(patch: {
  port?: number;
  enabled?: boolean;
  rotateToken?: boolean;
}): Promise<boolean> {
  try {
    const r = await invoke<McpMutation>('mcp-set-config', patch);
    if (!r || r.success !== true) {
      toast.error(t('toast.mcpFailed', { msg: String((r && r.error) || '') }));
      await loadMcp();
      return false;
    }
    await loadMcp();
    return true;
  } catch (e) {
    toast.error(t('toast.mcpFailed', { msg: errText(e) }));
    return false;
  }
}

/** 应用端口 */
export async function applyMcpPort(): Promise<void> {
  const port = Number(settings.mcp.portDraft);
  if (!Number.isFinite(port) || port < 1 || port > 65535) {
    toast.error(t('settings.general.mcpPortInvalid'));
    return;
  }
  if (await applyMcpConfig({ port })) {
    toast.success(t('toast.mcpPortApplied'));
  }
}

/** 启动 / 停止本地服务。看 enabled，不看 running：已启用但端口被占时再发 enabled:true 关不掉。 */
export async function toggleMcpService(): Promise<void> {
  const enabled = !!(settings.mcp.status && settings.mcp.status.enabled);
  await applyMcpConfig({ enabled: !enabled });
}

/** 已启用但没在监听时重试启动。 */
export async function retryMcpService(): Promise<void> {
  await applyMcpConfig({ enabled: true });
}

/** 重置访问令牌：旧令牌立即失效 */
export async function rotateMcpToken(): Promise<void> {
  if (await applyMcpConfig({ rotateToken: true })) {
    toast.warn(t('toast.mcpTokenRotated'), 5000);
  }
}

/** 复制接入片段（片段含令牌，复制后提醒别外发） */
export async function copyMcpSnippet(): Promise<void> {
  const text = settings.mcp.snippet;
  if (!text) {
    toast.error(t('toast.mcpFailed', {
      msg: settings.mcp.snippetError || t('settings.general.mcpStatusOff'),
    }));
    return;
  }
  try {
    await navigator.clipboard.writeText(text);
    toast.warn(t('toast.mcpSnippetCopied'), 5000);
  } catch (e) {
    toast.error(t('toast.mcpSnippetFailed', { msg: errText(e) }));
  }
}

/** 清空调用审计 */
export async function clearMcpAudit(): Promise<void> {
  const ok = await confirmDialog({
    title: t('settings.general.mcpAuditClear'),
    body: t('settings.general.mcpAuditClearConfirm'),
    danger: true,
    okText: t('settings.general.mcpAuditClear'),
  });
  if (!ok) return;
  try {
    const r = await invoke<McpMutation>('mcp-audit-clear');
    if (r && r.success === true) {
      toast.success(t('toast.mcpAuditCleared'));
      await loadMcpAudit();
    } else {
      toast.error(t('toast.mcpFailed', { msg: String((r && r.error) || '') }));
    }
  } catch (e) {
    toast.error(t('toast.mcpFailed', { msg: errText(e) }));
  }
}

/* ── 听歌记录（Last.fm / ListenBrainz）──────────────────── */

interface ScrobbleReply {
  ok?: unknown;
  error?: unknown;
  detail?: unknown;
  url?: unknown;
  status?: unknown;
  lastfm?: unknown;
  listenbrainz?: unknown;
}

function applyScrobbleStatus(raw: unknown): void {
  const r = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : null;
  const src = r && r.status && typeof r.status === 'object'
    ? (r.status as Record<string, unknown>)
    : r;
  if (!src) return;
  const lf = src.lastfm && typeof src.lastfm === 'object'
    ? (src.lastfm as Record<string, unknown>)
    : null;
  const lb = src.listenbrainz && typeof src.listenbrainz === 'object'
    ? (src.listenbrainz as Record<string, unknown>)
    : null;
  if (lf) {
    settings.scrobble.lastfm = {
      enabled: lf.enabled === true,
      apiKeySet: lf.apiKeySet === true,
      apiSecretSet: lf.apiSecretSet === true,
      connected: lf.connected === true,
      username: typeof lf.username === 'string' ? lf.username : '',
      pendingAuth: lf.pendingAuth === true,
    };
  }
  if (lb) {
    settings.scrobble.listenbrainz = {
      enabled: lb.enabled === true,
      connected: lb.connected === true,
      username: typeof lb.username === 'string' ? lb.username : '',
    };
  }
}

function scrobbleErrorText(r: ScrobbleReply | null): string {
  const code = r && typeof r.error === 'string' ? r.error : '';
  const known: Record<string, string> = {
    LASTFM_NOT_CONFIGURED: t('scrobble.error.LASTFM_NOT_CONFIGURED'),
    LASTFM_NOT_CONNECTED: t('scrobble.error.LASTFM_NOT_CONNECTED'),
    LASTFM_API_ERROR: t('scrobble.error.LASTFM_API_ERROR'),
    NO_PENDING_AUTH: t('scrobble.error.NO_PENDING_AUTH'),
    SECRET_STORAGE_UNAVAILABLE: t('scrobble.error.SECRET_STORAGE_UNAVAILABLE'),
    LISTENBRAINZ_INVALID_TOKEN: t('scrobble.error.LISTENBRAINZ_INVALID_TOKEN'),
    HTTP_ERROR: t('scrobble.error.HTTP_ERROR'),
  };
  if (code && known[code]) return known[code];
  const detail = r && r.detail && typeof r.detail === 'object'
    ? (r.detail as Record<string, unknown>)
    : null;
  const msg = detail && typeof detail.message === 'string' && detail.message
    ? detail.message
    : code;
  return t('toast.scrobbleConnectFailed', { msg });
}

export async function loadScrobbleStatus(): Promise<void> {
  const r = await callSafe<ScrobbleReply | null>('scrobbleStatus', [], null);
  if (r) applyScrobbleStatus(r);
}

/** 保存听歌记录开关与非敏感凭据草稿（空草稿＝保持不变） */
export async function saveScrobble(silent = false): Promise<boolean> {
  if (settings.scrobble.busy) return false;
  settings.scrobble.busy = 'save';
  try {
    const cfg: Record<string, unknown> = {
      lastfmEnabled: settings.scrobble.lastfm.enabled,
      listenbrainzEnabled: settings.scrobble.listenbrainz.enabled,
    };
    const key = settings.scrobble.lastfmApiKeyDraft.trim();
    const secret = settings.scrobble.lastfmApiSecretDraft.trim();
    if (key) cfg.lastfmApiKey = key;
    if (secret) cfg.lastfmApiSecret = secret;
    const r = await callSafe<ScrobbleReply | null>('scrobbleSave', [cfg], null);
    if (!r || r.ok === false) {
      const msg = scrobbleErrorText(r);
      if (!silent) toast.error(msg);
      return false;
    }
    applyScrobbleStatus(r.status || r);
    settings.scrobble.lastfmApiKeyDraft = '';
    settings.scrobble.lastfmApiSecretDraft = '';
    if (!silent) {
      settings.scrobble.message = t('toast.scrobbleSaved');
      toast.success(settings.scrobble.message);
    }
    return true;
  } finally {
    settings.scrobble.busy = '';
  }
}

export async function changeScrobbleEnabled(provider: 'lastfm' | 'listenbrainz', on: boolean): Promise<void> {
  if (settings.scrobble.busy) return;
  const before = settings.scrobble[provider].enabled;
  settings.scrobble[provider].enabled = on;
  const cfg = provider === 'lastfm' ? { lastfmEnabled: on } : { listenbrainzEnabled: on };
  const r = await callSafe<ScrobbleReply | null>('scrobbleSave', [cfg], null);
  if (!r || r.ok === false) {
    settings.scrobble[provider].enabled = before;
    toast.error(scrobbleErrorText(r));
    return;
  }
  applyScrobbleStatus(r.status || r);
}

export async function connectLastfm(): Promise<void> {
  if (settings.scrobble.busy) return;
  if (settings.scrobble.lastfmApiKeyDraft.trim() || settings.scrobble.lastfmApiSecretDraft.trim()) {
    const saved = await saveScrobble(true);
    if (!saved) return;
  }
  settings.scrobble.busy = 'lastfm-start';
  try {
    const r = await callSafe<ScrobbleReply | null>('scrobbleLastfmAuthStart', [], null);
    if (!r || r.ok === false) {
      toast.error(scrobbleErrorText(r));
      return;
    }
    if (typeof r.url === 'string' && r.url) {
      await callSafe('openExternal', [r.url], null);
    }
    await loadScrobbleStatus();
    settings.scrobble.message = t('settings.scrobble.lastfmAuthStarted');
    toast.info(settings.scrobble.message);
  } finally {
    settings.scrobble.busy = '';
  }
}

export async function finishLastfmAuth(): Promise<void> {
  if (settings.scrobble.busy) return;
  settings.scrobble.busy = 'lastfm-finish';
  try {
    const r = await callSafe<ScrobbleReply | null>('scrobbleLastfmAuthFinish', [], null);
    if (!r || r.ok === false) {
      toast.error(scrobbleErrorText(r));
      return;
    }
    applyScrobbleStatus(r.status || r);
    await loadScrobbleStatus();
    settings.scrobble.message = '';
    toast.success(t('toast.scrobbleConnected', {
      provider: 'Last.fm',
      user: settings.scrobble.lastfm.username,
    }));
  } finally {
    settings.scrobble.busy = '';
  }
}

export async function disconnectLastfm(): Promise<void> {
  const r = await callSafe<ScrobbleReply | null>('scrobbleLastfmDisconnect', [], null);
  if (r) applyScrobbleStatus(r.status || r);
  settings.scrobble.message = '';
  toast.success(t('toast.scrobbleDisconnected'));
}

export async function connectListenbrainz(): Promise<void> {
  if (settings.scrobble.busy) return;
  const token = settings.scrobble.listenbrainzTokenDraft.trim();
  if (!token) {
    toast.warn(t('toast.scrobbleNeedToken'));
    return;
  }
  settings.scrobble.busy = 'listenbrainz';
  try {
    const r = await callSafe<ScrobbleReply | null>('scrobbleListenbrainzConnect', [token], null);
    if (!r || r.ok === false) {
      toast.error(scrobbleErrorText(r));
      return;
    }
    settings.scrobble.listenbrainzTokenDraft = '';
    applyScrobbleStatus(r.status || r);
    await loadScrobbleStatus();
    toast.success(t('toast.scrobbleConnected', {
      provider: 'ListenBrainz',
      user: settings.scrobble.listenbrainz.username,
    }));
  } finally {
    settings.scrobble.busy = '';
  }
}

export async function disconnectListenbrainz(): Promise<void> {
  const r = await callSafe<ScrobbleReply | null>('scrobbleListenbrainzDisconnect', [], null);
  if (r) applyScrobbleStatus(r.status || r);
  toast.success(t('toast.scrobbleDisconnected'));
}

export async function openScrobbleLink(kind: 'lastfm' | 'listenbrainz'): Promise<void> {
  const url = kind === 'lastfm'
    ? 'https://www.last.fm/api/account/create'
    : 'https://listenbrainz.org/settings/';
  await callSafe('openExternal', [url], null);
}
