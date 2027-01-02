/**
 * core/ipcError.ts —— 渲染层统一读取主进程失败结果的 helper
 *
 * 主进程失败有两条路径（见 src/shared/errors.js 与 main/ipc/register.js）：
 *   1. handler throw → preload 解包后 Promise reject，渲染层拿到 Error；
 *   2. handler 返回统一失败形状 `{ error, code, fatal }`（`fail(...)` / 参数校验失败）。
 * 两条路径在这里收成同一个只读视图，调用方不再各自 `try/catch` + 猜字段。
 */
import { ERROR_CODES } from '../../../shared/errorCodes.mjs';

export interface IpcFailure {
  /** 给人看的句子 */
  error: string;
  /** ERROR_CODES 之一；未知/缺失时为空串 */
  code: string;
  /** true = 重试无意义（VIP/版权/无流） */
  fatal: boolean;
  [key: string]: unknown;
}

/** 读取统一失败形状；不是失败结果返回 null。 */
export function readIpcFailure(value: unknown): IpcFailure | null {
  if (value instanceof Error) {
    return { error: value.message || '', code: '', fatal: false };
  }
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const o = value as Record<string, unknown>;
  const hasError = typeof o.error === 'string';
  const hasCode = typeof o.code === 'string' && o.code.length > 0;
  if (!hasError && !hasCode) return null;
  return {
    ...o,
    error: hasError ? (o.error as string) : '',
    code: hasCode ? (o.code as string) : '',
    fatal: typeof o.fatal === 'boolean' ? o.fatal : false,
  };
}

/** 失败结果是否带指定错误码。 */
export function isIpcFailureCode(value: unknown, code: string): boolean {
  const f = readIpcFailure(value);
  return !!f && f.code === code;
}

/** 取失败句子；不是失败结果（或为空串）时返回 fallback。 */
export function ipcErrorMessage(value: unknown, fallback = ''): string {
  const f = readIpcFailure(value);
  return f && f.error ? f.error : fallback;
}

/** 常见失败码的字符串集合（供 UI 判定是否已知错误码）。 */
export const KNOWN_ERROR_CODES: ReadonlySet<string> = new Set(Object.values(ERROR_CODES));
