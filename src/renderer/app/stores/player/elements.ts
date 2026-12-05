import { createAudibleSlots } from '../../core/wire';
import type { AudioHandoffResult } from '../../core/audioPool';
import { audibleVolume } from '../../core/crossfade';
import { prepKey } from '../../core/skipPrep';
import type { Song } from '../../core/song';

const POOL = 3;

export interface ElementHooks {
  volume(): number;
  rate(): number;
  isActive(el: HTMLAudioElement): boolean;
  isOpening(el: HTMLAudioElement): boolean;
  isFading(el: HTMLAudioElement): boolean;
  isIncoming(el: HTMLAudioElement): boolean;
  bind(el: HTMLAudioElement): void;
}

export interface ElementPool {
  elementId(el: HTMLAudioElement): string;
  gainOf(el: HTMLAudioElement): number;
  getGain(el: HTMLAudioElement): number | undefined;
  setGain(el: HTMLAudioElement, gain: number): void;
  applyAudibleVolume(el: HTMLAudioElement | null): void;
  byId(id: string): HTMLAudioElement | undefined;
  ownerKey(el: HTMLAudioElement): string | undefined;
  url(el: HTMLAudioElement): string | undefined;
  park(el: HTMLAudioElement | null): void;
  release(key: string): void;
  elementFor(key: string): HTMLAudioElement;
  attachUrl(el: HTMLAudioElement, key: string | null, fileUrl: string, primeIt: boolean): void;
  buffered(song: Song, quality: string): HTMLAudioElement | null;
  createBare(): HTMLAudioElement;
  handoff(fromId: string, toId: string, options: { prepare?: (el: HTMLAudioElement) => void }): AudioHandoffResult;
  copyFrequency(id: string, bins: Uint8Array): boolean;
}

export function createElementPool(hooks: ElementHooks): ElementPool {
  let created = 0;
  const owners = new Map<string, HTMLAudioElement>();
  const keyOfEl = new WeakMap<HTMLAudioElement, string>();
  const urlOf = new WeakMap<HTMLAudioElement, string>();
  const spares: HTMLAudioElement[] = [];
  const gains = new WeakMap<HTMLAudioElement, number>();
  const elByGainId = new Map<string, HTMLAudioElement>();
  const idOfEl = new WeakMap<HTMLAudioElement, string>();
  let gainSeq = 0;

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
    if (g === undefined) return hooks.isActive(el) ? 1 : 0;
    return g;
  }

  function applyAudibleVolume(el: HTMLAudioElement | null): void {
    if (!el) return;
    el.volume = audibleVolume(hooks.volume(), gainOf(el));
  }

  const audibleSlots = createAudibleSlots({
    applyOutput: (el, gain) => {
      gains.set(el, gain);
      applyAudibleVolume(el);
    },
  });

  function park(el: HTMLAudioElement | null): void {
    if (!el) return;
    try { el.pause(); } catch { /* already paused */ }
    el.muted = true;
    gains.set(el, 0);
    applyAudibleVolume(el);
  }

  function bindOwner(el: HTMLAudioElement, key: string): void {
    const prev = keyOfEl.get(el);
    if (prev && prev !== key) owners.delete(prev);
    owners.set(key, el);
    keyOfEl.set(el, key);
  }

  function release(key: string): void {
    const el = owners.get(key);
    if (!el || hooks.isActive(el)) return;
    if (hooks.isFading(el)) return;
    owners.delete(key);
    keyOfEl.delete(el);
    urlOf.delete(el);
    el.pause();
    el.muted = true;
    gains.set(el, 0);
    applyAudibleVolume(el);
    el.removeAttribute('src');
    el.src = '';
    try { el.load(); } catch { /* releasing a spare must not affect the current song */ }
    if (!spares.includes(el)) spares.push(el);
  }

  function createBare(): HTMLAudioElement {
    created += 1;
    const a = new Audio();
    audibleSlots.attach(elementId(a), a);
    a.preload = 'auto';
    a.muted = true;
    gains.set(a, 0);
    applyAudibleVolume(a);
    a.playbackRate = hooks.rate();
    hooks.bind(a);
    return a;
  }

  function elementFor(key: string): HTMLAudioElement {
    const existing = owners.get(key);
    if (existing) return existing;
    let el = spares.pop();
    if (!el && created >= POOL) {
      for (const [k, candidate] of owners) {
        if (hooks.isActive(candidate)) continue;
        if (hooks.isFading(candidate)) continue;
        owners.delete(k);
        keyOfEl.delete(candidate);
        urlOf.delete(candidate);
        candidate.pause();
        el = candidate;
        break;
      }
    }
    if (!el) el = createBare();
    bindOwner(el, key);
    return el;
  }

  function prime(el: HTMLAudioElement): void {
    if (hooks.isActive(el)) return;
    audibleSlots.hiddenWarmup(elementId(el), undefined, {
      stayHidden: () => !hooks.isActive(el) && !hooks.isOpening(el) && !hooks.isIncoming(el),
    });
  }

  function attachUrl(el: HTMLAudioElement, key: string | null, fileUrl: string, primeIt: boolean): void {
    if (key) bindOwner(el, key);
    if (urlOf.get(el) === fileUrl && el.src) return;
    urlOf.set(el, fileUrl);
    const warming = primeIt && !hooks.isActive(el);
    if (warming) {
      el.muted = true;
      gains.set(el, 0);
      applyAudibleVolume(el);
    } else if (hooks.isActive(el)) {
      el.muted = false;
      if (gains.get(el) === undefined) gains.set(el, 1);
      applyAudibleVolume(el);
    }
    el.preload = 'auto';
    el.src = fileUrl;
    try { el.load(); } catch { /* tests may not implement load */ }
    if (warming) prime(el);
  }

  function buffered(song: Song, quality: string): HTMLAudioElement | null {
    const key = prepKey(song, quality);
    if (!key) return null;
    const el = owners.get(key);
    if (!el || !el.src || el.error) return null;
    if (!urlOf.get(el)) return null;
    return el;
  }

  return {
    elementId,
    gainOf,
    getGain: (el) => gains.get(el),
    setGain: (el, gain) => { gains.set(el, gain); },
    applyAudibleVolume,
    byId: (id) => elByGainId.get(id),
    ownerKey: (el) => keyOfEl.get(el),
    url: (el) => urlOf.get(el),
    park,
    release,
    elementFor,
    attachUrl,
    buffered,
    createBare,
    handoff: (fromId, toId, options) => audibleSlots.handoff(fromId, toId, options),
    copyFrequency: (id, bins) => audibleSlots.copyFrequency(id, bins as Uint8Array<ArrayBuffer>),
  };
}
