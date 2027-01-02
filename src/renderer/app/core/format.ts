/**
 * core/format.ts —— 展示层格式化（纯函数，可单测）
 *
 * 入参统一按 unknown 接收：这些函数本身就是「把任意脏数据渲染成文案」的边界，
 * 内部经 Number()/String() 归一，非法值按 0/空串处理。
 */
import { currentLang, t } from './translate';

export function fmtDuration(sec: unknown): string {
  const s = Math.max(0, Math.floor(Number(sec) || 0));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const r = s % 60;
  if (h > 0) return `${h}:${String(m).padStart(2, '0')}:${String(r).padStart(2, '0')}`;
  return `${m}:${String(r).padStart(2, '0')}`;
}

export function fmtDurationMs(ms: unknown): string {
  return fmtDuration((Number(ms) || 0) / 1000);
}

export function fmtSize(bytes: unknown): string {
  const n = Number(bytes) || 0;
  if (n < 1024) return `${n} B`;
  if (n < 1024 ** 2) return `${(n / 1024).toFixed(1)} KB`;
  if (n < 1024 ** 3) return `${(n / 1024 ** 2).toFixed(1)} MB`;
  return `${(n / 1024 ** 3).toFixed(2)} GB`;
}

/**
 * 计数分档。中文走「万 / 亿」，英文走「K / M」——
 * 两套分档的阈值与除数都不同，所以都跟着当前语言走。
 */
export function fmtCount(n: unknown): string {
  const v = Number(n) || 0;
  if (currentLang() === 'en') {
    if (v < 1000) return String(v);
    if (v < 1000000) return t('common.countTenThousand', { n: (v / 1000).toFixed(1) });
    return t('common.countHundredMillion', { n: (v / 1000000).toFixed(1) });
  }
  if (v < 10000) return String(v);
  if (v < 100000000) return t('common.countTenThousand', { n: (v / 10000).toFixed(1) });
  return t('common.countHundredMillion', { n: (v / 100000000).toFixed(1) });
}

export function fmtDate(ts: unknown, withTime = false): string {
  const d = ts instanceof Date ? ts : new Date(Number(ts) || 0);
  if (Number.isNaN(d.getTime()) || !Number(ts)) return '—';
  const p = (x: number): string => String(x).padStart(2, '0');
  const base = `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
  return withTime ? `${base} ${p(d.getHours())}:${p(d.getMinutes())}` : base;
}

export function timeAgo(ts: unknown): string {
  const ms = Number(ts) || 0;
  if (!ms) return '—';
  const diff = Date.now() - ms;
  if (diff < 60_000) return t('common.timeJustNow');
  if (diff < 3600_000) return t('common.timeMinutesAgo', { n: Math.floor(diff / 60_000) });
  if (diff < 86400_000) return t('common.timeHoursAgo', { n: Math.floor(diff / 3600_000) });
  if (diff < 86400_000 * 30) return t('common.timeDaysAgo', { n: Math.floor(diff / 86400_000) });
  return fmtDate(ms);
}

/**
 * 平台唯一标识 → 显示名；未知平台回退原值。
 *
 * 表里只放平台专有名词（网易云 / QQ 音乐 / 酷狗 …）—— 那是品牌名，
 * 不随界面语言变。「全部」「本地」不是品牌名，走语言包。
 */
const PLATFORM_NAMES: Readonly<Record<string, string>> = Object.freeze({
  netease: '网易云',
  qq: 'QQ 音乐',
  kugou: '酷狗',
  kuwo: '酷我',
  migu: '咪咕',
  bilibili: 'B 站',
  soda: '汽水',
  fivesing: '5sing',
});

/** 需要随语言变的两档：平台筛选里的「全部」与本地库。 */
function platformLabel(id: string): string {
  if (id === 'all') return t('search.all');
  if (id === 'local') return t('mine.local');
  return PLATFORM_NAMES[id] || '';
}

/**
 * 已注册、但不在上面这张旧表里的平台显示名。
 * 由 getPlatforms 的 manifest.name 灌入，避免每加一个源就改这张表或 i18n。
 * 表里已经有显示名的源不在这里覆盖，以免搜索结果里的标签改口。
 */
const liveNames: Record<string, string> = {};

/** get-platforms 下发的 playReferer（manifest 声明），按平台 id 存。 */
const liveReferers: Record<string, string> = {};

export function rememberPlatformNames(
  list: readonly { id?: unknown; name?: unknown; playReferer?: unknown }[] | null | undefined,
): void {
  if (!Array.isArray(list)) return;
  for (const item of list) {
    const id = String((item && item.id) || '').trim().toLowerCase();
    const name = String((item && item.name) || '').trim();
    const referer = String((item && item.playReferer) || '').trim();
    if (!id) continue;
    if (name && !platformLabel(id)) liveNames[id] = name;
    if (referer) liveReferers[id] = referer;
  }
}

/** 播放代理用的来源页；未下发的平台返回空串（与旧表一致的兜底语义）。 */
export function platformPlayReferer(source: unknown): string {
  const k = String(source || '').toLowerCase();
  return liveReferers[k] || '';
}

export function platformName(source: unknown): string {
  const k = String(source || '').toLowerCase();
  // 与原实现一致：未知平台原样回退 source 本身（调用方按字符串展示）
  return platformLabel(k) || liveNames[k] || (source as string) || t('pl.row.unknownTitle');
}

/**
 * 音质档位 → 展示文案。
 * 是函数不是常量表：文案随语言变，模块加载时定死就不跟切换了。
 */
function qualityLabelText(id: string): string {
  if (id === 'standard') return t('common.qualityStandard');
  if (id === 'hq') return t('common.qualityHq');
  if (id === 'lossless') return t('common.qualityLossless');
  return '';
}

export function qualityLabel(q: unknown): string {
  const raw = q ? String(q) : '';
  const k = raw.toLowerCase();
  return qualityLabelText(k) || raw || t('common.qualityStandard');
}

/** 歌曲行右侧的音质徽标所需字段（与 core/song 的 Song 结构兼容） */
export interface QualitySource {
  lossless?: unknown;
  quality?: unknown;
  bitrate?: unknown;
}

/** 歌曲行右侧的音质徽标：优先看解析结果，其次看平台声明 */
export function qualityBadge(song: unknown): string {
  if (!song || typeof song !== 'object') return '—';
  const s = song as QualitySource;
  if (s.lossless || s.quality === 'lossless') return 'FLAC';
  if (s.quality === 'hq' || Number(s.bitrate) >= 320) return '320K';
  return '128K';
}

export function fmtBitrate(kbps: unknown): string {
  const n = Number(kbps) || 0;
  return n > 0 ? `${n} kbps` : '—';
}

/** 百分比夹取，用于进度条/音量 */
export function pct(cur: unknown, total: unknown): number {
  const c = Number(cur) || 0;
  const t = Number(total) || 0;
  if (!t || t <= 0) return 0;
  return Math.min(100, Math.max(0, (c / t) * 100));
}