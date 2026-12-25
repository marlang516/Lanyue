/**
 * core/elementOwnership.ts —— 音频元素的归属与回收
 *
 * 从 stores/player.ts 抽出的第一块状态：谁持有哪个 <audio>、哪个元素对应哪首
 * 预取键、哪些元素在备用池里可以复用。
 *
 * 为什么单独成模块（而不是继续留在 player.ts）：
 *   · player.ts 同时管「播放状态机」和「元素池」两件事，任何改动都要先把两套
 *     状态在脑子里摞起来。元素池的规则本身是自洽的（归属 / 固定 / 回收），
 *     与取流、换源、交叉淡入无关。
 *   · 这里的每条规则都有独立可断言的语义：同一预取键只能有一个元素；
 *     被 pin 住的元素绝不回收；池满时先回收未 pin 的预取元素。
 *
 * 本模块不碰音量：停放（park）由播放器注入，它是全文件唯一的音量写点。
 */

export interface ElementOwnershipDeps {
  /** 新建一个绑好事件与音量的音频元素（由播放器提供）。 */
  createElement: () => HTMLAudioElement;
  /**
   * 该元素当前是否被占用：正在听、正在打开、或交叉淡入的两路之一。
   * 被 pin 住的元素不得被预热顶掉，否则挂起的 play() 会被打断。
   */
  isPinned: (el: HTMLAudioElement) => boolean;
  /** 停放元素：静音、增益清零、暂停（音量写点仍归播放器）。 */
  park: (el: HTMLAudioElement) => void;
  /** 同时保留的元素上限（默认 3：正在听 + 下一首 + 上一首）。 */
  poolSize?: number;
}

export interface ElementOwnership {
  /** 元素当前代表的预取键（没有则为 null）。 */
  keyOf(el: HTMLAudioElement): string | null;
  /** 元素当前挂着的地址（没有则为 null）。 */
  urlOf(el: HTMLAudioElement): string | null;
  /** 记录/清除元素挂着的地址。 */
  setUrl(el: HTMLAudioElement, url: string | null): void;
  /** 某预取键当前归属的元素。 */
  ownerOf(key: string): HTMLAudioElement | undefined;
  bindOwner(el: HTMLAudioElement, key: string): void;
  unbindOwner(el: HTMLAudioElement): void;
  /** 取某预取键的元素：已有则复用，否则从池里拿一个并绑定。 */
  elementFor(key: string): HTMLAudioElement;
  /** 取一个空闲元素：先备用池，池满时回收未 pin 的预取元素。 */
  takeSpare(): HTMLAudioElement;
  /** 某预取键不再需要时释放（被 pin 的元素只摘表不拆）。 */
  releaseElement(key: string): void;
  /** 摘地址、停放、回备用池。调用方保证它没有被 pin。 */
  recycleElement(el: HTMLAudioElement): void;
  /** 已创建的元素总数（测试用）。 */
  readonly created: number;
}

export function createElementOwnership(deps: ElementOwnershipDeps): ElementOwnership {
  const { createElement, isPinned, park, poolSize = 3 } = deps;

  const owners = new Map<string, HTMLAudioElement>();
  const keyOfEl = new WeakMap<HTMLAudioElement, string>();
  const urlOf = new WeakMap<HTMLAudioElement, string>();
  const spares: HTMLAudioElement[] = [];
  let created = 0;

  function bindOwner(el: HTMLAudioElement, key: string): void {
    const prev = keyOfEl.get(el);
    if (prev && prev !== key) owners.delete(prev);
    owners.set(key, el);
    keyOfEl.set(el, key);
  }

  /** 元素不再代表任何预取键。没有键的地址（拖入即播）挂上来时，旧键不能留着。 */
  function unbindOwner(el: HTMLAudioElement): void {
    const prev = keyOfEl.get(el);
    if (prev && owners.get(prev) === el) owners.delete(prev);
    keyOfEl.delete(el);
  }

  /** 摘掉地址和键，静音停放回备用池。调用方保证它没有被 pin 住。 */
  function recycleElement(el: HTMLAudioElement): void {
    unbindOwner(el);
    urlOf.delete(el);
    park(el);
    el.removeAttribute('src');
    el.src = '';
    try { el.load(); } catch { /* 释放备用元素失败不影响当前这首 */ }
    if (!spares.includes(el)) spares.push(el);
  }

  function releaseElement(key: string): void {
    const el = owners.get(key);
    // 正在听的那首只从预取表摘掉，元素和已缓冲的字节留着，切回来不用再取流。
    // 交叉的两路、冷切正在打开的那一路也不拆。
    if (!el || isPinned(el)) return;
    recycleElement(el);
  }

  /** 当前仍被本模块持有的元素总数（备用池 + 归属表）；被 pin 的备用元素也算在内。 */
  function liveCount(): number {
    const live = new Set<HTMLAudioElement>(spares);
    for (const el of owners.values()) live.add(el);
    return live.size;
  }

  /**
   * 拿一个空闲元素：先用备用池，池满时回收一个没被 pin 住的预取元素。
   *
   * 两个防泄漏细节：
   *   1. 备用池里被 pin 的元素必须**留着**，不能像早期那样 pop 出来直接丢弃 ——
   *      那些元素仍被 audioPool / elByGainId 强引用，丢弃即永久泄漏一只 <audio>；
   *   2. 是否超池按「仍被持有的元素数」判断，而不是累计新建数 created ——
   *      否则一旦 owners 暂时清空、created 已越过 poolSize，之后每次取元素都会继续新建。
   */
  function takeSpare(): HTMLAudioElement {
    const spareIdx = spares.findIndex((c) => !isPinned(c));
    if (spareIdx >= 0) return spares.splice(spareIdx, 1)[0];

    if (liveCount() >= poolSize) {
      for (const candidate of owners.values()) {
        if (isPinned(candidate)) continue;
        unbindOwner(candidate);
        urlOf.delete(candidate);
        candidate.pause();
        return candidate;
      }
    }
    created += 1;
    return createElement();
  }

  function elementFor(key: string): HTMLAudioElement {
    const existing = owners.get(key);
    if (existing) return existing;
    const el = takeSpare();
    bindOwner(el, key);
    return el;
  }

  return {
    keyOf: (el) => keyOfEl.get(el) ?? null,
    urlOf: (el) => urlOf.get(el) ?? null,
    setUrl: (el, url) => {
      if (url == null) urlOf.delete(el);
      else urlOf.set(el, url);
    },
    ownerOf: (key) => owners.get(key),
    bindOwner,
    unbindOwner,
    elementFor,
    takeSpare,
    releaseElement,
    recycleElement,
    get created() { return created; },
  };
}
