/**
 * 并发闸门（纯函数 + 计数器）
 *
 * 用于「同一资源最多同时若干次」的场景。首个使用者是流式取流：
 * 一次 seek 风暴（拖动进度条、多 audio 预取）会同时打开多条上游连接，
 * 没有上限时上游/CDN 侧看到的是成倍请求（m-11）。
 *
 * 语义刻意保持最小：tryAcquire 不排队、拿不到就返回 false，由调用方决定
 * 是回 503 还是稍后重试。排队会把延迟转嫁到下一次请求上，反而更难排查。
 */

/**
 * @param {number} max 同时持有上限（>=1）
 */
function normalizeLimit(max) {
  return Number.isFinite(Number(max)) && Number(max) >= 1 ? Math.floor(Number(max)) : 1;
}

/**
 * @param {number} max 同时持有上限（>=1）
 * @returns {{tryAcquire: () => boolean, release: () => void, active: () => number, max: number}}
 */
function createGate(max) {
  const limit = normalizeLimit(max);
  let active = 0;
  return {
    max: limit,
    tryAcquire() {
      if (active >= limit) return false;
      active += 1;
      return true;
    },
    release() {
      if (active > 0) active -= 1;
    },
    active() {
      return active;
    },
  };
}

/**
 * 排队式并发上限：与 createGate 的区别是拿不到名额时排队等待而不是拒绝，
 * 适合「一批任务最多同时跑 N 个」的批处理（探测、批量拉取）。
 * @param {number} max 同时执行上限（>=1）
 * @returns {{run: <T>(fn: () => Promise<T> | T) => Promise<T>, active: () => number, max: number}}
 */
function createLimiter(max) {
  const limit = normalizeLimit(max);
  let active = 0;
  /** @type {Array<{ fn: () => any, resolve: (v: any) => void, reject: (e: any) => void }>} */
  const queue = [];

  function pump() {
    while (active < limit && queue.length) {
      const task = /** @type {{ fn: () => any, resolve: (v: any) => void, reject: (e: any) => void }} */ (queue.shift());
      active += 1;
      Promise.resolve()
        .then(() => task.fn())
        .then(task.resolve, task.reject)
        .finally(() => {
          active -= 1;
          pump();
        });
    }
  }

  return {
    max: limit,
    active: () => active,
    run(fn) {
      return new Promise((resolve, reject) => {
        queue.push({ fn, resolve, reject });
        pump();
      });
    },
  };
}

module.exports = { createGate, createLimiter };