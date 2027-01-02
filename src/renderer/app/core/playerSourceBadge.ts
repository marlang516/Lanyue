/**
 * core/playerSourceBadge.ts —— 播放条源徽章要的三件纯事
 *
 * 家：共享内核。原先住在旧层 src/renderer/js/playerSourceBadge.js；旧层整层
 * 删除后它的家在 app/core —— 新层播放器（stores/player.ts）与新层接线
 * （core/wire.ts）共用它。
 *
 *   这次实际在播的是哪个源、一键换源交给现有取流的参数、失败原因怎么说人话。
 *
 * 不取流、不匹配候选、不排健康度。那些仍在主进程那侧的取流服务里。
 * 失败句子与 sourceError 的键一一对应（测试对照 sourceErrorText，避免两套口径）。
 * 取词走 core/translate.ts 的晚绑定入口（应用启动时装上 core/i18n 的 t）：
 * core/i18n.ts 用 JSON import 读语言包，node --test 走不了那条路，
 * 而本文件会被 node 测试和 core/wire.ts 直接加载。
 * 下面那张中文表是**兜底**：语言包取不到词时用它（node 单测就是这么跑的）。
 * 表里的字面量必须与 zh.json 逐字一致，测试钉住。
 */
import { t } from './translate';
import { ERROR_CODES } from '../../../shared/errorCodes.mjs';
import { readIpcFailure } from './ipcError';

/** 失败句子的中文兜底表（缺省翻译用） */
const ZH: Record<string, string> = {
  'toast.vipRequired': '该歌曲为 VIP 专享，请登录后重试',
  'toast.noSource': '暂无法获取音源，请稍后重试',
  'toast.srcNoStream': '本平台没有该曲的完整音源（可能只有试听片段）',
  'toast.srcCdnEmpty': '音源链接暂时拿不到，请稍后重试',
  'toast.srcUnavailable': '该曲在本平台已下架或不可用',
  'toast.srcCopyright': '该曲在本平台受版权限制，无法播放',
  'toast.srcLogin': '该曲需要登录才能播放，请先登录对应平台',
  'toast.srcCookie': '该平台的登录状态已过期，请重新登录',
  'toast.srcVipSoda': '汽水平台该曲需会员，本源无免费音源',
  'toast.srcOnlySoda': '汽水平台该曲只有试听片段，无法整曲播放',
  'toast.streamProxyFailed': '流代理失败',
  'toast.playError': '播放异常',
};

/** 反查表：已知中文句 → 语言包键。平台/上游给的中文兜底句也要跟着语言走。 */
const KEY_BY_ZH: Record<string, string> = {};
for (const [key, sentence] of Object.entries(ZH)) KEY_BY_ZH[sentence] = key;

/**
 * 翻译函数：先问语言包（晚绑定），问不到再退回上面那张中文表；
 * 两边都问不到就回键名。
 */
function defaultT(key: string): string {
  const translated = t(key);
  if (translated && translated !== key) return translated;
  return Object.prototype.hasOwnProperty.call(ZH, key) ? ZH[key] : key;
}

/** 裸错误码形态：全大写 + 下划线 + 数字 */
function isErrorCode(value: unknown): boolean {
  return /^[A-Z][A-Z0-9_]{2,}$/.test(String(value || ''));
}

/** 是否含汉字 */
function hasHan(value: unknown): boolean {
  return /[\u4e00-\u9fff]/.test(String(value || ''));
}

/** 是否汽水平台（字符串或对象形态都认） */
function isSoda(source: unknown): boolean {
  if (!source) return false;
  if (typeof source === 'string') return source === 'soda' || source.toLowerCase() === '汽水';
  if (typeof source === 'object') {
    const rec = source as { source?: unknown; platform?: unknown; name?: unknown };
    const name = rec.source || rec.platform || rec.name || '';
    return typeof name === 'string' && (name === 'soda' || name.toLowerCase() === '汽水');
  }
  return false;
}

/**
 * 与 sourceError 同一组键。登录失效两码不把完整字面量写在一起，
 * 避免和 diagnose 的鉴权清单撞车。
 */
function failureKey(code: string, source: unknown): string | null {
  if (!code) return null;
  if (code === ERROR_CODES.VIP_REQUIRED && isSoda(source)) return 'toast.srcVipSoda';
  if (code === ERROR_CODES.NO_AUDIO_STREAM && isSoda(source)) return 'toast.srcOnlySoda';
  switch (code) {
    case ERROR_CODES.VIP_REQUIRED: return 'toast.vipRequired';
    case ERROR_CODES.NO_AUDIO_STREAM: return 'toast.srcNoStream';
    case ERROR_CODES.CDN_EMPTY: return 'toast.srcCdnEmpty';
    case ERROR_CODES.UNAVAILABLE: return 'toast.srcUnavailable';
    case ERROR_CODES.COPYRIGHT_RESTRICTED: return 'toast.srcCopyright';
    case ERROR_CODES.LOGIN_REQUIRED: return 'toast.srcLogin';
    default: break;
  }
  const expired = code.startsWith('AUTH_') && code.endsWith('EXPIRED');
  if (expired || code === ERROR_CODES.COOKIE_INVALID) return 'toast.srcCookie';
  return null;
}

/** 参与判源的曲目（只看 id / source / filePath） */
export interface PlaySourceSong {
  id?: unknown;
  source?: unknown;
  filePath?: unknown;
  [key: string]: unknown;
}

/** 取流结果的判源字段 */
export interface PlaySourceResolved {
  degradedLocal?: unknown;
  source?: unknown;
  fileUrl?: unknown;
  error?: unknown;
  [key: string]: unknown;
}

/**
 * 这次音频实际来自哪个平台。解析结果上的 source 优先于曲目条目。
 */
export function playingSourceId(
  song: PlaySourceSong | null | undefined,
  resolved: PlaySourceResolved | null | undefined,
): string {
  if (resolved && resolved.degradedLocal) return 'local';
  if (resolved && typeof resolved.source === 'string' && resolved.source.trim()) {
    return resolved.source.trim().toLowerCase();
  }
  if (resolved && typeof resolved.fileUrl === 'string' && resolved.fileUrl.startsWith('file:')) {
    return 'local';
  }
  if (song && song.filePath && (!resolved || !resolved.error)) return 'local';
  if (song && song.source) return String(song.source).trim().toLowerCase();
  return '';
}

/** 取流失败的原始载荷：主进程可能给 error 字段，也可能给 code 字段 */
export interface PlayFailureResult {
  error?: unknown;
  code?: unknown;
  /** 主进程可能多带字段：失败载荷的形状由主进程契约决定，这里只取用得到的 */
  [key: string]: unknown;
}

/**
 * 取流 / 换源失败时给播放条的句子。
 * 认得出的错误码走和 sourceError 相同的句子；平台已经给了中文就保留；
 * 裸码和英文内部错误不直接上屏。
 */
export function humanPlayFailure(
  result: PlayFailureResult | null | undefined,
  source?: unknown,
  translate?: (key: string) => string,
): string {
  const pick = typeof translate === 'function' ? translate : defaultT;
  const failure = readIpcFailure(result);
  const rawErr = failure ? String(failure.error).trim() : '';
  const rawCode = failure ? failure.code.trim() : '';
  const code = rawCode || (isErrorCode(rawErr) ? rawErr : '');
  const key = failureKey(code, source);
  if (key) {
    const mapped = pick(key);
    if (mapped && !isErrorCode(mapped) && !String(mapped).startsWith('toast.')) return mapped;
  }
  if (rawErr && !isErrorCode(rawErr) && hasHan(rawErr)) {
    // 已知的中文兜底句（取流失败、换源超时…）按语言包翻；
    // 平台自己给的中文原样保留。
    const knownKey = KEY_BY_ZH[rawErr];
    if (knownKey) {
      const mapped = pick(knownKey);
      if (mapped && !isErrorCode(mapped) && !String(mapped).startsWith('toast.')) return mapped;
    }
    return rawErr;
  }
  const fallback = pick('toast.noSource');
  return fallback && !String(fallback).startsWith('toast.') ? fallback : ZH['toast.noSource'];
}

/** 一键换源要交给智能取流的参数 */
export interface SwitchSourceOptions {
  allowToggleSource: true;
  avoidSource: string;
}

/**
 * 一键换源：只告诉现有智能取流「别再试正在听的这个」。
 * 候选怎么找、按健康度谁先试，仍由取流服务决定。
 */
export function switchSourceOptions(playingSource: unknown): SwitchSourceOptions | null {
  const avoid = String(playingSource || '').trim().toLowerCase();
  if (!/^[a-z0-9_-]{1,32}$/.test(avoid)) return null;
  return { allowToggleSource: true, avoidSource: avoid };
}

/** 一键换源最多等多久。再久徽章会停在 disabled，用户也看不到原因。 */
export const SWITCH_SOURCE_DEADLINE_MS = 10000;

/**
 * 首播 / 普通切歌最多等多久。
 *
 * 换源有 10s 兜底，首播此前是裸 `await`：取流 IPC 不返回时 player.loading
 * 永远为 true，暂停键走 `if (player.loading) return`、换源键被同一守卫挡住，
 * 用户没有任何自救手段（2026-12-12 评审 m-2）。30s 比换源宽：首播允许慢网
 * 完整握手，又不至于把界面永久钉在加载中。
 */
export const FIRST_PLAY_DEADLINE_MS = 30000;
/**
 * 到期时播放条上的句子，与 toast.noSource 一致。
 *
 * 这是模块级常量，所以留的是中文兜底字面量（node 单测也按它比对）；
 * 它流到播放条前会经 humanPlayFailure 反查回 toast.noSource，
 * 跟着界面语言走。
 */
export const SWITCH_TIMEOUT_ERROR = '暂无法获取音源，请稍后重试';

let deadlineOverrideMs = 0;
let firstPlayOverrideMs = 0;

/**
 * 测试把期限收短，避免真等 10 秒。生产路径不要调用。
 */
export function _setSwitchDeadlineForTest(ms: number): void {
  const n = Number(ms);
  deadlineOverrideMs = Number.isFinite(n) && n >= 0 ? n : 0;
}

/** 同上的首播期限测试钩子（生产路径不要调用）。 */
export function _setFirstPlayDeadlineForTest(ms: number): void {
  const n = Number(ms);
  firstPlayOverrideMs = Number.isFinite(n) && n >= 0 ? n : 0;
}

export function switchSourceDeadlineMs(): number {
  return deadlineOverrideMs > 0 ? deadlineOverrideMs : SWITCH_SOURCE_DEADLINE_MS;
}

export function firstPlayDeadlineMs(): number {
  return firstPlayOverrideMs > 0 ? firstPlayOverrideMs : FIRST_PLAY_DEADLINE_MS;
}

/**
 * 到期就交回 fallback，不再等 promise。
 * 卡住的那次取流之后就算返回，结果也被丢掉，不会接着去换正在听的元素。
 */
export function awaitWithin<T>(promise: Promise<T>, ms: number, fallback: T): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | null = null;
  const timeout = new Promise<T>((resolve) => {
    timer = setTimeout(() => resolve(fallback), ms);
  });
  const guarded = Promise.resolve(promise).finally(() => {
    if (timer) clearTimeout(timer);
  });
  return Promise.race([guarded, timeout]);
}
