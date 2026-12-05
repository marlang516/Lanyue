import { createCrossfadeController } from '../../core/crossfade';
import type { CrossfadeStartOptions } from '../../core/crossfade';

interface CrossfadeClock {
  now: number;
  manual?: boolean;
  allowFade?: boolean;
}

function readCrossfadeClock(): CrossfadeClock | null {
  const clock = (globalThis as { __LY_CROSSFADE_CLOCK__?: CrossfadeClock }).__LY_CROSSFADE_CLOCK__;
  if (!clock || typeof clock !== 'object') return null;
  return clock;
}

export interface CrossfadeRuntime {
  usesFade(): boolean;
  abort(reason?: string): void;
  start(options: CrossfadeStartOptions): void;
  step(nowMs?: number): void;
}

export function createCrossfadeRuntime(hooks: {
  setGain(id: string, gain: number): void;
  onMetadataSwap(): void;
  onPrimaryChange(id: string): void;
  onRelease(id: string): void;
}): CrossfadeRuntime {
  const ctrl = createCrossfadeController({
    now: () => {
      const clock = readCrossfadeClock();
      if (clock && Number.isFinite(clock.now)) return clock.now;
      return typeof performance !== 'undefined' ? performance.now() : Date.now();
    },
    setGain: (id, gain) => hooks.setGain(id, gain),
    onMetadataSwap: () => hooks.onMetadataSwap(),
    onPrimaryChange: (id) => hooks.onPrimaryChange(id),
    onRelease: (id) => hooks.onRelease(id),
  });
  const clock = readCrossfadeClock();
  if (clock && clock.manual) {
    ctrl.setTick(() => 0);
  } else {
    const raf = globalThis.requestAnimationFrame;
    const caf = globalThis.cancelAnimationFrame;
    if (typeof raf === 'function' && typeof caf === 'function') {
      ctrl.setTick((step) => {
        const handle = raf(() => { step(); });
        return { cancel: () => caf(handle) };
      });
    }
  }
  return {
    usesFade() {
      const current = readCrossfadeClock();
      return !!(current && current.allowFade);
    },
    abort(reason) {
      try { ctrl.abort(reason); } catch { /* 编排器不在交叉中 */ }
    },
    start(options) {
      ctrl.start(options);
    },
    step(nowMs) {
      const current = readCrossfadeClock();
      if (current && Number.isFinite(nowMs)) current.now = Number(nowMs);
      ctrl.step(Number.isFinite(nowMs) ? Number(nowMs) : undefined);
    },
  };
}
