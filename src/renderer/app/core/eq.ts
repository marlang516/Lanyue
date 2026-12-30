/**
 * core/eq.ts —— EQ 预设与增益换算（零 DOM 依赖，单测直接跑）
 *
 * 数值与旧层 src/renderer/js/player/eq.js 逐字一致：预设曲线、-12..12 dB 钳制、
 * 链首固定 trim（最大正抬升取反）、"custom" 哨兵。旧层删除后这些规则随界面
 * 一起消失，audioPool 里只剩下滤波器骨架 —— 这里把它们收回来，音频图与
 * 设置界面共用同一份定义。
 */
import { EQ_BANDS } from './eqBands';

export const EQ_GAIN_MIN = -12;
export const EQ_GAIN_MAX = 12;
export const EQ_PRESET_CUSTOM = 'custom';
export const EQ_PRESET_FLAT = 'flat';

/** 各段预设曲线 dB：[60Hz, 230Hz, 910Hz, 3.6kHz, 14kHz] */
export const EQ_PRESETS: Readonly<Record<string, readonly number[]>> = Object.freeze({
  flat: Object.freeze([0, 0, 0, 0, 0]),
  pop: Object.freeze([2, 3, 1, 2, 3]),
  rock: Object.freeze([4, 2, -1, 1, 3]),
  classic: Object.freeze([1, 1, 2, 2, 1]),
  vocal: Object.freeze([-1, 2, 4, 3, 0]),
  dance: Object.freeze([4, 1, 0, 0, 3]),
  jazz: Object.freeze([2, 3, 2, 1, 3]),
  bass: Object.freeze([6, 3, -1, -1, 0]),
});

export const EQ_PRESET_NAMES: readonly string[] = Object.freeze(Object.keys(EQ_PRESETS));

/** 频段显示标签：数字与单位，不随界面语言变 */
export const EQ_BAND_LABELS: readonly string[] = Object.freeze(['60Hz', '230Hz', '910Hz', '3.6kHz', '14kHz']);

export function clampEqGain(value: unknown): number {
  const n = Number(value);
  if (!Number.isFinite(n)) return 0;
  return Math.max(EQ_GAIN_MIN, Math.min(EQ_GAIN_MAX, n));
}

export function flatEqGains(): number[] {
  return EQ_BANDS.map(() => 0);
}

/** 任意输入收成一条合法曲线；段数不对或含非数字时回落到平坦曲线 */
export function normalizeEqGains(raw: unknown): number[] {
  if (!Array.isArray(raw) || raw.length !== EQ_BANDS.length) return flatEqGains();
  if (!raw.every((g) => typeof g === 'number' && Number.isFinite(g))) return flatEqGains();
  return raw.map(clampEqGain);
}

/** 曲线 → 预设名；认不出返回 null，不挑"最接近的" */
export function matchEqPresetName(gains: readonly unknown[] | null | undefined): string | null {
  if (!Array.isArray(gains) || gains.length !== EQ_BANDS.length) return null;
  const hit = EQ_PRESET_NAMES.find((name) => EQ_PRESETS[name].every((g, i) => g === Number(gains[i])));
  return hit || null;
}

/** eqPreset 持久化值：匹配到内置预设就用其名，否则写 custom */
export function eqPresetNameOf(gains: readonly unknown[] | null | undefined): string {
  return matchEqPresetName(gains) || EQ_PRESET_CUSTOM;
}

/** 链首固定 trim dB：最大单段正抬升取反，平坦/全负为 0 */
export function eqPreampTrimDb(gains: readonly unknown[] | null | undefined): number {
  if (!Array.isArray(gains) || !gains.length) return 0;
  let maxBoost = 0;
  for (const g of gains) {
    const n = Number(g);
    if (Number.isFinite(n) && n > maxBoost) maxBoost = n;
  }
  return maxBoost > 0 ? -maxBoost : 0;
}

/** 旁路时等效曲线全 0（滤波器仍在链上，只是透明） */
export function effectiveEqGains(gains: readonly unknown[] | null | undefined, bypass: boolean): number[] {
  if (bypass) return flatEqGains();
  return normalizeEqGains(gains);
}

/** 是否真的在改变声音：未旁路且至少一段非 0 */
export function eqProfileActive(gains: readonly unknown[] | null | undefined, bypass: boolean): boolean {
  if (bypass) return false;
  return normalizeEqGains(gains).some((g) => g !== 0);
}

/** 启动恢复：坏的 eqGains 按 eqPreset 兜底，present 名字只作兜底线索 */
export function resolveStoredEq(
  rawGains: unknown,
  storedPreset: unknown,
  rawBypass: unknown,
): { gains: number[]; bypass: boolean; preset: string } {
  const presetName = typeof storedPreset === 'string' && EQ_PRESET_NAMES.includes(storedPreset)
    ? storedPreset
    : EQ_PRESET_FLAT;
  const valid = Array.isArray(rawGains)
    && rawGains.length === EQ_BANDS.length
    && rawGains.every((g) => typeof g === 'number' && Number.isFinite(g));
  const gains = valid ? normalizeEqGains(rawGains) : EQ_PRESETS[presetName].slice();
  return {
    gains,
    bypass: rawBypass === true,
    preset: eqPresetNameOf(gains),
  };
}
