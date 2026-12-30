/**
 * core/playerErrors.ts —— 播放链路异常分类（纯函数）
 *
 * 从 stores/player.ts 抽离：区分「后台省电暂停」「用户打断的良性竞态」与
 * 真正要写进 player.error 的失败。不读写 audio 元素与响应式状态，单测直接跑。
 */

/** 从 unknown 异常里取可读文案（等价于 (e && e.message) || ''） */
export function errorMessage(e: unknown): string {
  if (e && typeof e === 'object' && 'message' in e) {
    const m = (e as { message?: unknown }).message;
    if (typeof m === 'string') return m;
  }
  return '';
}

/** Chromium 在后台为省电暂停静音媒体时抛的 AbortError。 */
export function isPowerSavePause(e: unknown): boolean {
  return /paused to save power/i.test(errorMessage(e));
}

/**
 * play() 被 pause()/换源打断时 Chromium 抛 AbortError，message 形如
 * "The play() request was interrupted by a call to pause()"。这是取流/缓冲
 * 期间的正常竞态（如加载时按暂停、快速切歌），不是真正的播放失败，
 * 不应写进 player.error 显示给用户。
 */
export function isBenignPlayError(e: unknown): boolean {
  if (e instanceof DOMException && e.name === 'AbortError') return true;
  const msg = errorMessage(e);
  return !!msg && /play\(\) request was interrupted|interrupted by a call to pause|AbortError/i.test(msg);
}
