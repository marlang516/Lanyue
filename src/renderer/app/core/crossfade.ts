/**
 * core/crossfade.ts —— 交叉淡入淡出编排层（零 DOM 依赖）
 *
 * 家：共享内核。原先住在旧层 src/renderer/js/playback/crossfade.js，
 * 旧层整层删除后它的家在 app/core —— 新层的 stores/player.ts 与
 * views/SettingsView.vue 共用它，这是「旧层删干净」的硬前提。
 *
 * 类型：原先靠一行 `// @ts-nocheck` 逃开 strict 检查（那行是当年为了
 * 「不把整份旧 JS 拖进 vue-tsc 的 strict 检查」加的）。搬进 app/ 后它必须
 * 真的能被检查，所以这里改成带完整标注的 TypeScript，行为逐字未动。
 *
 * 它解决什么
 * ----------
 * Lanyue 已有单实例淡入淡出：新曲淡入 → 淡出到 0 → 真 pause → 下一首淡入。
 * 问题在于淡出与淡入之间有一段**静默间隙**（约等于 fadeOutMs），
 * 听感上是「歌断了」。
 *
 * 交叉淡入淡出用**两个**实例重叠：旧曲淡出的同时新曲淡入，间隙被填掉。
 *
 * 与单实例淡入淡出的关系
 * ----------------------
 * 单实例斜坡（含缓停、暂停恢复淡入）继续由各自的斜坡模块负责，本模块管
 * 「两个实例怎么协同、何时切换主实例、元数据何时换」。两者不重叠：
 * 本模块只在**切歌**这一个时刻接管，其余场景仍走单实例斜坡。
 *
 * 零 DOM 依赖
 * ----------
 * 模块内不出现 document / window / <audio>。时间源、实例操作、状态回调
 * 全部注入。这样它能被 node:test 直接单测 —— 本文件的导出都是纯函数或
 * 可注入的编排器。
 *
 * 与「音量只有一个主人」这条铁律如何共存
 * --------------------------------------
 * 本模块**不写** audio.volume，也**不写** audio.playbackRate。
 * 它只做两件事：
 *   1. 编排「什么时候把哪个实例设为主实例」
 *   2. 通过注入的 setGain 回调请求引擎设置某实例的**交叉增益**
 * 实际音量 = 用户音量 × 交叉增益（由引擎合成），引擎仍是唯一写手。
 */
import { t } from './translate';

/** 交叉淡入淡出的编排状态 */
export type CrossfadeState = 'idle' | 'preloading' | 'fading' | 'settled' | 'aborted';

/** 降级模式：crossfade 没能优雅执行时的退路 */
export type FallbackMode = 'none' | 'hardCut' | 'abort';

/** 交叉淡入淡出的编排状态。 */
export const CROSSFADE_STATES = Object.freeze([
  'idle',        // 未开始
  'preloading',  // 正在预载下一首（静默）
  'fading',      // 淡出与淡入重叠进行中
  'settled',     // 已完成，新实例成为主实例
  'aborted',     // 被中断（用户切歌/暂停）
] as const);

/** 降级模式：crossfade 没能优雅执行时的退路。 */
export const FALLBACK_MODES = Object.freeze([
  'none',     // 正常交叉
  'hardCut',  // 直接切（预载失败 / 时长为 0）
  'abort',    // 中断并归位
] as const);

/** 一次交叉计划：只描述「要不要重叠、重叠多久」，不描述原因 */
export interface CrossfadePlan {
  mode: 'none' | 'hardCut';
  durationMs: number;
  midpointMs: number;
  fadeOutMs: number;
  fadeInMs: number;
}

/** 一次切歌决策：计划 + 判定理由 */
export interface CrossfadeDecision extends CrossfadePlan {
  reason: string;
}

/** 切歌决策的触发方式 */
export type CrossfadeTrigger = 'manual' | 'auto';

/** decideCrossfade / decideTrackTransition 的入参 */
export interface CrossfadeOptions {
  fadeMs?: number;
  enabled?: boolean;
  preloadOk?: boolean;
  /** 当前曲剩余毫秒；未知传 null */
  remainingMs?: number | null;
  /** 单曲循环重播同一条流 */
  sameStream?: boolean;
  /** 随机模式猜不到下一首，传 false */
  predictable?: boolean;
  trigger?: CrossfadeTrigger;
}

/** planCrossfade 的入参 */
export interface CrossfadePlanOptions {
  fadeOutMs?: number;
  fadeInMs?: number;
  preloadOk?: boolean;
  enabled?: boolean;
}

/**
 * 交叉增益曲线：线性 0→1。
 *
 * 为什么不做成对数：交叉淡入淡出里的两个实例**同时存在**，听感上需要
 * 「总能量恒定」的错觉，线性互补（一个降一个升，曲线交叉点在 0.5）
 * 在听感上最稳。对数曲线（人耳感知更接近）适合单实例的淡出淡入，
 * 那是单实例斜坡的场景。
 */
export function crossfadeCurveAt(startTs: number, now: number, durMs: number): number {
  const dur = Number(durMs);
  if (!(dur > 0)) return 1;
  const t0 = Number(startTs) || 0;
  const p = (Number(now) - t0) / dur;
  if (p <= 0) return 0;
  if (p >= 1) return 1;
  return +(p).toFixed(6);
}

/**
 * 淡入曲线：1→0（与 crossfadeCurveAt 互为补数）。
 * 单独导出是为了让「补数关系」可被单测钉住。
 */
export function crossfadeFadeInAt(startTs: number, now: number, durMs: number): number {
  return 1 - crossfadeCurveAt(startTs, now, durMs);
}

/**
 * 交叉点（两边增益相等）时刻。
 *
 * 取 min(fadeOutMs, fadeInMs) / 2 —— 两段斜坡**同时开始**，
 * 短的那段先走完，长的那段还在走，此时两者增益之和为 1，
 * 听感上以「已完成的那首」为主但另一首还在。
 *
 * 为什么用 min/2 而不是各自一半：若 fadeOut=1000 / fadeIn=2000，
 * 淡出在 1000ms 就结束了，此后 1000ms 只有新曲在响 —— 那不是交叉，
 * 是「淡出 + 延时淡入」。交叉点必须落在**两段都还在进行**的窗口内，
 * 即 min(fadeOut, fadeIn) 之内，取其中点最稳。
 */
export function crossfadeMidpoint(fadeOutMs: number, fadeInMs: number): number {
  const out = Number(fadeOutMs);
  const inn = Number(fadeInMs);
  const shortest = Math.min(
    Number.isFinite(out) && out > 0 ? out : 0,
    Number.isFinite(inn) && inn > 0 ? inn : 0,
  );
  if (shortest <= 0) return 0;
  return shortest / 2;
}

/**
 * 计划一次交叉淡入淡出。
 *
 * @returns 计划对象
 *   mode: 'none' | 'hardCut'
 *   durationMs: 交叉总时长（硬切时为 0）
 *   midpointMs: 交叉点偏移
 */
export function planCrossfade({ fadeOutMs, fadeInMs, preloadOk = true, enabled = true }: CrossfadePlanOptions = {}): CrossfadePlan {
  const out = Number(fadeOutMs);
  const inn = Number(fadeInMs);
  const fadeOut = Number.isFinite(out) && out > 0 ? out : 0;
  const fadeIn = Number.isFinite(inn) && inn > 0 ? inn : 0;

  if (!enabled) {
    return { mode: 'hardCut', durationMs: 0, midpointMs: 0, fadeOutMs: 0, fadeInMs: 0 };
  }
  if (!preloadOk) {
    // 预载失败：没有第二个实例可淡入，硬切是唯一选择
    return { mode: 'hardCut', durationMs: 0, midpointMs: 0, fadeOutMs: fadeOut, fadeInMs: fadeIn };
  }
  if (fadeOut <= 0 && fadeIn <= 0) {
    return { mode: 'hardCut', durationMs: 0, midpointMs: 0, fadeOutMs: 0, fadeInMs: 0 };
  }
  if (fadeOut <= 0 || fadeIn <= 0) {
    // 只有一端有斜坡：退化成「单实例淡入」或「单实例淡出」，
    // 仍然不是硬切（有音量渐变），但没有重叠窗口。
    const durationMs = Math.max(fadeOut, fadeIn);
    return { mode: 'none', durationMs, midpointMs: durationMs / 2, fadeOutMs: fadeOut, fadeInMs: fadeIn };
  }

  // 两段都有：重叠窗口取较短者 —— 超过这个时长就只剩一首在响，不是交叉了
  const durationMs = Math.min(fadeOut, fadeIn);
  return {
    mode: 'none',
    durationMs,
    midpointMs: crossfadeMidpoint(fadeOut, fadeIn),
    fadeOutMs: fadeOut,
    fadeInMs: fadeIn,
  };
}

/**
 * 与单实例斜坡的档位表同一张表。
 *
 * 不从斜坡模块引入：那个文件在浏览器里会去接线 #audioPlayer。
 * 数值是否漂移由 playback-crossfade 测试钉住，不在这里复制第二套逻辑。
 */
export const CROSSFADE_STEPS: readonly number[] = Object.freeze([0, 500, 1000, 2000]);

/** prefs 键。渲染层读写、主进程白名单都用这一份字面量。 */
export const CROSSFADE_PREF_KEY = 'crossfadeMs';

/** 与 fadeStageLabel 同形：关 / 0.5s / 1s / 2s */
export function crossfadeStepLabel(ms: number): string {
  const n = +ms;
  return n ? (n / 1000) + 's' : t('common.off');
}

/**
 * 只接受档位表上的值。脏值当「关」，避免一份坏偏好把交叉拉成任意时长。
 */
export function normalizeCrossfadeMs(value: unknown): number {
  const n = Number(value);
  if (!Number.isFinite(n)) return CROSSFADE_STEPS[0];
  return CROSSFADE_STEPS.indexOf(n) >= 0 ? n : CROSSFADE_STEPS[0];
}

/**
 * 自动连播的启动窗口，单位毫秒。
 *
 * max 是设定的交叉时长：还没走进这段尾部就先别开。
 * min 是「再短就硬切」的地板。窗口要比 timeupdate（大约 250ms）宽，
 * 否则自动连播会稳定地错过交叉、掉回 ended 硬切。
 */
export function crossfadeTailBounds(fadeMs: number): { minRemainingMs: number; maxRemainingMs: number } {
  const fade = normalizeCrossfadeMs(fadeMs);
  if (!(fade > 0)) return { minRemainingMs: Infinity, maxRemainingMs: -1 };
  const slack = Math.min(fade * 0.6, Math.max(320, fade * 0.3));
  return {
    minRemainingMs: Math.max(80, fade - slack),
    maxRemainingMs: fade,
  };
}

function finiteRemaining(remainingMs: number | null | undefined): number | null {
  // null / undefined 是「还不知道」，不是 0。Number(null) === 0 会把
  // 没拿到时长的手动切歌误判成尾部太短。
  if (remainingMs == null) return null;
  // 空串来自旧 DOM 输入：同样按「还不知道」处理，而不是当成 0。
  const raw = remainingMs as number | string;
  if (raw === '') return null;
  const n = Number(raw);
  if (!Number.isFinite(n)) return null;
  return Math.max(0, n);
}

function hardCut(reason: string, fadeOutMs = 0, fadeInMs = 0): CrossfadeDecision {
  return { mode: 'hardCut', durationMs: 0, midpointMs: 0, fadeOutMs, fadeInMs, reason };
}

/**
 * 生产切歌要不要重叠交叉。
 *
 * mode 'none' 表示做重叠；'hardCut' 表示沿用今天的立刻切换。
 * 编排层不管随机、单曲循环和剩余时长 —— 那些是播放器才知道的事，
 * 集中在这里，避免 stores/player.ts 里再长出一套判据。
 */
export function decideCrossfade({
  fadeMs = 0,
  enabled = true,
  preloadOk = false,
  remainingMs = null,
  sameStream = false,
  predictable = true,
  trigger = 'manual',
}: CrossfadeOptions = {}): CrossfadeDecision {
  const fade = enabled ? normalizeCrossfadeMs(fadeMs) : 0;
  if (!enabled || fade <= 0) return hardCut('disabled');
  if (sameStream) return hardCut('same-stream');
  if (!predictable) return hardCut('unpredictable');
  if (!preloadOk) return hardCut('preload', fade, fade);

  const remaining = finiteRemaining(remainingMs);
  const bounds = crossfadeTailBounds(fade);
  if (trigger === 'auto') {
    if (remaining == null || remaining < bounds.minRemainingMs || remaining > bounds.maxRemainingMs) {
      return hardCut('remaining');
    }
  } else if (remaining != null && remaining < bounds.minRemainingMs) {
    // 手动切歌不要求已经走到尾部，但剩下的时间必须盖得住交叉，
    // 否则出走的元素会先 ended，进来的歌还在半音量。
    return hardCut('remaining');
  }

  return {
    mode: 'none',
    durationMs: fade,
    midpointMs: fade / 2,
    fadeOutMs: fade,
    fadeInMs: fade,
    reason: 'ok',
  };
}

/**
 * 单源交接没选交叉时长时，用这一档判断「还够不够交接」。
 * 和交叉同一套尾部窗口，只是交接时不让两路同时出声。
 */
export const HANDOFF_LEAD_MS = 1000;

/** prefs 键。和 crossfadeMs 并列，打开它不改写交叉档位。 */
export const HANDOFF_PREF_KEY = 'singleSourceHandoff';

/** 有交叉档位就用那一档当提前量，否则用默认提前量。 */
export function handoffLeadMs(fadeMs: number): number {
  const fade = normalizeCrossfadeMs(fadeMs);
  return fade > 0 ? fade : HANDOFF_LEAD_MS;
}

/** 一次切歌的最终结论：重叠 / 硬切 / 单源交接 */
export interface TrackTransitionDecision {
  mode: 'none' | 'hardCut' | 'handoff';
  durationMs: number;
  midpointMs: number;
  fadeOutMs: number;
  fadeInMs: number;
  reason: string;
  /** 交接模式的提前量（ms） */
  leadMs?: number;
}

/** decideTrackTransition 的入参：在交叉入参之上多一个 handoff 开关 */
export interface TrackTransitionOptions extends CrossfadeOptions {
  handoff?: boolean;
}

/**
 * 切歌走重叠交叉还是单源交接。
 *
 * handoff 为 false 时与 decideCrossfade 同一结果（重叠或硬切）。
 * handoff 为 true 时，本来会重叠的情况改成 handoff；随机、未预热、
 * 剩余时间不够、同一条流，仍是硬切。两套不叠在同一次切歌上。
 */
export function decideTrackTransition({
  handoff = false,
  fadeMs = 0,
  enabled = true,
  preloadOk = false,
  remainingMs = null,
  sameStream = false,
  predictable = true,
  trigger = 'manual',
}: TrackTransitionOptions = {}): TrackTransitionDecision {
  if (handoff) {
    const lead = handoffLeadMs(fadeMs);
    const decided = decideCrossfade({
      fadeMs: lead,
      enabled: true,
      preloadOk,
      remainingMs,
      sameStream,
      predictable,
      trigger,
    });
    if (decided.mode === 'hardCut') return decided;
    return {
      mode: 'handoff',
      durationMs: 0,
      midpointMs: 0,
      fadeOutMs: 0,
      fadeInMs: 0,
      reason: 'ok',
      leadMs: lead,
    };
  }
  const fade = normalizeCrossfadeMs(fadeMs);
  return decideCrossfade({
    fadeMs: fade,
    enabled: enabled !== false && fade > 0,
    preloadOk,
    remainingMs,
    sameStream,
    predictable,
    trigger,
  });
}

/**
 * 元素实际音量。交叉层只产增益，写 audio.volume 的那一处用这个合成。
 */
export function audibleVolume(userVolume: number, gain: number): number {
  const u = Number(userVolume);
  const g = Number(gain);
  const uv = Number.isFinite(u) ? Math.min(1, Math.max(0, u)) : 0;
  const gv = Number.isFinite(g) ? Math.min(1, Math.max(0, g)) : 0;
  return uv * gv;
}

/** 编排器的依赖：时间源与四个可注入回调 */
export interface CrossfadeControllerDeps {
  /** 时间源（默认 Date.now） */
  now?: () => number;
  /** 请求引擎设置某实例的交叉增益（0..1）。引擎会与用户音量相乘。 */
  setGain: (id: string, gain: number) => void;
  /** 主实例切换时回调（用于同步 Media Session / 歌词归属） */
  onPrimaryChange?: ((id: string) => void) | null;
  /** 到达交叉点、该换元数据时回调 */
  onMetadataSwap?: ((id: string) => void) | null;
  /** 某实例不再需要时回调（释放资源） */
  onRelease?: ((id: string) => void) | null;
  logger?: { warn?: (...args: unknown[]) => void } | null;
}

/** 启动一次交叉的参数 */
export interface CrossfadeStartOptions {
  /** 当前正在响的实例 id */
  fromId: string;
  /** 预载好的下一首实例 id */
  toId: string;
  fadeOutMs?: number;
  fadeInMs?: number;
  preloadOk?: boolean;
}

/** 外部时钟驱动：返回的句柄用于取消 */
export type TickDriver = (step: () => void) => { cancel?: () => void } | number | undefined;

/** 编排器对外接口 */
export interface CrossfadeController {
  start(opts: CrossfadeStartOptions): CrossfadePlan;
  step(currentTs?: number): void;
  abort(reason?: string): boolean;
  reset(): void;
  setTick(fn: TickDriver | null): void;
  getState(): CrossfadeState;
  getPlan(): CrossfadePlan | null;
  getPrimary(): string | null;
  CROSSFADE_STATES: typeof CROSSFADE_STATES;
  FALLBACK_MODES: typeof FALLBACK_MODES;
}

/**
 * 创建交叉淡入淡出编排器。
 *
 * 所有副作用都经注入的依赖完成，本模块不碰 DOM。
 */
export function createCrossfadeController({
  now = () => Date.now(),
  setGain,
  onPrimaryChange = null,
  onMetadataSwap = null,
  onRelease = null,
  logger = null,
}: CrossfadeControllerDeps): CrossfadeController {
  if (typeof setGain !== 'function') {
    throw new Error('[crossfade] 缺少 setGain 依赖');
  }

  function warn(...args: unknown[]): void {
    if (logger && typeof logger.warn === 'function') logger.warn('[crossfade]', ...args);
  }

  let state: CrossfadeState = 'idle';
  let plan: CrossfadePlan | null = null;
  let startTs = 0;
  let fromId: string | null = null;
  let toId: string | null = null;
  let metadataSwapped = false;
  /** 定时器句柄：setTimeout 返回 number，注入的时钟驱动返回 { cancel } */
  let raf: number | { cancel?: () => void } | null = 0;
  /** 外部驱动（测试或真实 rAF）回调；缺省用 setTimeout 兜底 */
  let tick: TickDriver | null = null;

  function getState(): CrossfadeState {
    return state;
  }

  function getPlan(): CrossfadePlan | null {
    return plan;
  }

  /** 当前主实例 id */
  function getPrimary(): string | null {
    return fromId;
  }

  /**
   * 启动一次交叉。
   *
   * @returns 实际执行的计划
   */
  function start({ fromId: from, toId: to, fadeOutMs, fadeInMs, preloadOk = true }: CrossfadeStartOptions): CrossfadePlan {
    // 先中止上一次未完成的交叉，避免两条斜坡互相写增益
    if (state === 'fading' || state === 'preloading') {
      abort('restart');
    }

    fromId = from;
    toId = to;
    plan = planCrossfade({ fadeOutMs, fadeInMs, preloadOk });
    metadataSwapped = false;

    if (plan.mode !== 'none') {
      // 硬切：不做任何渐变，由调用方直接换主实例
      state = 'settled';
      if (typeof onPrimaryChange === 'function') {
        try { onPrimaryChange(toId); } catch (e) { warn('onPrimaryChange 抛错:', e instanceof Error ? e.message : e); }
      }
      if (typeof onMetadataSwap === 'function') {
        try { onMetadataSwap(toId); } catch (e) { warn('onMetadataSwap 抛错:', e instanceof Error ? e.message : e); }
      }
      if (typeof onRelease === 'function') {
        try { onRelease(fromId); } catch (e) { warn('onRelease 抛错:', e instanceof Error ? e.message : e); }
      }
      return plan;
    }

    state = 'fading';
    startTs = now();

    // 起点：旧曲满音量、新曲静音
    setGain(fromId, 1);
    setGain(toId, 0);

    scheduleTick();
    return plan;
  }

  function scheduleTick(): void {
    if (typeof tick === 'function') {
      raf = tick(step) ?? null;
      return;
    }
    // 没有注入时钟驱动时用 setTimeout 兜底（浏览器环境）。
    // 16ms ≈ 一帧，与 requestAnimationFrame 的节奏接近。
    const handle = setTimeout(() => step(now()), 16);
    raf = handle;
    // node 环境（单测）里 setTimeout 返回带 unref 的句柄，浏览器里是 number。
    const nodeHandle = handle as unknown as { unref?: () => void };
    if (nodeHandle && typeof nodeHandle.unref === 'function') nodeHandle.unref();
  }

  /** 推进一帧。暴露出来是为了让测试用假时钟精确驱动。 */
  function step(currentTs?: number): void {
    if (state !== 'fading') return;
    // plan 与 state 同时由 start 写入：进入 fading 必然已有一份计划。
    // 这一句只是让类型收窄，运行期不可能为空。
    if (!plan) return;
    const t = Number.isFinite(currentTs) ? (currentTs as number) : now();
    const elapsed = t - startTs;

    if (elapsed >= plan.durationMs) {
      finish();
      return;
    }

    const from = fromId ?? '';
    const to = toId ?? '';

    // 旧曲增益 1→0，新曲增益 0→1，两者互补
    const outGain = 1 - crossfadeCurveAt(startTs, t, plan.fadeOutMs);
    const inGain = crossfadeCurveAt(startTs, t, plan.fadeInMs);
    setGain(from, outGain);
    setGain(to, inGain);

    // 到达交叉点才换元数据：过早换会让系统媒体键显示错的歌
    if (!metadataSwapped && elapsed >= plan.midpointMs) {
      metadataSwapped = true;
      if (typeof onMetadataSwap === 'function') {
        try { onMetadataSwap(to); } catch (e) { warn('onMetadataSwap 抛错:', e instanceof Error ? e.message : e); }
      }
    }

    scheduleTick();
  }

  /** 交叉完成：新实例成为主实例，旧实例释放 */
  function finish(): void {
    state = 'settled';
    const from = fromId ?? '';
    const to = toId ?? '';
    setGain(from, 0);
    setGain(to, 1);
    if (!metadataSwapped) {
      metadataSwapped = true;
      if (typeof onMetadataSwap === 'function') {
        try { onMetadataSwap(to); } catch (e) { warn('onMetadataSwap 抛错:', e instanceof Error ? e.message : e); }
      }
    }
    if (typeof onPrimaryChange === 'function') {
      try { onPrimaryChange(to); } catch (e) { warn('onPrimaryChange 抛错:', e instanceof Error ? e.message : e); }
    }
    const released = from;
    fromId = to;
    if (typeof onRelease === 'function') {
      try { onRelease(released); } catch (e) { warn('onRelease 抛错:', e instanceof Error ? e.message : e); }
    }
  }

  /**
   * 中断交叉并归位。
   *
   * 中断场景：用户在交叉途中点了别的歌、按了暂停、或关掉了应用。
   * 此时必须立刻让增益回到「一个实例满音量、另一个静音」，
   * 否则会留下「两个实例都在半音量」或「两个都静音」的死状态。
   */
  function abort(reason = 'abort'): boolean {
    if (state !== 'fading' && state !== 'preloading') {
      return false;
    }
    if (raf) {
      if (typeof tick === 'function') {
        const handle = raf as { cancel?: () => void };
        try { if (typeof handle.cancel === 'function') handle.cancel(); } catch (e) { /* 忽略 */ }
      } else {
        clearTimeout(raf as number);
      }
      raf = 0;
    }
    // 归位：让**当前主实例**恢复满音量（from 仍是主实例）
    setGain(fromId ?? '', 1);
    setGain(toId ?? '', 0);
    state = 'aborted';
    warn('交叉被中断:', reason);
    return true;
  }

  /** 注入时钟驱动（测试用假 rAF；生产传 requestAnimationFrame 包装） */
  function setTick(fn: TickDriver | null): void {
    tick = typeof fn === 'function' ? fn : null;
  }

  /** 重置到初始态（应用退出 / 换队列时用） */
  function reset(): void {
    abort('reset');
    state = 'idle';
    plan = null;
    fromId = null;
    toId = null;
    metadataSwapped = false;
  }

  return {
    start,
    step,
    abort,
    reset,
    setTick,
    getState,
    getPlan,
    getPrimary,
    CROSSFADE_STATES,
    FALLBACK_MODES,
  };
}

export { CROSSFADE_STATES as STATES, FALLBACK_MODES as MODES };
