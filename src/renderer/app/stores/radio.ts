/**
 * stores/radio.ts —— 场景电台状态
 *
 * 电台是「按预设关键词持续取歌」的队列：开台时抓一批、播到队尾再从下一组
 * 关键词/下一页续一批。取歌只经过 core/bridge 的 searchMusic，判据（去重、
 * 游标轮换、是否仍拥有当前队列）全在 core/radioPresets.ts 的纯函数里。
 *
 * 本模块不 import stores/player：player 在队尾钩子处 import 这里，
 * 这样不会形成环形依赖（也便于 node 单测直接加载本 store）。
 */
import { reactive } from 'vue';
import { callSafe } from '../core/bridge';
import { t } from '../core/translate';
import {
  advanceRadioCursor,
  currentRadioQuery,
  findPreset,
  pickRadioSongs,
  queueHasRadioSongs,
} from '../core/radioPresets';
import type { RadioCursor, RadioPreset, RadioPresetKind } from '../core/radioPresets';
import type { Song } from '../core/song';
import type { SearchSongResult } from './types';

/** 电台搜索走全部平台（与搜索页默认一致） */
const RADIO_SOURCE = 'all';
/** 开台第一批歌数 / 每次续播歌数 */
const INITIAL_BATCH = 30;
const REFILL_BATCH = 30;
/** 单次取歌最多打几次搜索，避免没结果时死循环 */
const MAX_QUERIES_PER_FETCH = 3;

interface RadioState {
  /** 正在收听的预设 id；空串 = 没有电台 */
  activeId: string;
  activeKind: '' | RadioPresetKind;
  loading: boolean;
  refilling: boolean;
  error: string;
  /** 本次电台已经收进队列的全部歌曲（从本台点播时按这份列表重排队列） */
  songs: Song[];
}

export const radio = reactive<RadioState>({
  activeId: '',
  activeKind: '',
  loading: false,
  refilling: false,
  error: '',
  songs: [],
});

let activePreset: RadioPreset | null = null;
let seenKeys = new Set<string>();
let cursor: RadioCursor = { kw: 0, page: 1 };
/** 每个预设下一次开台的起始关键词下标：同台「换一批」时轮换，避免总撞同一组歌 */
const nextStartKw = new Map<string, number>();
/** 会话序号：换台/结束后，迟到的旧搜索结果一律丢弃 */
let sessionSeq = 0;

function resetSession(): void {
  seenKeys = new Set<string>();
  cursor = { kw: 0, page: 1 };
}

async function fetchBatch(seq: number, wanted: number): Promise<Song[]> {
  const preset = activePreset;
  if (!preset) return [];
  const out: Song[] = [];
  let attempts = 0;
  while (out.length < wanted && attempts < MAX_QUERIES_PER_FETCH) {
    attempts += 1;
    const q = currentRadioQuery(preset, cursor);
    if (!q.keyword) break;
    cursor = advanceRadioCursor(cursor, preset.keywords.length);
    const r = await callSafe<SearchSongResult | null, null>(
      'searchMusic', [q.keyword, RADIO_SOURCE, q.page], null,
    );
    if (seq !== sessionSeq) return out;
    const picked = pickRadioSongs(seenKeys, r && r.songs, wanted - out.length);
    for (const k of picked.keys) seenKeys.add(k);
    if (picked.songs.length) {
      out.push(...picked.songs);
      break; // 一次够一批就收手，不为了凑满再打更多关键词
    }
  }
  return out;
}

/**
 * 开始（或重开）一个电台：重置会话、抓第一批歌并写入 radio.songs。
 * 成功返回 true；没搜到歌时 radio.error 有可读提示。
 */
export async function startRadio(presetId: string): Promise<boolean> {
  const preset = findPreset(presetId);
  if (!preset) return false;
  const seq = ++sessionSeq;
  activePreset = preset;
  resetSession();
  radio.activeId = preset.id;
  radio.activeKind = preset.kind;
  radio.songs = [];
  radio.error = '';
  radio.loading = true;
  radio.refilling = false;
  // 起点轮换：同一个电台「换一批」不会总撞上同一组歌
  const kwCount = preset.keywords.length;
  const from = nextStartKw.get(preset.id) || 0;
  cursor = { kw: kwCount > 1 ? from % kwCount : 0, page: 1 };
  nextStartKw.set(preset.id, (from + 1) % Math.max(1, kwCount));
  const fresh = await fetchBatch(seq, INITIAL_BATCH);
  if (seq !== sessionSeq) return false;
  radio.loading = false;
  if (!fresh.length) {
    radio.error = t('radio.empty');
    return false;
  }
  radio.songs = fresh;
  return true;
}

/**
 * 续播一批：从下一组关键词/下一页取歌，去重后追加进 radio.songs 并返回。
 * 没有新歌时返回空数组（调用方决定停下还是提示）。
 */
export async function refillRadio(): Promise<Song[]> {
  if (!activePreset || !radio.activeId) return [];
  if (radio.refilling) return [];
  const seq = sessionSeq;
  radio.refilling = true;
  try {
    const fresh = await fetchBatch(seq, REFILL_BATCH);
    if (seq !== sessionSeq) return [];
    if (fresh.length) radio.songs.push(...fresh);
    return fresh;
  } finally {
    if (seq === sessionSeq) radio.refilling = false;
  }
}

/** 结束电台：停止续播并清空电台状态（当前正在播的歌不受影响） */
export function stopRadio(): void {
  sessionSeq += 1;
  if (activePreset) nextStartKw.delete(activePreset.id);
  activePreset = null;
  resetSession();
  radio.activeId = '';
  radio.activeKind = '';
  radio.songs = [];
  radio.loading = false;
  radio.refilling = false;
  radio.error = '';
}

/** 当前队列是否仍属于这个电台（用户没换成别的歌单/队列） */
export function radioOwnsQueue(queue: unknown): boolean {
  if (!radio.activeId || !activePreset) return false;
  return queueHasRadioSongs(seenKeys, queue);
}

/** 当前电台的预设对象（没有电台时为 null） */
export function radioPreset(): RadioPreset | null {
  return activePreset;
}
