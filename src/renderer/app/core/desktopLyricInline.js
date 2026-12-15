/**
 * 桌面歌词窗内联脚本里的纯判定。不碰 DOM，也不改 CSP。
 *
 * desktop-lyric.html 仍留着同一份拷贝，等内联脚本外置时再改成调用这里。
 * 行号二分和轨签名不另写：全屏页和桌面窗共用 lyricMotion.activeLineIndex、
 * desktopTrackSignature。这里补的是内联脚本里还没被单测罩住的决定：
 * 定位之后重画还是只点亮逐字、舞台时钟往前走、频谱抽样要不要绕开歌词、
 * 这一包要不要把微尘送进歌词路径。
 */

import { activeLineIndex, desktopTrackSignature } from './lyricMotion.js';

/**
 * @typedef {'render' | 'highlight' | 'none'} DesktopLyricPaint
 */

/**
 * @typedef {object} DesktopLyricLine
 * @property {number} t
 * @property {string} [text]
 */

/**
 * @typedef {object} DesktopLyricClock
 * @property {readonly DesktopLyricLine[]} lyrics
 * @property {string} lyricSig
 * @property {number} currentTime
 * @property {number} curIdx
 * @property {boolean} playing
 * @property {number} rate
 * @property {boolean} stage
 * @property {number} anchorMs
 * @property {number} anchorTime
 * @property {boolean} clockArmed
 * @property {DesktopLyricPaint} paint
 */

/**
 * @typedef {object} DesktopLyricPacket
 * @property {readonly number[]} [spectrum]
 * @property {number} [currentTime]
 * @property {boolean} [stage]
 * @property {boolean} [playing]
 * @property {number} [rate]
 * @property {readonly DesktopLyricLine[]} [lyrics]
 * @property {boolean} [coverParticles]
 */

/**
 * @typedef {DesktopLyricClock & {
 *   spectrumOnly: boolean,
 *   publishSpectrum: boolean,
 *   publishDust: boolean,
 *   dropped: boolean,
 *   touchedClock: boolean,
 *   replacedLyrics: boolean,
 * }} DesktopLyricPacketResult
 */

/**
 * 只带频谱柱的抽样。没有 currentTime / stage / lyrics。
 * 这种包不能重置歌词时钟，也不能换轨。
 * 与 desktop-lyric.html 的 isSpectrumSample 同一条件。
 * @param {DesktopLyricPacket | null | undefined} data
 * @returns {boolean}
 */
export function isSpectrumSample(data) {
  return !!(data && Array.isArray(data.spectrum)
    && typeof data.currentTime !== 'number'
    && typeof data.stage !== 'boolean'
    && !data.lyrics);
}

/**
 * 微尘跟着整包状态走。空包和频谱抽样都不进微尘。
 * @param {DesktopLyricPacket | null | undefined} data
 * @returns {boolean}
 */
export function publishesCoverDust(data) {
  return !!data && !isSpectrumSample(data);
}

/**
 * 微尘运行时还没挂上时，画布是否藏起。
 * 与内联 `!(packet.stage && packet.coverParticles)` 一致。
 * @param {{ stage?: unknown, coverParticles?: unknown } | null | undefined} packet
 * @returns {boolean}
 */
export function coverDustCanvasHidden(packet) {
  const src = packet || {};
  return !(src.stage && src.coverParticles);
}

/**
 * 舞台时钟从锚点往前推。rate 为 0 / NaN / 空时按 1，负数保留。
 * 与内联 `stageAnchorTime + ((now - stageAnchorMs) / 1000) * (stageRate || 1)` 一致。
 * @param {number} anchorTime
 * @param {number} anchorMs
 * @param {number} nowMs
 * @param {number} rate
 * @returns {number}
 */
export function projectStageClock(anchorTime, anchorMs, nowMs, rate) {
  return anchorTime + ((nowMs - anchorMs) / 1000) * (rate || 1);
}

/**
 * 不在舞台上，或没在播，这一拍停住。不改已经显示的时间。
 * @param {boolean} stageWall
 * @param {boolean} playing
 * @returns {boolean}
 */
export function shouldRunStageClock(stageWall, playing) {
  return !!stageWall && !!playing;
}

/**
 * locate() 去掉 DOM 之后的决定。
 * 行号用 activeLineIndex（与内联二分同一结果：最后一个 t <= 当前时间的行）。
 * 空轨且行号已经是 -1 时不重画；换行或换轨（行号对不上）重画；同一行只点亮逐字。
 * @param {readonly { t: number }[] | null | undefined} lyrics
 * @param {number} currentTime
 * @param {number} curIdx
 * @returns {{ curIdx: number, paint: DesktopLyricPaint }}
 */
export function stepDesktopLocate(lyrics, currentTime, curIdx) {
  const list = Array.isArray(lyrics) ? lyrics : [];
  const at = typeof curIdx === 'number' && Number.isFinite(curIdx) ? curIdx : -1;
  if (!list.length) {
    if (at !== -1) return { curIdx: -1, paint: 'render' };
    return { curIdx: -1, paint: 'none' };
  }
  const idx = activeLineIndex(list, currentTime);
  if (idx !== at) return { curIdx: idx, paint: 'render' };
  return { curIdx: idx, paint: 'highlight' };
}

/**
 * data.lyrics 为真时才调用。签名没变就留着原来的数组和行号。
 * 换轨把行号打成 -2，下一拍 locate 一定会重画。
 * @param {readonly DesktopLyricLine[]} lyrics
 * @param {string} lyricSig
 * @param {number} curIdx
 * @param {readonly DesktopLyricLine[] | null | undefined} next
 * @returns {{ lyrics: readonly DesktopLyricLine[], lyricSig: string, curIdx: number, replaced: boolean }}
 */
export function assignDesktopLyrics(lyrics, lyricSig, curIdx, next) {
  const list = Array.isArray(next) ? next : [];
  const sig = desktopTrackSignature(list);
  if (sig === lyricSig) {
    return { lyrics, lyricSig, curIdx, replaced: false };
  }
  return { lyrics: list, lyricSig: sig, curIdx: -2, replaced: true };
}

/**
 * @param {DesktopLyricPaint | null | undefined} paint
 * @returns {DesktopLyricPaint}
 */
function asPaint(paint) {
  if (paint === 'render' || paint === 'highlight') return paint;
  return 'none';
}

/**
 * @param {Partial<DesktopLyricClock> | null | undefined} state
 * @returns {DesktopLyricClock}
 */
export function normalizeDesktopLyricClock(state) {
  const src = state || {};
  const rate = typeof src.rate === 'number' && src.rate ? src.rate : 1;
  return {
    lyrics: Array.isArray(src.lyrics) ? src.lyrics : [],
    lyricSig: typeof src.lyricSig === 'string' ? src.lyricSig : '',
    currentTime: typeof src.currentTime === 'number' ? src.currentTime : 0,
    curIdx: typeof src.curIdx === 'number' && Number.isFinite(src.curIdx) ? src.curIdx : -1,
    playing: !!src.playing,
    rate,
    stage: !!src.stage,
    anchorMs: typeof src.anchorMs === 'number' ? src.anchorMs : 0,
    anchorTime: typeof src.anchorTime === 'number' ? src.anchorTime : 0,
    clockArmed: !!src.clockArmed,
    paint: asPaint(src.paint),
  };
}

/**
 * @returns {DesktopLyricClock}
 */
export function createDesktopLyricClock() {
  return normalizeDesktopLyricClock(null);
}

/**
 * 收一包桌面歌词消息。频谱抽样原样退回歌词状态。
 * @param {Partial<DesktopLyricClock> | null | undefined} state
 * @param {DesktopLyricPacket | null | undefined} data
 * @param {number} nowMs
 * @returns {DesktopLyricPacketResult}
 */
export function applyDesktopLyricPacket(state, data, nowMs) {
  const prev = normalizeDesktopLyricClock(state);
  if (!data) {
    return {
      ...prev,
      spectrumOnly: false,
      publishSpectrum: false,
      publishDust: false,
      dropped: true,
      touchedClock: false,
      replacedLyrics: false,
    };
  }
  if (isSpectrumSample(data)) {
    return {
      ...prev,
      spectrumOnly: true,
      publishSpectrum: true,
      publishDust: false,
      dropped: false,
      touchedClock: false,
      replacedLyrics: false,
    };
  }

  let { playing, rate, stage, clockArmed, anchorMs, anchorTime } = prev;
  let { lyrics, lyricSig, curIdx } = prev;
  let replacedLyrics = false;
  if (typeof data.playing === 'boolean') playing = data.playing;
  if (typeof data.rate === 'number' && data.rate > 0) rate = data.rate;
  if (typeof data.stage === 'boolean') {
    stage = data.stage;
    if (!data.stage) clockArmed = false;
  }
  if (data.lyrics) {
    const assigned = assignDesktopLyrics(lyrics, lyricSig, curIdx, data.lyrics);
    lyrics = assigned.lyrics;
    lyricSig = assigned.lyricSig;
    curIdx = assigned.curIdx;
    replacedLyrics = assigned.replaced;
  }
  const currentTime = typeof data.currentTime === 'number' ? data.currentTime : prev.currentTime;
  const located = stepDesktopLocate(lyrics, currentTime, curIdx);
  if (stage) {
    anchorMs = nowMs;
    anchorTime = currentTime;
    clockArmed = playing;
  }
  const stopped = typeof data.stage === 'boolean' && data.stage === false;
  return {
    lyrics,
    lyricSig,
    currentTime,
    curIdx: located.curIdx,
    playing,
    rate,
    stage,
    anchorMs,
    anchorTime,
    clockArmed,
    paint: located.paint,
    spectrumOnly: false,
    publishSpectrum: true,
    publishDust: true,
    dropped: false,
    touchedClock: stage || stopped,
    replacedLyrics,
  };
}

/**
 * 舞台模式自己往前走的一拍。暂停或不在舞台上时时间不动，也不重定位。
 * @param {Partial<DesktopLyricClock> | null | undefined} state
 * @param {number} nowMs
 * @returns {DesktopLyricClock}
 */
export function advanceDesktopLyricClock(state, nowMs) {
  const prev = normalizeDesktopLyricClock(state);
  if (!shouldRunStageClock(prev.stage, prev.playing)) return prev;
  const currentTime = projectStageClock(prev.anchorTime, prev.anchorMs, nowMs, prev.rate);
  const located = stepDesktopLocate(prev.lyrics, currentTime, prev.curIdx);
  return {
    ...prev,
    currentTime,
    curIdx: located.curIdx,
    paint: located.paint,
  };
}
