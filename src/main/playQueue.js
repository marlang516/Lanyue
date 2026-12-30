/**
 * 播放队列持久化。
 *
 * 从 main/index.js 拆出（阶段 3 主进程模块化）：把「渲染层播放队列 →
 * 防抖落盘 / 启动恢复」这条链路独立成模块。依赖面很窄（app / path /
 * atomicWriteJson / safeReadJson / logger），不碰窗口、托盘与 IPC 注册，
 * 因此可脱离 Electron 主入口单独阅读。
 *
 * 落盘走 500ms 防抖；运行期防抖写入走异步原子写（主进程即 UI 线程），
 * 退出路径必须调 flushPlayQueueNow() 同步立即冲刷（app 退出后异步写可能来不及
 * 落盘），否则防抖窗口内的最后一次变更会丢（见 index.js 的 flushBeforeExit）。
 */
const path = require('path');
const { atomicWriteJson, atomicWriteJsonAsync, safeReadJsonAsync } = require('../utils/atomicFile');
const logger = require('../utils/logger');

// 端口注入：由外部（main/index.js）提供 electron 能力，未注入时回退到直取 electron
let _port = {};
function setPlayQueuePort(port) { _port = port || {}; }

function _appGetPath(name) {
  const app = _port.app;
  if (app && typeof app.getPath === 'function') {
    try { return app.getPath(name); } catch (_e) { return ''; }
  }
  try { return require('electron').app.getPath(name); } catch (_e) { return ''; }
}

let playQueuePersistTimer = null;
/** 落盘队列条数上限。通道本身是 t.any()，没有上限就等于允许渲染层把任意大小对象写盘（m-7）。 */
const MAX_PERSISTED_QUEUE = 2000;
const PLAY_QUEUE_FILE = () => path.join(_appGetPath('userData'), 'play-queue.json');

let _pendingPlayQueueData = null;

function persistPlayQueue(data) {
  _pendingPlayQueueData = data;
  if (playQueuePersistTimer) return;
  playQueuePersistTimer = setTimeout(flushPlayQueueAsync, 500);
}

/** 把挂起数据整理成落盘 payload（去除超大 data: cover，收窄字段） */
function _buildPayload(latest) {
  // latest = { queue: [...], playIdx: number }
  const queue = Array.isArray(latest?.queue) ? latest.queue.slice(0, MAX_PERSISTED_QUEUE) : [];
  // 剔除 data: 协议的 cover（base64 数据极大，恢复后 player loadAndPlay 会重新获取）
  const clean = queue.map(song => {
    if (!song) return song;
    const s = { ...song };
    if (typeof s.cover === 'string' && s.cover.startsWith('data:')) {
      delete s.cover;
    }
    return s;
  });
  return {
    queue: clean,
    playIdx: typeof latest?.playIdx === 'number' ? latest.playIdx : -1,
    progressSec: Number.isFinite(Number(latest?.progressSec)) && Number(latest.progressSec) > 0
      ? Number(latest.progressSec)
      : 0,
    loopMode: typeof latest?.loopMode === 'number' ? latest.loopMode : 0,
    isShuffled: !!latest?.isShuffled,
    updatedAt: Date.now(),
  };
}

/** 运行期防抖落盘：异步原子写（主进程即 UI 线程，不得同步触盘） */
async function flushPlayQueueAsync() {
  if (playQueuePersistTimer) { clearTimeout(playQueuePersistTimer); playQueuePersistTimer = null; }
  const latest = _pendingPlayQueueData;
  _pendingPlayQueueData = null;
  if (!latest) return;
  try {
    await atomicWriteJsonAsync(PLAY_QUEUE_FILE(), _buildPayload(latest));
  } catch (e) {
    logger.warn('播放队列持久化失败:', e.message);
  }
}

/**
 * 退出路径专用：同步立即落盘挂起的播放队列（app 退出后异步写可能来不及落盘）。
 * 运行期定时落盘走 flushPlayQueueAsync，不要从这里绕回同步写。
 */
function flushPlayQueueNow() {
  if (playQueuePersistTimer) { clearTimeout(playQueuePersistTimer); playQueuePersistTimer = null; }
  const latest = _pendingPlayQueueData;
  _pendingPlayQueueData = null;
  if (!latest) return;
  try {
    atomicWriteJson(PLAY_QUEUE_FILE(), _buildPayload(latest));
  } catch (e) {
    logger.warn('播放队列持久化失败:', e.message);
  }
}

async function loadPersistedPlayQueue() {
  try {
    const fp = PLAY_QUEUE_FILE();
    const res = await safeReadJsonAsync(fp);
    if (!res.ok) {
      logger.warn('播放队列文件损坏，已备份为 play-queue.json.bak，忽略恢复');
      return null;
    }
    if (res.empty) return null;
    const obj = res.data;
    if (!obj || !Array.isArray(obj.queue)) return null;
    logger.log(`[PlayQueue] 从磁盘恢复 ${obj.queue.length} 首歌曲`);
    return {
      queue: obj.queue,
      playIdx: obj.playIdx,
      progressSec: Number.isFinite(Number(obj.progressSec)) && Number(obj.progressSec) > 0 ? Number(obj.progressSec) : 0,
      loopMode: obj.loopMode,
      isShuffled: obj.isShuffled,
      updatedAt: obj.updatedAt,
    };
  } catch (e) {
    logger.warn('播放队列加载失败:', e.message);
    return null;
  }
}

module.exports = { persistPlayQueue, flushPlayQueueNow, loadPersistedPlayQueue, setPlayQueuePort };
