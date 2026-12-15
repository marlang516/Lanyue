/**
 * core/playbackPhase.ts —— 播放相位（显式有限状态机）
 *
 * 冷切、单源交接、交叉淡入淡出原先各写各的封印。这里按事件收成一台状态机，
 * 相位只回答「现在哪一种重叠在挡事件」。会话字段仍交给原来的小对象，
 * 搬家时不改它们的语义。
 *
 * 相位优先级与 player.ts 事件监听的判断顺序一致：
 *   handoff > crossfade > cold > loading > idle
 *
 * 这一步只接入交接：idle ↔ handoff。
 * 冷切、交叉、loading 仍留在调用方，随后按同一台机器接进来。
 * 交接是同步的一小段，可能压在尚未收口的冷切上，所以 begin 不假定自己独占世界。
 */
import { createHandoffSeal } from './handoffSeal';

export type PlaybackPhaseKind = 'idle' | 'handoff';

export interface PlaybackPhase {
  /** 当前相位。交接中是 handoff，否则 idle。 */
  readonly kind: PlaybackPhaseKind;
  /** 交接进行中。事件监听只读这一位，与原先 handoffSeal.active 相同。 */
  readonly handoffActive: boolean;
  /** 开始一次交接封印。重复调用仍是 handoff。 */
  beginHandoff(): void;
  /** 交接收口。未开始就调用仍是 idle。 */
  endHandoff(): void;
}

export function createPlaybackPhase(): PlaybackPhase {
  const handoff = createHandoffSeal();

  return {
    get kind() {
      return handoff.active ? 'handoff' : 'idle';
    },
    get handoffActive() {
      return handoff.active;
    },
    beginHandoff() {
      handoff.begin();
    },
    endHandoff() {
      handoff.end();
    },
  };
}
