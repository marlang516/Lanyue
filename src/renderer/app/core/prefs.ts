/**
 * core/prefs.ts —— 偏好读写（get-pref / set-pref 契约）
 *
 * 所有偏好键必须与旧层一致，否则换界面等于换一套设置：
 *   theme / language / saveDir / localDirPath / discoverLayout / playQuality ...
 */
import { callSafe } from './bridge';
import { prefDefault as schemaDefault } from '../../../shared/prefSchema.mjs';

/** 偏好值：标量，或 eqGains 这类数字数组（历史落盘形状不能改成 JSON 字符串） */
export type PrefValue = string | number | boolean | null | number[];

/**
 * 读偏好。给了非 null 的 fallback 时返回值类型跟随 fallback，
 * 便于 JS 调用点拿到 string / number 而不是宽联合。
 */
export async function getPref<T extends Exclude<PrefValue, null>>(key: string, fallback: T): Promise<T>;
export async function getPref(key: string, fallback?: null): Promise<PrefValue>;
export async function getPref(key: string, fallback: PrefValue = null): Promise<PrefValue> {
  const v = await callSafe<PrefValue, null>('getPref', [key], null);
  return v === null || v === undefined ? fallback : v;
}

export async function setPref(key: string, value: PrefValue): Promise<boolean> {
  return callSafe<boolean, boolean>('setPref', [key, value], false);
}

/**
 * 键的默认值（唯一来源：src/shared/prefSchema.mjs）。
 * 调用点仍可显式传 fallback，未传时按 schema def 兜底。
 */
export function prefDefault(key: string): PrefValue {
  const def = schemaDefault(key);
  return def === undefined ? null : (def as PrefValue);
}

export async function getPrefBool(key: string, fallback?: boolean): Promise<boolean> {
  const v = await getPref(key, null);
  if (v === null) return fallback === undefined ? prefDefault(key) === true : fallback;
  return v === true || v === 'true' || v === 1 || v === '1';
}

export async function getPrefString(key: string, fallback?: string): Promise<string> {
  const v = await getPref(key, null);
  if (typeof v === 'string') return v;
  if (fallback !== undefined) return fallback;
  const def = prefDefault(key);
  return typeof def === 'string' ? def : '';
}

export async function getPrefNumber(key: string, fallback?: number): Promise<number> {
  const v = await getPref(key, null);
  if (v === null) return fallback === undefined ? Number(prefDefault(key)) || 0 : fallback;
  const n = Number(v);
  return Number.isFinite(n) ? n : (fallback === undefined ? Number(prefDefault(key)) || 0 : fallback);
}