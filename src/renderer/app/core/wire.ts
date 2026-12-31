/**
 * core/wire.ts —— 新层播放器的生产接线
 *
 * 家：共享内核。原先住在旧层 src/renderer/js/playback/wire.js；旧层整层删除后
 * 它的家在 app/core —— 新层 stores/player.ts 是它唯一的生产使用方。
 *
 * 职责边界
 * --------
 * 本文件把「渲染层已有的能力」接进播放链路：
 *
 *   resolveTrack  ← api.getDownloadUrlSmart（下载/播放共用的取流 + 换源）
 *   proxyPlay     ← api.proxyPlay（stream:// 流式代理注册）
 *
 * 静音预热与单源交接经音频池（core/audioPool.ts）完成：备用元素由它隐藏
 * 预热，重叠交叉仍由 core/crossfade.ts 编排，单源交接是它旁边的可选项。
 *
 * 为什么进度记忆没有跟过来
 * ------------------------
 * 旧层这里还接了一份 createWiredPlaybackEngine —— 那是**旧层播放器**的引擎
 * 接线（依赖旧层 engine.js / progressStore.js），新层播放器不经过它：
 * 新层 stores/player.ts 自己就是 audio 的唯一所有者，进度记忆也由它负责。
 * 旧层整层删除时那份接线一起消失，不留第二套。
 */
import { fileUrlFromPath } from '../../../shared/fileUrl.mjs';
import { extOf, isUndecodablePath } from '../../../shared/audioFormats.mjs';
import { humanPlayFailure } from './playerSourceBadge';
import { t } from './translate';
import { createAudioPool } from './audioPool';
import type {
  AudioHandoffResult,
  AudioPool,
  AudioWarmupResult,
} from './audioPool';

/**
 * 取流通道：方法名 + 参数，与 preload 契约一致。
 * 调用方只提供 invoke，通道名留在这里，避免各处再写一套。
 */
export type PlayableInvoke = (method: string, ...args: unknown[]) => Promise<unknown>;

/** 参与取流的曲目 */
export interface PlayableSong {
  id?: unknown;
  source?: string;
  filePath?: string;
  [key: string]: unknown;
}

/** 一键换源交给智能取流的参数 */
export interface SwitchSourceRequest {
  allowToggleSource?: boolean;
  avoidSource?: string;
  /** 先试上次换源成功的源（_altSource）；不影响是否去别的平台搜 */
  useAltMemory?: boolean;
}

/** 取流结果里带回的换源信息 */
export interface PlayableMatchedSong {
  source?: string;
  id?: string;
}

/** 取流 / 换源的结果：要么能播的文件地址，要么一句人话 */
export interface PlayableResult {
  fileUrl?: string;
  error?: string;
  source?: string;
  matchedSong?: PlayableMatchedSong | null;
  degradedLocal?: boolean;
  fromAltMemory?: boolean;
}

/** createPlayableResolver 的依赖 */
export interface PlayableResolverDeps {
  invoke: PlayableInvoke;
  /** 本地路径 → file URL；缺省用共享层的 fileUrlFromPath */
  localFileUrl?: (filePath: string) => string;
  /** 失败文案翻译；缺省走 playerSourceBadge 的取词（语言包优先，中文表兜底） */
  translate?: (key: string) => string;
}

/** 智能取流的回包（只取用得到的字段） */
interface SmartUrlResult {
  url?: string;
  degradedLocal?: boolean;
  source?: string;
  id?: unknown;
  matchedSong?: PlayableMatchedSong | null;
  fromAltMemory?: boolean;
  error?: unknown;
  code?: unknown;
  [key: string]: unknown;
}

/** 流代理的回包 */
interface ProxyPlayResult {
  fileUrl?: string;
  error?: string;
}

/** 与旧播放器同一份来源页，在线歌代理时带上。 */
const PLAY_REFERERS: Record<string, string> = Object.freeze({
  bilibili: 'https://www.bilibili.com/',
  qq: 'https://y.qq.com/',
  netease: 'https://music.163.com/',
  kugou: 'https://www.kugou.com/',
  kuwo: 'https://www.kuwo.cn/',
  migu: 'https://music.migu.cn/',
  soda: 'https://music.douyin.com/',
  fivesing: 'https://5sing.kugou.com/',
});

/**
 * 播放的普通取流（非一键换源）：关闭自动跨源换源。
 * 手动换过源的歌仍先试换过去的那个源（_altSource 记忆），失败也不去别家搜。
 */
const PLAYBACK_NO_AUTO_SWITCH: SwitchSourceRequest = Object.freeze({ allowToggleSource: false, useAltMemory: true });

function errorText(e: unknown): string {
  if (e && typeof e === 'object') {
    const msg = (e as { message?: unknown }).message;
    if (typeof msg === 'string') return msg;
  }
  return '';
}

/**
 * 生产播放器的取流。本地文件直接变成 file URL；在线歌先取直链再登记代理。
 * 调用方只提供 invoke，通道名留在这里，避免各处再写一套。
 */
export function createPlayableResolver({
  invoke,
  localFileUrl = fileUrlFromPath,
  translate,
}: PlayableResolverDeps): (
  song: PlayableSong | null | undefined,
  quality: string,
  options?: SwitchSourceRequest | null,
) => Promise<PlayableResult> {
  if (typeof invoke !== 'function') throw new Error('[playback/wire] 缺少 invoke');

  return async function resolvePlayable(
    song: PlayableSong | null | undefined,
    quality: string,
    options?: SwitchSourceRequest | null,
  ): Promise<PlayableResult> {
    const ownSource = (song && song.source) || '';
    try {
      const leavingFile = options && typeof options.avoidSource === 'string' && options.avoidSource;
      if (song && song.filePath && !leavingFile) {
        // 内核解不了的本地格式（APE / AIFF / WMA）：不回落到泛泛的「播放失败」，
        // 也不把 file URL 塞给 <audio> 让它抛解码错误，而是直接给出可操作的提示。
        if (isUndecodablePath(song.filePath)) {
          const ext = extOf(song.filePath).replace(/^\./, '').toUpperCase();
          return { error: t('local.unsupportedFormat', { ext }) };
        }
        return { fileUrl: localFileUrl(song.filePath), source: 'local' };
      }
      // 播放时不自动换源：本源拿不到就诚实失败（本地同曲回退仍由取流服务负责）。
      // 只有播放条「换源」按钮传来的 options 会显式放开换源。
      // 下载队列在主进程直接调取流服务，不经过这里，仍按全局开关自动换源。
      const raw = await invoke('getDownloadUrlSmart', song, quality, options || PLAYBACK_NO_AUTO_SWITCH);
      const result = raw as SmartUrlResult | null | undefined;
      if (!result || !result.url) {
        return { error: humanPlayFailure(result, ownSource, translate) };
      }
      if (result.degradedLocal) {
        // 本地同曲回退也要过格式闸门：主进程匹配可能从旧索引/契约外来源带回内核解不了的文件
        if (isUndecodablePath(result.url)) {
          const ext = extOf(result.url).replace(/^\./, '').toUpperCase();
          return { error: t('local.unsupportedFormat', { ext }) };
        }
        return { fileUrl: result.url, source: 'local', degradedLocal: true };
      }
      const playSource = result.source || ownSource || '';
      const rawProxied = await invoke('proxyPlay', result.url, PLAY_REFERERS[playSource] || '', {
        id: String(result.id != null ? result.id : (song && song.id)),
        source: playSource,
        quality,
      });
      const proxied = rawProxied as ProxyPlayResult | null | undefined;
      if (!proxied || !proxied.fileUrl) {
        return { error: humanPlayFailure({ error: (proxied && proxied.error) || '流代理失败' }, playSource, translate) };
      }
      return {
        fileUrl: proxied.fileUrl,
        source: playSource,
        matchedSong: result.matchedSong || null,
        fromAltMemory: !!result.fromAltMemory,
      };
    } catch (e) {
      return { error: humanPlayFailure({ error: errorText(e) || '播放异常' }, ownSource, translate) };
    }
  };
}

/** createAudibleSlots 的依赖 */
export interface AudibleSlotsDeps {
  /** 输出槽增益的落地钩子（新层用它写自己的增益表） */
  applyOutput?: ((el: HTMLAudioElement, gain: number) => void) | null;
  logger?: { warn?: (...args: unknown[]) => void } | null;
  audioContextFactory?: (() => unknown) | null;
}

/** 静音预热的参数 */
export interface AudibleWarmupOptions {
  stayHidden?: () => boolean;
}

/** 单源交接的参数 */
export interface AudibleHandoffOptions {
  prepare?: (el: HTMLAudioElement) => void;
}

/** 新层播放器用到的音频槽接口 */
export interface AudibleSlots {
  attach(id: string, el: HTMLAudioElement): boolean;
  hiddenWarmup(id: string, src?: string, opts?: AudibleWarmupOptions): AudioWarmupResult;
  handoff(fromId: string, toId: string, opts?: AudibleHandoffOptions): AudioHandoffResult;
  /** 抄这一槽已有 analyser 的一帧频域。不另建节点。 */
  copyFrequency(id: string, target: Uint8Array<ArrayBuffer>): boolean;
  /** 写入 EQ 曲线（含旁路）；池还没建时先记住，首次 attach 时带进去 */
  applyEq(gains: readonly number[], bypass?: boolean, opts?: { ensure?: boolean }): void;
  /** 曲线有效时给指定槽补建音频图 */
  ensureEq(id?: string): void;
  /** 写入某槽的 ReplayGain 线性增益（池还没建时先记住） */
  applyReplayGain(id: string, linear: number, opts?: { ensure?: boolean }): void;
}

/**
 * 给调用方一个会长大的 audioPool。
 * 池要求至少一个元素，所以拖到第一次 attach 才建。
 * applyOutput 由调用方落地音量，池自己只负责静音位和「先关再开」。
 */
export function createAudibleSlots({
  applyOutput = null,
  logger = null,
  audioContextFactory = null,
}: AudibleSlotsDeps = {}): AudibleSlots {
  let pool: AudioPool | null = null;
  let eqGains: readonly number[] = [];
  let eqBypass = false;
  let eqSet = false;
  const pendingTrackGain = new Map<string, number>();

  function attach(id: string, el: HTMLAudioElement): boolean {
    if (!id || !el) return false;
    if (!pool) {
      pool = createAudioPool({
        elements: { [id]: el },
        logger,
        audioContextFactory,
        applyOutput,
      });
      if (eqSet) pool.applyEq(eqGains, eqBypass);
      for (const [slotId, linear] of pendingTrackGain) pool.applyReplayGain(slotId, linear);
      pendingTrackGain.delete(id);
      return true;
    }
    return pool.attach(id, el);
  }

  function applyReplayGain(id: string, linear: number, opts: { ensure?: boolean } = {}): void {
    if (!id) return;
    if (pool) pool.applyReplayGain(id, linear, opts);
    else pendingTrackGain.set(id, linear);
  }

  function applyEq(gains: readonly number[], bypass = false, opts: { ensure?: boolean } = {}): void {
    eqGains = gains;
    eqBypass = bypass === true;
    eqSet = true;
    if (pool) pool.applyEq(eqGains, eqBypass, opts);
  }

  function ensureEq(id?: string): void {
    if (pool) pool.ensureEq(id);
  }

  function hiddenWarmup(id: string, src?: string, opts?: AudibleWarmupOptions): AudioWarmupResult {
    if (!pool) return { ok: false, audible: false, reason: 'missing' };
    return pool.hiddenWarmup(id, src, opts);
  }

  function handoff(fromId: string, toId: string, opts?: AudibleHandoffOptions): AudioHandoffResult {
    if (!pool) return { ok: false, mode: 'hardCut', reason: 'preload' };
    return pool.handoff(fromId, toId, opts);
  }

  /**
   * 从这一槽已经建好的图上抄一帧频域。
   * 图仍是 source → preamp → filters → analyser → destination。
   * 这里不新建节点，也不做环回采集。槽还没挂上，或图建不起来，返回 false。
   * target 至少要有 frequencyBinCount 那么长（池里的 analyser 是 128）。
   */
  function copyFrequency(id: string, target: Uint8Array<ArrayBuffer>): boolean {
    if (!pool || !id || !target || typeof target.length !== 'number' || target.length <= 0) return false;
    const graph = pool.getGraph(id);
    const analyser = graph && graph.analyser;
    if (!analyser || typeof analyser.getByteFrequencyData !== 'function') return false;
    const bins = Number(analyser.frequencyBinCount);
    const need = Number.isFinite(bins) && bins > 0 ? bins : target.length;
    if (target.length < need) return false;
    const view = target.length === need ? target : target.subarray(0, need);
    try {
      analyser.getByteFrequencyData(view);
    } catch (_e) {
      return false;
    }
    return true;
  }

  return { attach, hiddenWarmup, handoff, copyFrequency, applyEq, ensureEq, applyReplayGain };
}
