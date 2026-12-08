/**
 * stores/discover.ts —— 发现页数据
 *
 * 分区注册表是「界面结构」，放在渲染层（与旧层一致）：平台/榜单名称是
 * 展示配置，不是业务数据源；平台显示名仍取 getPlatforms 的返回值。
 */
import { reactive, computed } from 'vue';
import type { ComputedRef } from 'vue';
import { call, callSafe } from '../core/bridge';
import { t } from '../core/i18n';
import {
  DISCOVER_FEED_CAPS,
  collectDiscoverBundles,
  expandDiscoverFeed,
  readDiscoverSources,
} from '../core/discoverFeed';
import { chartlessPlatformIds } from '../core/chartlessPlatforms';
import { platformName, rememberPlatformNames } from '../core/format';
import { normalizeSongs } from '../core/song';
import type { Song } from '../core/song';
import type {
  DiscoverPlatformGroup,
  DiscoverSectionExpand,
  DiscoverSectionMeta,
  DiscoverSection,
  DiscoverSectionState,
  HomeSectionResult,
  PlatformInfo,
  SourceHealthMap,
} from './types';

export const DISCOVER_SECTIONS: readonly DiscoverPlatformGroup[] = Object.freeze([
  {
    plat: 'netease',
    sections: [
      { sec: 'netease.tops', titleKey: 'home.subtab.tops', kind: 'list' as const },
      { sec: 'netease.hot', titleKey: 'home.subtab.hot', kind: 'list' as const },
      { sec: 'netease.new', titleKey: 'home.subtab.new', kind: 'list' as const },
      { sec: 'netease.original', titleKey: 'home.subtab.original', kind: 'list' as const },
      { sec: 'netease.playlists', titleKey: 'home.subtab.playlists', kind: 'list' as const, expand: 'playlist' as const },
    ],
  },
  {
    plat: 'qq',
    sections: [
      { sec: 'qq.recommend', titleKey: 'home.section.recommend', kind: 'list' as const, expand: 'playlist' as const },
      { sec: 'qq.official', titleKey: 'home.section.official', kind: 'list' as const, expand: 'playlist' as const },
      { sec: 'qq.classic', titleKey: 'home.section.classic', kind: 'list' as const, expand: 'playlist' as const },
      { sec: 'qq.love', titleKey: 'home.section.love', kind: 'list' as const, expand: 'playlist' as const },
      { sec: 'qq.ktv', titleKey: 'home.section.ktv', kind: 'list' as const, expand: 'playlist' as const },
      { sec: 'qq.top', titleKey: 'home.subtab.hot', kind: 'list' as const },
      { sec: 'qq.new', titleKey: 'home.section.mainlandNew', kind: 'list' as const },
      // 热门电台只有台站列表，没有把一台电台收成歌曲的现成接口。
      // 留下这个分区会回到卡片网格，所以发现页不放它。
      { sec: 'qq.singers', titleKey: 'home.section.hotSingers', kind: 'list' as const, expand: 'singer' as const },
    ],
  },
  {
    plat: 'bilibili',
    sections: [
      { sec: 'bilibili.ranking', titleKey: 'home.section.musicRanking', kind: 'list' as const, showSource: true },
    ],
  },
  {
    plat: 'kugou',
    sections: [
      { sec: 'kugou.tops', titleKey: 'home.subtab.tops', kind: 'list' as const },
      { sec: 'kugou.hot', titleKey: 'home.section.netHot', kind: 'list' as const },
      { sec: 'kugou.short', titleKey: 'home.section.shortVideoHot', kind: 'list' as const },
      { sec: 'kugou.top500', titleKey: 'home.section.top500', kind: 'list' as const },
      { sec: 'kugou.playlists', titleKey: 'home.subtab.playlists', kind: 'list' as const, expand: 'playlist' as const },
    ],
  },
]);

/**
 * 分区标题按当前语言求值。
 *
 * 键跟着分区走（注册表里的 titleKey），不在这里再维护一张 sec → 键的表 ——
 * 两处都写就一定会有一处忘改，而漏改的后果是
 * 「切到 English，发现页整排中文标题」——那就不叫「切语言」了。
 *
 * 为什么榜单名要跟着语言切：语言包里本来就有 home.subtab.* 这组词条
 * （飙升榜 → Trending），即「榜单名可翻译」早就有先例。
 */
function resolveTitles(sections: readonly DiscoverSectionMeta[]): DiscoverSection[] {
  return sections.map((sec) => ({ ...sec, title: t(sec.titleKey) }));
}
/** 发现页状态 */
interface DiscoverState {
  platforms: PlatformInfo[];
  activePlat: string;
  /** plat → 当前选中的分区 sec */
  activeSec: Record<string, string>;
  /** sec → { data, loading, error, loaded } */
  sections: Record<string, DiscoverSectionState>;
  loading: boolean;
  error: string;
  sourceHealth: SourceHealthMap | null;
}

export const discover = reactive<DiscoverState>({
  platforms: [],
  activePlat: 'netease',
  activeSec: {},
  sections: {},        // sec → { data, loading, error }
  loading: false,
  error: '',
  sourceHealth: null,
});

/**
 * 发现页平台条：只放有榜单或歌单分区的音源。
 * 酷我 / 咪咕 / 5sing / 汽水只有搜索，不出现在这里；搜索和播放仍走各自页面。
 * 注册表已到时再滤掉未注册的 id，顺序跟 DISCOVER_SECTIONS。
 */
export const discoverPlatformIds: ComputedRef<readonly string[]> = computed(() => {
  const charts = DISCOVER_SECTIONS.map((p) => p.plat);
  const live = discover.platforms
    .map((p) => (p && typeof p.id === 'string' ? p.id.trim() : ''))
    .filter((id) => id.length > 0);
  if (!live.length) return charts;
  const known = new Set(live);
  return charts.filter((id) => known.has(id));
});

/** 已注册、但发现页没有榜的平台。 */
export const sourcesWithoutCharts: ComputedRef<readonly string[]> = computed(() => {
  const live = discover.platforms
    .map((p) => (p && typeof p.id === 'string' ? p.id.trim() : ''))
    .filter((id) => id.length > 0);
  return chartlessPlatformIds(live, DISCOVER_SECTIONS.map((p) => p.plat));
});

export const activePlatformMeta: ComputedRef<DiscoverPlatformGroup> = computed(
  () => DISCOVER_SECTIONS.find((p) => p.plat === discover.activePlat)
    || { plat: discover.activePlat, sections: [] },
);

export function platformSections(plat: string): readonly DiscoverSection[] {
  return resolveTitles((DISCOVER_SECTIONS.find((p) => p.plat === plat) || { sections: [] }).sections);
}

export function sectionState(sec: string): DiscoverSectionState {
  if (!discover.sections[sec]) {
    discover.sections[sec] = { data: [], loading: false, error: '', loaded: false };
  }
  return discover.sections[sec];
}

export function activeSection(plat: string = discover.activePlat): DiscoverSection | null {
  const list = platformSections(plat);
  const chosen = discover.activeSec[plat];
  return list.find((s) => s.sec === chosen) || list[0] || null;
}

export async function initDiscover(): Promise<void> {
  const [platforms, health] = await Promise.all([
    callSafe<PlatformInfo[], PlatformInfo[]>('getPlatforms', [], []),
    callSafe<SourceHealthMap | null>('getSourceHealth', [], null),
  ]);
  discover.platforms = Array.isArray(platforms) ? platforms : [];
  rememberPlatformNames(discover.platforms);
  discover.sourceHealth = health;
  await ensurePlatform(discover.activePlat, true);
}

export function showPlatform(plat: string): void {
  discover.activePlat = plat;
  void ensurePlatform(plat);
}

export function showSection(plat: string, sec: string): void {
  discover.activeSec[plat] = sec;
  void ensureSection(sec);
}

export async function ensurePlatform(plat: string, force = false): Promise<void> {
  const sec = activeSection(plat);
  if (!sec) return;
  if (force || !sectionState(sec.sec).loaded) await ensureSection(sec.sec, force);
}

export async function ensureSection(sec: string, force = false): Promise<void> {
  const st = sectionState(sec);
  if (st.loading) return;
  if (st.loaded && !force) return;
  st.loading = true;
  st.error = '';
  try {
    const r = await call<HomeSectionResult>('getHomeSection', sec);
    if (r && r.ok) {
      const data: unknown[] = Array.isArray(r.data) ? r.data : [];
      const songs = await songsForSection(sec, data);
      st.data = songs;
      st.error = songs.length ? '' : t('home.sectionUnavailable');
    } else {
      st.data = [];
      st.error = (r && r.error) || t('home.loadFailed');
    }
    st.loaded = true;
  } catch (e) {
    st.data = [];
    st.error = errMessage(e) || t('home.loadFailed');
    st.loaded = true;
  } finally {
    st.loading = false;
  }
}

/** 从 unknown 异常里取可读文案（与原实现的 `(e && e.message) || 兜底` 等价） */
function errMessage(e: unknown): string {
  if (e && typeof e === 'object' && 'message' in e) {
    const m = (e as { message?: unknown }).message;
    if (typeof m === 'string') return m;
  }
  return '';
}

function sectionExpand(sec: string): DiscoverSectionExpand | '' {
  const meta = DISCOVER_SECTIONS
    .flatMap((p) => p.sections)
    .find((s) => s.sec === sec);
  return meta?.expand || '';
}

/**
 * 榜单分区的 data 已经是歌曲。歌单 / 歌手分区先取前几条摘要，
 * 再各拉几首，收成带来源名的一首榜。
 * kind 跟着分区走：只有歌单会在歌曲上留下 id 和平台，
 * 榜单和歌手都没有「打开这一个歌单」的身份。
 */
async function songsForSection(sec: string, data: unknown[]): Promise<Song[]> {
  const expand = sectionExpand(sec);
  if (!expand) return normalizeSongs(data);
  const platform = sec.split('.')[0] || '';
  const refs = readDiscoverSources(data, DISCOVER_FEED_CAPS.sources, platform)
    .map((ref) => ({ ...ref, kind: expand }));
  const limit = DISCOVER_FEED_CAPS.perSource;
  const bundles = await collectDiscoverBundles(refs, (ref) => (
    expand === 'playlist'
      ? call('getPlaylistSongs', ref.source, ref.id, limit)
      : call('getSingerSongs', ref.id, limit, ref.source || '')
  ));
  return expandDiscoverFeed(bundles);
}

export function reloadActive(): void {
  const sec = activeSection();
  if (sec) void ensureSection(sec.sec, true);
}

export const platformNameMap: ComputedRef<Record<string, string>> = computed(() => {
  const map: Record<string, string> = {};
  for (const p of discover.platforms) map[p.id] = p.name;
  return map;
});

export function platformLabel(id: string): string {
  return platformNameMap.value[id] || platformName(id);
}