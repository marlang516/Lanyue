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
 * @returns {{tryAcquire: () => boolean, release: () => void, active: () => number, max: number}}
 */
function createGate(max) {
  const limit = Number.isFinite(Number(max)) && Number(max) >= 1 ? Math.floor(Number(max)) : 1;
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

module.exports = { createGate };