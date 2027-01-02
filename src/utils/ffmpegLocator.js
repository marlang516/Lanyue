/**
 * ffmpeg 定位器 —— 本模块只做一件事：在本机找出可用的 ffmpeg 可执行文件
 *
 * 从原「音频转码核心」（utils/audioConvert.js）拆出。转码功能整体删除后，
 * 转码引擎连同它的参数拼装、输出路径、进度解析一起没了，只剩「定位 ffmpeg」
 * 这一小块还有活着的调用方：音频实测（utils/audioProbe.js）要跑 ffprobe，
 * 而 ffprobe 的路径是从已定位到的 ffmpeg 同目录推导出来的（ffmpeg 走 PATH
 * 时假设 ffprobe 也在）。
 *
 * 本模块只依赖 child_process，不 require electron——因此可在 node:test 下
 * 直接跑真实探测。
 */

const { spawn } = require('child_process');

// ─── ffmpeg 定位 ────────────────────────────────────────────
// 探测结果缓存：
//   undefined → 尚未探测
//   string    → 已确认可用的命令（永久缓存）
//   null      → 确认找不到，30s 后允许重试（用户可能刚装好 ffmpeg，不该等到重启）
/** @type {string|null|undefined} */
let _ffmpegCache;
let _ffmpegMissAt = 0;
const FFMPEG_MISS_TTL = 30 * 1000;

const FFMPEG_CANDIDATES = [
  'ffmpeg',
  'C:\\ffmpeg\\bin\\ffmpeg.exe',
  'C:\\Program Files\\ffmpeg\\bin\\ffmpeg.exe',
  '/usr/bin/ffmpeg',
  '/usr/local/bin/ffmpeg',
];

/**
 * 探测单个 ffmpeg 候选是否可以执行（异步，单次最长 5s）
 * @param {string} cmd
 * @returns {Promise<boolean>}
 */
function _probeFfmpeg(cmd) {
  return new Promise((resolve) => {
    let settled = false;
    /** @param {boolean} v */
    const done = (v) => { if (!settled) { settled = true; resolve(v); } };

    let proc;
    try {
      proc = spawn(cmd, ['-version'], { stdio: 'ignore' });
    } catch (_e) {
      return done(false);
    }
    const timer = setTimeout(() => {
      // 超时：杀掉子进程，避免残留
      try { proc.kill(); } catch (_e) { /* 已退出 */ }
      done(false);
    }, 5000);

    proc.on('close', (code) => { clearTimeout(timer); done(code === 0); });
    proc.on('error', () => { clearTimeout(timer); done(false); });
  });
}

/**
 * 定位可用的 ffmpeg
 *
 * 旧实现用 spawnSync 逐个探测 5 个候选、每个超时 5s——未安装 ffmpeg 时
 * 最坏会让主进程（UI 线程）连续冻结 25 秒。改为异步探测 + 缓存，
 * 缓存命中后零开销。
 *
 * @returns {Promise<string|null>}
 */
async function findFfmpeg() {
  if (typeof _ffmpegCache === 'string') return _ffmpegCache;
  if (_ffmpegCache === null && Date.now() - _ffmpegMissAt < FFMPEG_MISS_TTL) return null;

  for (const cmd of FFMPEG_CANDIDATES) {
    if (await _probeFfmpeg(cmd)) {
      _ffmpegCache = cmd;
      return cmd;
    }
  }
  _ffmpegCache = null;
  _ffmpegMissAt = Date.now();
  return null;
}

/** @returns {Promise<boolean>} 系统上有没有 ffmpeg */
async function ffmpegAvailable() {
  return !!(await findFfmpeg());
}

module.exports = {
  FFMPEG_CANDIDATES,
  FFMPEG_MISS_TTL,
  findFfmpeg,
  ffmpegAvailable,
  _probeFfmpeg,
  _resetFfmpegCacheForTest,
};

/** 测试用：清空 ffmpeg 探测缓存 */
function _resetFfmpegCacheForTest() {
  _ffmpegCache = undefined;
  _ffmpegMissAt = 0;
}
