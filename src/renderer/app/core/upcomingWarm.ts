/**
 * 后面几首的封面和歌词预热。
 * 只决定「预热谁、同一地址不重复解码、解析结果按最近使用保留」。
 * 不持有 audio 元素，也不改正在显示的歌词。
 */
import { neighborIndex } from './skipPrep';
import type { PrepMode } from './skipPrep';

export const UPCOMING_WARM_COUNT = 3;

/** 顺序 / 列表循环里，当前这首之后最多 count 首。随机和单曲循环返回空。 */
export function upcomingIndexes(len: number, index: number, mode: PrepMode, count = UPCOMING_WARM_COUNT): number[] {
  const out: number[] = [];
  let cursor = index;
  const cap = Number.isFinite(count) ? Math.max(0, Math.trunc(count)) : UPCOMING_WARM_COUNT;
  for (let n = 0; n < cap; n += 1) {
    const next = neighborIndex(len, cursor, mode, 1);
    if (next == null || next === index || out.includes(next)) break;
    out.push(next);
    cursor = next;
  }
  return out;
}

export function createCoverWarmer(decode: (url: string) => void, max = 12) {
  const seen = new Set<string>();
  const order: string[] = [];
  const cap = Math.max(1, Math.trunc(max));
  return {
    warm(urls: readonly string[]): void {
      for (const raw of urls) {
        const url = String(raw || '').trim();
        if (!url || seen.has(url)) continue;
        seen.add(url);
        order.push(url);
        decode(url);
        while (order.length > cap) {
          const old = order.shift();
          if (old) seen.delete(old);
        }
      }
    },
  };
}

export function createLru<T>(max: number) {
  const map = new Map<string, T>();
  const cap = Math.max(1, Math.trunc(max));
  return {
    get(key: string): T | undefined {
      if (!map.has(key)) return undefined;
      const value = map.get(key) as T;
      map.delete(key);
      map.set(key, value);
      return value;
    },
    set(key: string, value: T): void {
      if (!key) return;
      map.delete(key);
      map.set(key, value);
      while (map.size > cap) {
        const oldest = map.keys().next().value;
        if (oldest === undefined) break;
        map.delete(oldest);
      }
    },
  };
}
