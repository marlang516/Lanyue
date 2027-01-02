/**
 * 音频输出层：元素身份、音量/增益写点、睡眠淡出与频谱采样。
 *
 * player.ts 仍然是唯一的 audio 所有者与事件编排者；这里只保管「输出侧」的
 * 可变状态，并保证全文件只有一处写 audio.volume。
 */
import { audibleVolume } from '../../core/crossfade';
import { createAudibleSlots } from '../../core/wire';
import { mixFrequencyChunks } from '../../core/spectrumAtmosphere.js';

export interface AudioOutputHost {
  volume: number;
  playing: boolean;
}

export interface CrossfadeSides {
  fromEl: HTMLAudioElement;
  toEl: HTMLAudioElement;
}

export function createAudioOutput(
  player: AudioOutputHost,
  getActive: () => HTMLAudioElement | null,
  getCrossfade: () => CrossfadeSides | null,
) {
  /** 每个元素的交叉增益。实际音量 = 用户音量 × 增益，只在 applyAudibleVolume 落地。 */
  const gains = new WeakMap<HTMLAudioElement, number>();
  const elByGainId = new Map<string, HTMLAudioElement>();
  const idOfEl = new WeakMap<HTMLAudioElement, string>();
  let gainSeq = 0;

  /** 睡眠定时淡出的增益层（1 = 正常，0 = 静音）。不碰用户音量滑杆，也不落盘。 */
  let sleepFade = 1;

  const spectrumBins = new Uint8Array(128);

  function elementId(el: HTMLAudioElement): string {
    let id = idOfEl.get(el);
    if (!id) {
      gainSeq += 1;
      id = 'a' + gainSeq;
      idOfEl.set(el, id);
    }
    elByGainId.set(id, el);
    return id;
  }

  function gainOf(el: HTMLAudioElement): number {
    const g = gains.get(el);
    if (g === undefined) return el === getActive() ? 1 : 0;
    return g;
  }

  function hasGain(el: HTMLAudioElement): boolean {
    return gains.get(el) !== undefined;
  }

  /** 全文件唯一的 audio.volume 写点。交叉层和交接层只改增益。 */
  function applyAudibleVolume(el: HTMLAudioElement | null): void {
    if (!el) return;
    el.volume = audibleVolume(player.volume, gainOf(el)) * sleepFade;
  }

  /** 改一个元素的增益并立刻落到音量上（等价于 gains.set + applyAudibleVolume）。 */
  function setGain(el: HTMLAudioElement, gain: number): void {
    gains.set(el, gain);
    applyAudibleVolume(el);
  }

  function setSleepFade(gain: number): void {
    sleepFade = gain;
  }

  /** 隐藏预热与单源交接走 audioPool，经 wire 接进来。 */
  const audibleSlots = createAudibleSlots({
    applyOutput: (el, gain) => {
      setGain(el, gain);
    },
  });

  function parkElement(el: HTMLAudioElement | null): void {
    if (!el) return;
    try { el.pause(); } catch { /* 已经停了 */ }
    el.muted = true;
    setGain(el, 0);
  }

  /** 正在出声的槽上抄一帧频域。只读 audioPool 里那只 analyser。交叉时按增益混合。 */
  function copySoundingFrequency(): Uint8Array | null {
    if (!player.playing) return null;
    const parts: { id: string; weight: number }[] = [];
    const consider = (el: HTMLAudioElement | null): void => {
      if (!el || el.paused || !el.src || el.muted) return;
      const weight = gainOf(el);
      if (!(weight > 0)) return;
      const id = elementId(el);
      if (parts.some((part) => part.id === id)) return;
      parts.push({ id, weight });
    };
    consider(getActive());
    const session = getCrossfade();
    if (session) {
      consider(session.fromEl);
      consider(session.toEl);
    }
    if (!parts.length) return null;
    if (parts.length === 1) {
      spectrumBins.fill(0);
      return audibleSlots.copyFrequency(parts[0].id, spectrumBins) ? spectrumBins : null;
    }
    const chunks: { bytes: Uint8Array; weight: number }[] = [];
    const tmp = new Uint8Array(spectrumBins.length);
    for (let i = 0; i < parts.length; i++) {
      tmp.fill(0);
      if (!audibleSlots.copyFrequency(parts[i].id, tmp)) continue;
      chunks.push({ bytes: tmp.slice(), weight: parts[i].weight });
    }
    if (!mixFrequencyChunks(chunks, spectrumBins)) return null;
    return spectrumBins;
  }

  return {
    elementId,
    gainOf,
    hasGain,
    applyAudibleVolume,
    setGain,
    setSleepFade,
    parkElement,
    audibleSlots,
    copySoundingFrequency,
    elByGainId,
  };
}
