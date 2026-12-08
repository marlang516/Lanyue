/**
 * 重启后续播的秒数。只记住一首，下一次真正开播时用掉。
 * 不持有 audio 元素。
 */

export function clampProgressSec(value: unknown): number {
  const n = Number(value);
  if (!Number.isFinite(n) || n <= 0) return 0;
  return n;
}

export function createResumePoint() {
  let key = '';
  let sec = 0;
  return {
    arm(nextKey: string, nextSec: unknown): void {
      key = String(nextKey || '');
      sec = key ? clampProgressSec(nextSec) : 0;
    },
    /** 只看不用掉：出声前先把进度停在这一秒。 */
    peek(nextKey: string): number {
      return key && nextKey === key ? sec : 0;
    },
    take(nextKey: string): number {
      if (!key || nextKey !== key || !(sec > 0)) {
        if (key && nextKey && nextKey !== key) {
          key = '';
          sec = 0;
        }
        return 0;
      }
      const out = sec;
      key = '';
      sec = 0;
      return out;
    },
  };
}
