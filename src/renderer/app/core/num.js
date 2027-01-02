/**
 * 渲染层几个视觉模块共用的数字归一化。
 *
 * 收口之前 clamp01 在 coverParticles / spectrumAtmosphere / starlightStage /
 * lyricMotion 各写了一份，四份对 NaN 与越界值的取法还不完全一样。
 */

/**
 * 收进 0..1。非有限数（NaN、±Infinity、非数字串）与负数一律落到 0。
 * @param {unknown} value
 * @returns {number}
 */
export function clamp01(value) {
  const n = Number(value);
  if (!Number.isFinite(n) || n <= 0) return 0;
  if (n >= 1) return 1;
  return n;
}

/** 一帧的步长上限。切后台再回来时的那一大跳不能拿来积分。 */
export const MAX_FRAME_SEC = 0.4;

/**
 * 毫秒一帧夹成秒：负值、NaN 归零，超过 MAX_FRAME_SEC 的按上限走。
 * @param {number} dtMs
 * @returns {number}
 */
export function deltaSeconds(dtMs) {
  return Math.max(0, Math.min(Number(dtMs) || 0, MAX_FRAME_SEC * 1000)) / 1000;
}
