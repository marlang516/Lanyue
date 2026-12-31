/**
 * core/audioPool.ts —— 音频实例池（静音预热与单源交接的基础设施）
 *
 * 家：共享内核。原先住在旧层 src/renderer/js/playback/audioPool.js，
 * 随旧层整层删除一并上提到 app/core —— 新层的 wire.ts（createAudibleSlots）
 * 是它唯一的生产使用方，留在旧层就等于「共享内核」还挂在将要消失的目录里。
 *
 * 目标
 * ----
 * 交叉淡入淡出 / 单源交接需要**两个** <audio> 实例同时存在：一个在放、
 * 一个在预载下一首。本模块负责提供这两个实例，并保证：
 *
 *   1. 每个元素的音频图（MediaElementSource → EQ → Gain → destination）
 *      **只建一次**。createMediaElementSource 对同一元素第二次调用会抛
 *      InvalidStateError；旧 eq.js 用 try/catch 吞掉，表现为「EQ 明明开了
 *      却没效果，控制台一行报错都没有」（见 engine.js:502-506 的事故记录）。
 *      所以这里用**显式**幂等标志，绝不靠 try/catch 兜。
 *
 *   2. 两个实例**共享同一个 AudioContext**。两个 context 会让 EQ 开关、
 *      频谱、Media Session 的状态分裂成两份，且主进程关窗时需要释放两个。
 *
 *   3. 图按**元素**缓存，不按实例 id 缓存 —— 实例可能被回收重建，
 *      而元素一旦建过图就不能再建。
 *
 * 零 DOM 依赖
 * ----------
 * 模块内不出现 document / window 的直接取用，音频元素与 AudioContext
 * 全部由构造参数注入。这样它能被 node:test 直接单测。
 */
import { EQ_BANDS } from './eqBands';
import type { EqBand } from './eqBands';
import { effectiveEqGains, eqPreampTrimDb, eqProfileActive, normalizeEqGains } from './eq';

/** 池内实例的固定身份。primary 是常驻实例，secondary 是预载位。 */
export const INSTANCE_IDS: readonly string[] = Object.freeze(['primary', 'secondary']);

/**
 * 图装配失败时抛出的错误，带上足够定位的信息。
 * 刻意不吞：调用方负责决定「返回 null 并 warn」还是「降级」。
 */
export class AudioGraphError extends Error {
  constructor(message: string, cause?: unknown) {
    super(message);
    this.name = 'AudioGraphError';
    this.cause = cause;
  }
}

/** 一个音频元素上装配好的图 */
export interface AudioGraph {
  ctx: AudioContext;
  source: MediaElementAudioSourceNode;
  preamp: GainNode;
  filters: BiquadFilterNode[];
  /** ReplayGain 轨增益（各槽独立：同一池里两路可能是两首歌） */
  replayGain: GainNode;
  analyser: AnalyserNode;
  destination: AudioDestinationNode;
}

/** 日志器：只要求 warn，缺省时整池静默 */
export interface AudioPoolLogger {
  warn?: (...args: unknown[]) => void;
}

/** 建池依赖 */
export interface AudioPoolOptions {
  /** 实例 id → 元素。至少要有一个，否则建池直接抛错。 */
  elements?: Record<string, HTMLAudioElement>;
  /** AudioContext 工厂（测试注入假工厂） */
  audioContextFactory?: (() => unknown) | null;
  logger?: AudioPoolLogger | null;
  /** 输出槽增益的落地钩子。不给时池自己写 el.volume。 */
  applyOutput?: ((el: HTMLAudioElement, gain: number) => void) | null;
}

/** 隐藏预热的参数 */
export interface AudioWarmupOptions {
  /** 返回 false 时不再把槽按停（交接 / 交叉已把这槽拉起来时用） */
  stayHidden?: () => boolean;
}

/** 隐藏预热的结果 */
export interface AudioWarmupResult {
  ok: boolean;
  audible: boolean;
  reason?: string;
}

/** 单源交接的参数 */
export interface AudioHandoffOptions {
  /** 进来那一槽在仍然静音时被调用（例如把进度拨回 0） */
  prepare?: (el: HTMLAudioElement) => void;
}

/** 单源交接的结果 */
export interface AudioHandoffResult {
  ok: boolean;
  mode: 'handoff' | 'hardCut';
  reason?: string;
  /** 交接时那一声 play 的承诺；硬切时为空 */
  play?: Promise<void> | null;
  audibleIds?: string[];
}

/** 建好的音频池 */
export interface AudioPool {
  getElement(instanceId: string): HTMLAudioElement | null;
  getGraph(instanceId: string): AudioGraph | null;
  listIds(): string[];
  attach(instanceId: string, element: HTMLAudioElement): boolean;
  detach(instanceId: string): boolean;
  hiddenWarmup(id: string, src?: string, opts?: AudioWarmupOptions): AudioWarmupResult;
  handoff(fromId: string, toId: string, opts?: AudioHandoffOptions): AudioHandoffResult;
  isAudible(id: string): boolean;
  getContext(): AudioContext | null;
  /** 写入 EQ 曲线（含旁路）；ensure=true 时给池内元素补建音频图 */
  applyEq(gains: readonly number[], bypass?: boolean, opts?: { ensure?: boolean }): void;
  /** 曲线有效时给指定槽（或全部槽）补建音频图；旁路/平坦时不建图 */
  ensureEq(id?: string): void;
  /** 写入某槽的 ReplayGain 线性增益；ensure=true 且增益不为 1 时补建音频图 */
  applyReplayGain(id: string, linear: number, opts?: { ensure?: boolean }): void;
  INSTANCE_IDS: readonly string[];
}

/**
 * 创建音频实例池。
 *
 * 链序与 engine.js / eq.js 逐字一致：
 *   source → preamp(Gain) → 5×Biquad → analyser → destination
 * preamp 必须放链首：trim 与滤波串联才等效于输出衰减。
 */
export function createAudioPool({
  elements = {},
  audioContextFactory = null,
  logger = null,
  applyOutput = null,
}: AudioPoolOptions = {}): AudioPool {
  const ids: string[] = Object.keys(elements).filter((id) => elements[id]);
  if (!ids.length) throw new Error('[audioPool] 至少需要一个音频元素');

  function warn(...args: unknown[]): void {
    if (logger && typeof logger.warn === 'function') logger.warn('[audioPool]', ...args);
  }

  // ── AudioContext：全池共享一个 ────────────────────────────
  let ctx: AudioContext | null = null;
  let ctxAttempted = false;

  function resolveContext(): AudioContext | null {
    if (ctx) return ctx;
    if (ctxAttempted) return null;
    ctxAttempted = true;
    if (typeof audioContextFactory === 'function') {
      try {
        ctx = audioContextFactory() as AudioContext;
      } catch (e) {
        warn('注入的 audioContextFactory 抛错:', e instanceof Error ? e.message : e);
        return null;
      }
    } else if (typeof window !== 'undefined') {
      // webkitAudioContext 不在标准 DOM 类型里，这里显式收一下
      const scope = window as unknown as { AudioContext?: typeof AudioContext; webkitAudioContext?: typeof AudioContext };
      const AC = scope.AudioContext || scope.webkitAudioContext;
      if (typeof AC === 'function') {
        try {
          ctx = new AC();
        } catch (e) {
          warn('创建 AudioContext 失败:', e instanceof Error ? e.message : e);
          return null;
        }
      }
    }
    return ctx;
  }

  // ── 图缓存：按**元素**缓存 ────────────────────────────────
  // 为什么要按元素而不是按实例 id：实例可能被回收重建（换歌后销毁元素），
  // 而「这个元素建过图」这件事是元素的属性，不是实例 id 的属性。
  // WeakMap 天然避免内存泄漏 —— 元素被回收，条目随之消失。
  const graphCache = new WeakMap<HTMLAudioElement, AudioGraph>();
  /** 已尝试过建图但失败的元素：第二次直接返回 null，不再重试（幂等） */
  const graphFailed = new WeakSet<HTMLAudioElement>();

  // ── EQ 曲线：池级期望值，建图/改曲线时都镜像到滤波器与 preamp ──
  let eqGains: number[] = EQ_BANDS.map(() => 0);
  let eqBypass = false;

  // ── ReplayGain：按元素记期望线性增益（每槽可能是不同的歌） ──
  const trackGain = new WeakMap<HTMLAudioElement, number>();

  function clampTrackGain(linear: number): number {
    const n = Number(linear);
    if (!Number.isFinite(n) || n <= 0) return 1;
    return n;
  }

  function mirrorTrackGain(graph: AudioGraph, el: HTMLAudioElement): void {
    const linear = clampTrackGain(trackGain.get(el) ?? 1);
    if (graph.replayGain && graph.replayGain.gain) graph.replayGain.gain.value = linear;
  }

  function mirrorEq(graph: AudioGraph): void {
    const eff = effectiveEqGains(eqGains, eqBypass);
    graph.filters.forEach((f, i) => {
      if (f.gain) f.gain.value = eff[i] ?? 0;
    });
    if (graph.preamp && graph.preamp.gain) {
      graph.preamp.gain.value = Math.pow(10, eqPreampTrimDb(eff) / 20);
    }
  }

  /**
   * 取（并在必要时建立）某个实例的音频图。
   *
   * 无 AudioContext 或建图失败时返回 null。
   */
  function getGraph(instanceId: string): AudioGraph | null {
    const audio = elements[instanceId];
    if (!audio) return null;

    const cached = graphCache.get(audio);
    if (cached) return cached;
    if (graphFailed.has(audio)) return null;

    const context = resolveContext();
    if (!context) {
      graphFailed.add(audio);
      warn('无 AudioContext 可用，音频图不装配（EQ / 频谱将不可用）');
      return null;
    }

    try {
      const source = context.createMediaElementSource(audio);
      const preamp = context.createGain();
      preamp.gain.value = 1;
      source.connect(preamp);

      const filters: BiquadFilterNode[] = [];
      let node: AudioNode = preamp;
      for (const band of EQ_BANDS as readonly EqBand[]) {
        const f = context.createBiquadFilter();
        f.type = band.type;
        f.frequency.value = band.freq;
        f.Q.value = 1; // 与 eq.js:162 一致，改它等于改 EQ 曲线手感
        node.connect(f);
        node = f;
        filters.push(f);
      }

      const replayGain = context.createGain();
      replayGain.gain.value = 1;
      node.connect(replayGain);

      const analyser = context.createAnalyser();
      analyser.fftSize = 256;
      analyser.smoothingTimeConstant = 0.8;
      replayGain.connect(analyser);
      analyser.connect(context.destination);

      if (context.state === 'suspended' && typeof context.resume === 'function') {
        context.resume().catch(() => { /* 自动播放策略拒绝时不算错误 */ });
      }

      const graph: AudioGraph = {
        ctx: context,
        source,
        preamp,
        filters,
        replayGain,
        analyser,
        destination: context.destination,
      };
      graphCache.set(audio, graph);
      mirrorEq(graph);
      mirrorTrackGain(graph, audio);
      return graph;
    } catch (e) {
      graphFailed.add(audio);
      warn(
        '音频图装配失败:',
        e instanceof Error ? e.message : e,
        '（若为 InvalidStateError，说明该 audio 元素已被其它模块建过图 ——',
        'createMediaElementSource 只能调用一次）',
      );
      return null;
    }
  }

  /** 取实例的元素 */
  function getElement(instanceId: string): HTMLAudioElement | null {
    return elements[instanceId] || null;
  }

  /** 池内有哪些实例 */
  function listIds(): string[] {
    return ids.slice();
  }

  /** 每个实例的输出槽增益。缺省 0：没被打开过的槽不可闻。 */
  const slotGain = new Map<string, number>();

  function clampSlotGain(gain: number): number {
    const n = Number(gain);
    if (!Number.isFinite(n)) return 0;
    return Math.min(1, Math.max(0, n));
  }

  function slotGainOf(id: string): number {
    return slotGain.has(id) ? (slotGain.get(id) as number) : 0;
  }

  /**
   * 这一槽现在算不算在出声。静音或增益为 0 都不算，
   * 即使 play() 已经调用过（隐藏预热就是这种）。
   */
  function isAudible(id: string): boolean {
    const el = elements[id];
    if (!el) return false;
    return slotGainOf(id) > 0 && el.muted !== true;
  }

  function writeSlotGain(id: string, gain: number): number {
    const next = clampSlotGain(gain);
    slotGain.set(id, next);
    const el = elements[id];
    if (!el) return next;
    el.muted = !(next > 0);
    if (typeof applyOutput === 'function') applyOutput(el, next);
    else if ('volume' in el) el.volume = next;
    return next;
  }

  /**
   * 把 src 载到备用槽上并点一次 play，迫使缓冲开始。
   * 全程增益 0、muted。play 的承诺落地后如果这槽仍不该出声，就 pause，
   * 缓冲留在元素上。stayHidden 返回 false 时不再 pause，避免交接或交叉
   * 已经把这槽拉起来之后又被预热按停。
   */
  function hiddenWarmup(id: string, src?: string, opts: AudioWarmupOptions = {}): AudioWarmupResult {
    const el = elements[id];
    if (!el) return { ok: false, audible: false, reason: 'missing' };
    writeSlotGain(id, 0);
    if (typeof src === 'string' && src && el.src !== src) {
      el.src = src;
      el.preload = 'auto';
      try {
        if (typeof el.load === 'function') el.load();
      } catch (e) {
        warn('warmup load 失败:', e instanceof Error ? e.message : e);
      }
    }
    const stayHidden = typeof opts.stayHidden === 'function'
      ? opts.stayHidden
      : () => !(slotGainOf(id) > 0);
    const conceal = (): void => {
      if (!stayHidden()) return;
      try {
        if (typeof el.pause === 'function') el.pause();
      } catch (e) {
        warn('warmup pause 失败:', e instanceof Error ? e.message : e);
      }
      writeSlotGain(id, 0);
    };
    let pending: Promise<void> | null = null;
    try {
      pending = typeof el.play === 'function' ? el.play() : null;
    } catch (e) {
      warn('warmup play 失败:', e instanceof Error ? e.message : e);
      conceal();
      return { ok: true, audible: false, reason: 'play' };
    }
    if (pending && typeof pending.then === 'function') pending.then(conceal, conceal);
    else conceal();
    return { ok: true, audible: isAudible(id) };
  }

  /**
   * 单源交接。先把除了进来这一槽以外的全部增益打到 0 并 pause，
   * 然后才打开进来的槽。prepare 在仍然静音时调用（例如把进度拨回 0）。
   * 进来的槽没有 src，或元素报错，则什么都不改，调用方硬切。
   */
  function handoff(fromId: string, toId: string, opts: AudioHandoffOptions = {}): AudioHandoffResult {
    const to = elements[toId];
    if (!to || !to.src || to.error) {
      return { ok: false, mode: 'hardCut', reason: 'preload' };
    }
    const silenceOrder: string[] = [];
    if (fromId && fromId !== toId && elements[fromId]) silenceOrder.push(fromId);
    for (const id of ids) {
      if (id !== toId && !silenceOrder.includes(id)) silenceOrder.push(id);
    }
    for (const id of silenceOrder) {
      writeSlotGain(id, 0);
      const el = elements[id];
      if (!el || typeof el.pause !== 'function') continue;
      try {
        el.pause();
      } catch (e) {
        warn('handoff pause 失败:', e instanceof Error ? e.message : e);
      }
    }
    if (typeof opts.prepare === 'function') {
      try {
        opts.prepare(to);
      } catch (e) {
        warn('handoff prepare 失败:', e instanceof Error ? e.message : e);
      }
    }
    writeSlotGain(toId, 1);
    let play: Promise<void> | null = null;
    try {
      play = typeof to.play === 'function' ? to.play() : null;
    } catch (e) {
      warn('handoff play 失败:', e instanceof Error ? e.message : e);
      return { ok: false, mode: 'hardCut', reason: 'play' };
    }
    const audibleIds = ids.filter((id) => isAudible(id));
    return {
      ok: audibleIds.length <= 1,
      mode: 'handoff',
      play,
      audibleIds,
    };
  }

  /**
   * 挂载一个额外的实例（交叉淡入淡出启用时才建第二个元素）。
   *
   * 为什么要动态挂：未启用交叉淡入淡出时，多一个 <audio> 就是多一份内存占用，
   * 而绝大多数用户不开这个功能。延迟到启用时才建，符合「按需付费」的资源纪律。
   */
  function attach(instanceId: string, element: HTMLAudioElement): boolean {
    if (!instanceId || !element) return false;
    if (elements[instanceId]) return false;
    elements[instanceId] = element;
    if (!ids.includes(instanceId)) ids.push(instanceId);
    return true;
  }

  /**
   * 卸载一个实例并释放它占着的资源。
   *
   * 只断开 src 并 pause —— **不 close AudioContext**：context 是全池共享的，
   * 关掉它会把另一个实例的图一起弄哑。AudioContext 的生命周期归引擎管。
   */
  function detach(instanceId: string): boolean {
    const audio = elements[instanceId];
    if (!audio) return false;
    try {
      audio.pause();
    } catch (e) {
      warn('detach 时 pause 失败:', e instanceof Error ? e.message : e);
    }
    try {
      audio.removeAttribute('src');
      audio.src = '';
      if (typeof audio.load === 'function') audio.load();
    } catch (e) {
      warn('detach 时清 src 失败:', e instanceof Error ? e.message : e);
    }
    delete elements[instanceId];
    const i = ids.indexOf(instanceId);
    if (i >= 0) ids.splice(i, 1);
    return true;
  }

  /**
   * 写入 EQ 曲线。已建图的元素立刻镜像；ensure=true 且曲线有效时，
   * 给尚未建图的元素补建音频图（设置页里拖动/选预设本身是用户手势，
   * AudioContext 不会被自动播放策略卡住）。
   */
  function applyEq(gains: readonly number[], bypass = false, opts: { ensure?: boolean } = {}): void {
    eqGains = normalizeEqGains(gains);
    eqBypass = bypass === true;
    const ensure = opts.ensure === true && eqProfileActive(eqGains, eqBypass);
    for (const id of ids) {
      const el = elements[id];
      if (!el) continue;
      const graph = graphCache.get(el);
      if (graph) mirrorEq(graph);
      else if (ensure) getGraph(id);
    }
  }

  /** 曲线有效时给已挂载的元素补建音频图；旁路/平坦时什么都不做 */
  function ensureEq(id?: string): void {
    if (!eqProfileActive(eqGains, eqBypass)) return;
    if (typeof id === 'string' && id) {
      getGraph(id);
      return;
    }
    for (const slotId of ids) getGraph(slotId);
  }

  /**
   * 写入某槽的 ReplayGain 线性增益。期望值先记在元素上，
   * 之后才建图也会在建图时镜像；ensure=true 且确实要改音量时立即补建图。
   */
  function applyReplayGain(id: string, linear: number, opts: { ensure?: boolean } = {}): void {
    const el = elements[id];
    if (!el) return;
    const next = clampTrackGain(linear);
    trackGain.set(el, next);
    const graph = graphCache.get(el);
    if (graph) {
      mirrorTrackGain(graph, el);
    } else if (opts.ensure === true && next !== 1) {
      getGraph(id);
    }
  }

  return {
    getElement,
    getGraph,
    listIds,
    attach,
    detach,
    hiddenWarmup,
    handoff,
    isAudible,
    applyEq,
    ensureEq,
    applyReplayGain,
    /** 取共享的 AudioContext（引擎负责它的生命周期） */
    getContext: resolveContext,
    INSTANCE_IDS,
  };
}

export { EQ_BANDS };
