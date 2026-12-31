/**
 * core/replayGain.ts —— ReplayGain 响度均衡纯计算（无 DOM / 无音频节点）
 *
 * 本地文件扫描时把标签落成歌曲对象的四个平铺字段：
 *   replayGainTrackDb / replayGainAlbumDb / replayGainTrackPeak / replayGainAlbumPeak
 * 播放时由这里换算成 Web Audio 增益节点上的线性倍数。
 *
 * 模式语义（不做隐式补值）：
 *   off    关：增益恒为 1
 *   track  单曲：只用单曲增益标签，缺标签就不调整
 *   album  专辑：只用专辑增益标签，缺标签就不调整
 *   smart  智能：有单曲用单曲，否则用专辑；都没有（如在线流）就不调整
 *
 * 防削波：有峰值标签时，增益后的峰值不得超过 1.0（线性增益上限 = 1 / peak）。
 * 缺峰值标签时不靠猜，保留换算后的增益本身。
 */

export const REPLAY_GAIN_MODES = Object.freeze(['off', 'track', 'album', 'smart'] as const);
export type ReplayGainMode = (typeof REPLAY_GAIN_MODES)[number];

export const REPLAY_GAIN_PREF_KEY = 'replayGainMode';

/** 标签的合理范围；超出按边界钳制，防脏标签把耳朵炸了 */
export const REPLAY_GAIN_DB_MIN = -30;
export const REPLAY_GAIN_DB_MAX = 30;

export interface ReplayGainTags {
  trackDb: number | null;
  albumDb: number | null;
  trackPeak: number | null;
  albumPeak: number | null;
}

export function normalizeReplayGainMode(raw: unknown): ReplayGainMode {
  if (typeof raw === 'string') {
    const v = raw.trim().toLowerCase();
    if (v === 'off' || v === 'track' || v === 'album' || v === 'smart') return v;
  }
  return 'off';
}

/** 解析增益（dB）。接受数字、带 dB 后缀的字符串、music-metadata 的 { dB, ratio }。 */
export function parseGainDb(raw: unknown): number | null {
  let value: number | null = null;
  if (typeof raw === 'number') {
    if (Number.isFinite(raw)) value = raw;
  } else if (typeof raw === 'string') {
    const m = raw.trim().match(/^([+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?)\s*(?:db)?$/i);
    if (m) value = Number(m[1]);
  } else if (raw && typeof raw === 'object') {
    const o = raw as { dB?: unknown; ratio?: unknown };
    if (typeof o.dB === 'number' && Number.isFinite(o.dB)) value = o.dB;
    else if (typeof o.ratio === 'number' && Number.isFinite(o.ratio) && o.ratio > 0) {
      value = 20 * Math.log10(o.ratio);
    }
  }
  if (value === null || !Number.isFinite(value)) return null;
  return Math.min(REPLAY_GAIN_DB_MAX, Math.max(REPLAY_GAIN_DB_MIN, value));
}

/** 解析峰值（线性 0..∞）。非正数 / 非有限值一律当缺失。 */
export function parsePeak(raw: unknown): number | null {
  let value: number | null = null;
  if (typeof raw === 'number') {
    if (Number.isFinite(raw)) value = raw;
  } else if (typeof raw === 'string') {
    const m = raw.trim().match(/^([+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?)$/i);
    if (m) value = Number(m[1]);
  } else if (raw && typeof raw === 'object') {
    const o = raw as { ratio?: unknown };
    if (typeof o.ratio === 'number' && Number.isFinite(o.ratio)) value = o.ratio;
  }
  if (value === null || !Number.isFinite(value) || value <= 0) return null;
  return value;
}

export function readReplayGainTags(song: unknown): ReplayGainTags {
  const s = (song && typeof song === 'object' ? song : {}) as Record<string, unknown>;
  return {
    trackDb: parseGainDb(s.replayGainTrackDb),
    albumDb: parseGainDb(s.replayGainAlbumDb),
    trackPeak: parsePeak(s.replayGainTrackPeak),
    albumPeak: parsePeak(s.replayGainAlbumPeak),
  };
}

interface SelectedGain {
  db: number;
  peak: number | null;
}

function selectGain(mode: ReplayGainMode, tags: ReplayGainTags): SelectedGain | null {
  if (mode === 'track') {
    return tags.trackDb === null ? null : { db: tags.trackDb, peak: tags.trackPeak };
  }
  if (mode === 'album') {
    return tags.albumDb === null ? null : { db: tags.albumDb, peak: tags.albumPeak };
  }
  if (mode === 'smart') {
    if (tags.trackDb !== null) return { db: tags.trackDb, peak: tags.trackPeak };
    if (tags.albumDb !== null) return { db: tags.albumDb, peak: tags.albumPeak };
  }
  return null;
}

/** 当前模式对这首歌选中的增益（dB）；没有可用的就不返回（null）。 */
export function effectiveReplayGainDb(mode: ReplayGainMode, song: unknown): number | null {
  const picked = selectGain(mode, readReplayGainTags(song));
  return picked ? picked.db : null;
}

/**
 * 线性增益倍数（给 GainNode.gain）。
 * 峰值限制：linear * peak > 1 时降到 1 / peak，宁少推一点削波。
 */
export function replayGainLinear(mode: ReplayGainMode, song: unknown): number {
  const picked = selectGain(mode, readReplayGainTags(song));
  if (!picked) return 1;
  let linear = Math.pow(10, picked.db / 20);
  if (!Number.isFinite(linear) || linear <= 0) return 1;
  if (picked.peak !== null && picked.peak > 0 && linear * picked.peak > 1) {
    linear = 1 / picked.peak;
  }
  if (Math.abs(linear - 1) < 1e-9) return 1;
  return linear;
}

/** 播放条徽标：模式开着且当前曲确实取到了增益 */
export function replayGainActiveFor(mode: ReplayGainMode, song: unknown): boolean {
  return effectiveReplayGainDb(mode, song) !== null;
}
