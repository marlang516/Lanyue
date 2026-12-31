/**
 * stores/ui.ts —— 外壳与全局 UI 状态
 *
 * 只放「跨视图共享且不属于某个业务域」的状态：
 *   视图、主题、语言、命令面板、启动态。
 * 业务数据一律进各自 store（search/library/download/player...）。
 */
import { reactive } from 'vue';
import { callSafe } from '../core/bridge';
import { getPrefString, setPref } from '../core/prefs';
import { toast } from '../core/toast';
import { restoreLanguage, loadLanguage, i18n, t } from '../core/i18n';
import type { CommandItem, NavItem, ThemeMode } from './types';

/**
 * 导航契约：id 与视图注册表一一对应，顺序即图标轨顺序。
 *
 * label 存的是 i18n **键**，不是文案本身：文案必须在读取的那一刻才取，
 * 否则模块加载时求值一次，切语言后侧边栏还是旧文案（标题栏与窗口标题同病）。
 * 下面的 NAV_ITEMS 把 label 换成 getter，结构与字段名一字未动，
 * NavRail 继续读 it.label 即可。
 */
const NAV_SEED: readonly { id: string; label: string; icon: string }[] = [
  { id: 'home', label: 'nav.home', icon: 'home' },
  { id: 'search', label: 'nav.search', icon: 'search' },
  { id: 'radio', label: 'nav.radio', icon: 'rss' },
  { id: 'library', label: 'nav.library', icon: 'library' },
  { id: 'recent', label: 'nav.recentShort', icon: 'clock' },
  { id: 'download', label: 'nav.downloadShort', icon: 'download' },
  { id: 'playlist', label: 'nav.playlist', icon: 'playlist' },
];

/** 导航项：label 是 getter，每次读取都按当前语言取文案 */
export const NAV_ITEMS: readonly NavItem[] = Object.freeze(
  NAV_SEED.map((it) => Object.defineProperty({ ...it }, 'label', {
    get: () => t(it.label),
    enumerable: true,
  }) as NavItem),
);

/** 外壳状态 */
interface UiState {
  booted: boolean;
  view: string;
  theme: ThemeMode;
  lang: string;
  paletteOpen: boolean;
  railPinned: boolean;
  appVersion: string;
  /** 由外壳投递：SearchView 挂载/监听后消费并清空 */
  pendingSearch: string;
}

export const ui = reactive<UiState>({
  booted: false,
  view: 'home',
  theme: 'light',
  lang: 'zh',
  paletteOpen: false,
  railPinned: true,
  appVersion: '',
  pendingSearch: '',   // 由外壳投递：SearchView 挂载/监听后消费并清空
});

const THEME_DARK_ALIASES = new Set<string>(['dark', 'cyber', 'aurora', 'sunset', 'forest', 'void']);

export function normalizeTheme(v: unknown): ThemeMode {
  return THEME_DARK_ALIASES.has(String(v || '')) ? 'dark' : 'light';
}

export function applyTheme(mode: unknown, persist = true): void {
  ui.theme = normalizeTheme(mode);
  document.documentElement.setAttribute('data-theme', ui.theme);
  if (persist) void setPref('theme', ui.theme);
}

export function toggleTheme(): void {
  applyTheme(ui.theme === 'dark' ? 'light' : 'dark');
}

export function setView(id: string | null | undefined): void {
  if (!id) return;
  ui.view = String(id);
  ui.paletteOpen = false;
}

/** 带关键词进入搜索页；SearchView 消费 pendingSearch */
export function openSearch(keyword = ''): void {
  ui.pendingSearch = String(keyword || '');
  setView('search');
}

export function togglePalette(force?: unknown): void {
  ui.paletteOpen = typeof force === 'boolean' ? force : !ui.paletteOpen;
}

/** 启动：版本、主题、语言；任何一项失败都不阻断界面 */
export async function bootUi(): Promise<void> {
  ui.appVersion = (await callSafe<string, string>('getVersion', [], '')) || '';
  applyTheme(normalizeTheme(await getPrefString('theme', 'light')), false);
  await restoreLanguage();
  ui.lang = i18n.lang;
  ui.booted = true;
}

export async function setLanguage(code: string): Promise<void> {
  loadLanguage(code);
  ui.lang = i18n.lang;
  await setPref('language', ui.lang);
}

/**
 * 打开当前下载目录。空路径会被主进程直接拒绝，所以先读 saveDir，
 * 再退到 getDefaultDir；两处都没有才提示，不再发 openFolder('')。
 */
export async function openDownloadDir(): Promise<void> {
  const saved = await getPrefString('saveDir', '');
  let target = typeof saved === 'string' ? saved.trim() : '';
  if (!target) {
    const fallback = await callSafe<string, string>('getDefaultDir', [], '');
    target = typeof fallback === 'string' ? fallback.trim() : '';
  }
  if (!target) {
    toast.warn(t('toast.dlNoSaveDir'));
    return;
  }
  await callSafe('openFolder', [target], null);
}

/**
 * 命令面板数据源。
 * run 里只做「当前外壳就能完成」的动作；业务命令由各视图后续注册。
 *
 * title / keys 都是 getter（切语言后跟着变）。keys 是**检索用**的别名索引，
 * 不渲染到界面上；别名本身是语言相关的数据（中文界面按「首页」「队列」搜，
 * 英文界面按 home / queue 搜），所以进语言包（cmd.keys.*），代码里不留中文。
 */
function command(
  id: string,
  title: () => string,
  subKey: string,
  keys: () => string,
  run: () => void,
): CommandItem {
  const item = { id, run } as CommandItem;
  Object.defineProperty(item, 'title', { get: title, enumerable: true });
  Object.defineProperty(item, 'sub', { get: () => t(subKey), enumerable: true });
  Object.defineProperty(item, 'keys', { get: keys, enumerable: true });
  return item;
}

export const COMMANDS: readonly CommandItem[] = Object.freeze([
  command('go-home', () => t('common.goTo', { name: t('nav.home') }), 'cmd.sub.nav', () => t('cmd.keys.goHome'), () => setView('home')),
  command('go-search', () => t('common.goTo', { name: t('nav.search') }), 'cmd.sub.nav', () => t('cmd.keys.goSearch'), () => setView('search')),
  command('go-radio', () => t('common.goTo', { name: t('nav.radio') }), 'cmd.sub.nav', () => t('cmd.keys.goRadio'), () => setView('radio')),
  command('go-library', () => t('common.goTo', { name: t('nav.library') }), 'cmd.sub.nav', () => t('cmd.keys.goLibrary'), () => setView('library')),
  command('go-recent', () => t('common.goTo', { name: t('nav.recent') }), 'cmd.sub.nav', () => t('cmd.keys.goRecent'), () => setView('recent')),
  command('go-download', () => t('common.goTo', { name: t('nav.download') }), 'cmd.sub.nav', () => t('cmd.keys.goDownload'), () => setView('download')),
  command('go-playlist', () => t('common.goTo', { name: t('nav.playlist') }), 'cmd.sub.nav', () => t('cmd.keys.goPlaylist'), () => setView('playlist')),
  command('go-settings', () => t('common.goTo', { name: t('settings.title') }), 'cmd.sub.nav', () => t('cmd.keys.goSettings'), () => setView('settings')),
  command('toggle-theme', () => t('common.toggleTheme'), 'cmd.sub.theme', () => t('cmd.keys.toggleTheme'), () => toggleTheme()),
  command('open-download-dir', () => t('nav.openDownloadDir'), 'cmd.sub.folder', () => t('cmd.keys.openDownloadDir'), () => { void openDownloadDir(); }),
]);

export function matchCommands(keyword: unknown): CommandItem[] {
  const kw = String(keyword || '').trim().toLowerCase();
  if (!kw) return COMMANDS.slice();
  return COMMANDS.filter((c) => {
    const hay = `${c.title} ${c.sub} ${c.keys}`.toLowerCase();
    return hay.includes(kw);
  });
}