/**
 * 假 <audio> 元素的一个家。
 *
 * 来龙：玩家 store / 续播测试里有 18 份手抄的 FakeAudio（830 行，实际只有 13 个变体）。
 * 差异只有「默认时长 / 是否静音 / 是否记 playCount / emit('ended') 是否置 ended /
 * 是否把实例收进 audios / failPlay、playDelay、powerSaveOnce 这几个实验钩子」。
 * 这里用工厂把这些差异收成参数，调用点只留自己真正要的那几项。
 */
export function createFakeAudio({
  audios = null,
  duration = 180,
  muted = false,
  events = true,
  countPlays = true,
  resetEndedOnPlay = true,
  emitEndedFlag = true,
  setsReadyOnPlay = true,
  loadResetsReady = true,
  failPlay = false,
  playDelay = false,
  powerSaveOnce = false,
} = {}) {
  return class FakeAudio {
    constructor() {
      this.src = '';
      this.currentTime = 0;
      this.duration = duration;
      this.volume = 1;
      this.muted = muted;
      this.playbackRate = 1;
      this.paused = true;
      this.preload = '';
      this.readyState = 0;
      this.error = null;
      this.ended = false;
      if (countPlays) this.playCount = 0;
      if (events) this.listeners = new Map();
      if (audios) audios.push(this);
    }

    addEventListener(type, fn) {
      if (!events) return;
      const list = this.listeners.get(type) || [];
      list.push(fn);
      this.listeners.set(type, list);
    }

    removeEventListener() {}

    emit(type) {
      if (type === 'ended' && emitEndedFlag) this.ended = true;
      for (const fn of this.listeners.get(type) || []) fn();
    }

    play() {
      if (powerSaveOnce && this.muted && globalThis.__powerSaveOnce) {
        globalThis.__powerSaveOnce = false;
        this.paused = true;
        return Promise.reject(new DOMException(
          'The play() request was interrupted because video-only background media was paused to save power.',
          'AbortError',
        ));
      }
      if (failPlay) {
        const fail = this._failPlay
          || (typeof globalThis.__failPlay === 'function' && globalThis.__failPlay(this));
        if (fail) {
          this.paused = true;
          return Promise.reject(new Error('play failed'));
        }
      }
      this.paused = false;
      if (resetEndedOnPlay) this.ended = false;
      if (countPlays) this.playCount += 1;
      if (setsReadyOnPlay) this.readyState = 4;
      if (events) queueMicrotask(() => this.emit('play'));
      if (playDelay) {
        const wait = typeof globalThis.__playDelay === 'function' ? globalThis.__playDelay(this) : 0;
        if (wait > 0) {
          return new Promise((resolve, reject) => {
            setTimeout(() => {
              if (this.paused) reject(new DOMException('The play() request was interrupted by a call to pause()', 'AbortError'));
              else resolve();
            }, wait);
          });
        }
      }
      return Promise.resolve();
    }

    pause() {
      this.paused = true;
      if (events) queueMicrotask(() => this.emit('pause'));
    }

    load() {
      if (loadResetsReady) this.readyState = this.src ? 2 : 0;
      else if (this.src) this.readyState = 2;
    }

    removeAttribute(name) {
      if (name === 'src') this.src = '';
    }
  };
}
