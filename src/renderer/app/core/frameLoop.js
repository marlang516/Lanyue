/**
 * 沉浸视觉几层（封面微尘 / 舞台频谱 / 星尘舞台）共用的帧循环壳。
 *
 * 只做时序：注入 requestAnimationFrame 与定时器、便宜档按 frameMs 降帧、
 * 停与重启、销毁后不再排帧。画什么、画多久、什么时候该画归各自的模块。
 * 计划（plan）的三件套在这里统一：surface 归一、隐藏态、限频判定。
 */

/**
 * @typedef {object} FrameHost
 * @property {(cb: (now: number) => void) => number} [requestFrame]
 * @property {(id: number) => void} [cancelFrame]
 * @property {(cb: () => void, ms: number) => number} [timeout]
 * @property {(id: number) => void} [clearTimer]
 */

/**
 * @typedef {object} ResolvedFrameHost
 * @property {(cb: (now: number) => void) => number} requestFrame
 * @property {(id: number) => void} cancelFrame
 * @property {(cb: () => void, ms: number) => number} later
 * @property {(id: number) => void} clearLater
 */

/**
 * host 里没注入的那几项用浏览器默认顶上。
 * @param {FrameHost | null | undefined} host
 * @returns {ResolvedFrameHost}
 */
export function resolveFrameHost(host) {
  const h = host || {};
  return {
    requestFrame: h.requestFrame || ((cb) => requestAnimationFrame(cb)),
    cancelFrame: h.cancelFrame || ((id) => cancelAnimationFrame(id)),
    later: h.timeout || ((cb, ms) => setTimeout(cb, ms)),
    clearLater: h.clearTimer || ((id) => clearTimeout(id)),
  };
}

/**
 * 一帧返回下一帧怎么排：
 *   · 0       —— 下一根动画帧
 *   · 毫秒数  —— 便宜档：隔这么久再排下一帧
 *   · null / undefined —— 活着，但这一帧到此为止，不再排
 * @typedef {(now: number) => number | null | undefined} FrameBody
 */

/**
 * @typedef {object} FrameLoop
 * @property {() => void} start 没在跑时排下一帧；已在跑、已 dispose 或窗口隐藏时不排
 * @property {() => void} stop 取消已排的动画帧与定时器
 * @property {() => boolean} running 是否已排了一帧（动画帧或定时器）
 * @property {() => void} dispose 永久停：之后再 start 也不排帧
 */

/**
 * @param {FrameHost | null | undefined} host
 * @param {FrameBody} body
 * @returns {FrameLoop}
 */
export function createFrameLoop(host, body) {
  const { requestFrame, cancelFrame, later, clearLater } = resolveFrameHost(host);
  let raf = 0;
  let timer = 0;
  let dead = false;

  /**
   * @param {number} now
   */
  function tick(now) {
    raf = 0;
    if (dead) return;
    const wait = body(now);
    if (dead || typeof wait !== 'number') return;
    if (wait > 0) {
      timer = later(() => {
        timer = 0;
        if (!dead) raf = requestFrame(tick);
      }, wait);
      return;
    }
    raf = requestFrame(tick);
  }

  function stop() {
    if (raf) cancelFrame(raf);
    raf = 0;
    if (timer) clearLater(timer);
    timer = 0;
  }

  function start() {
    if (dead || raf || timer) return;
    raf = requestFrame(tick);
  }

  function dispose() {
    dead = true;
    stop();
  }

  return {
    start,
    stop,
    running: () => !!(raf || timer),
    dispose,
  };
}

/**
 * 便宜档隔开 frameMs，满帧档每一拍都可以画。
 * @param {number} lastPaintMs
 * @param {number} nowMs
 * @param {{ visible?: boolean, tier?: string, frameMs?: number } | null | undefined} plan
 * @param {number} cheapFallbackMs frameMs 缺失时便宜档按多久算
 * @returns {boolean}
 */
export function shouldPaintCheapFrame(lastPaintMs, nowMs, plan, cheapFallbackMs) {
  if (!plan || !plan.visible) return false;
  if (plan.tier !== 'cheap') return true;
  const frame = Number(plan.frameMs) > 0 ? Number(plan.frameMs) : cheapFallbackMs;
  const now = Number(nowMs);
  const last = Number(lastPaintMs);
  if (!Number.isFinite(now)) return false;
  if (!Number.isFinite(last) || last < 0) return true;
  return now - last >= frame;
}

/**
 * @param {unknown} surface
 * @returns {'main' | 'fullscreen' | 'desktop'}
 */
export function asOverlaySurface(surface) {
  if (surface === 'desktop' || surface === 'fullscreen') return surface;
  return 'main';
}

/**
 * 不画的那个计划。微尘与频谱两张计划形状相同，只是计数字段各归各的。
 * @param {'main' | 'fullscreen' | 'desktop'} surface
 * @returns {{ visible: false, tier: 'off', count: 0, frameMs: 0, blocksPointer: false, obstructsLyrics: false, animate: false, surface: 'main' | 'fullscreen' | 'desktop' }}
 */
export function hiddenOverlayPlan(surface) {
  return {
    visible: false,
    tier: 'off',
    count: 0,
    frameMs: 0,
    blocksPointer: false,
    obstructsLyrics: false,
    animate: false,
    surface,
  };
}
