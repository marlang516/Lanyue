/**
 * 用户偏好 IPC
 *
 * 注册：get-pref / set-pref
 *
 * 持久化到 userData/prefs.json（用 utils/prefs.js）
 */

const prefs = require('../../utils/prefs');
const { handle } = require('./register');
const logger = require('../../utils/logger');
const approvedDirs = require('../approvedDirs');

// C1: 目录型偏好只有「用户经原生选器选过的」（select-dir 登记 + 启动 seed）
// 才允许写入，否则被 XSS 的渲染层可直接 set-pref('saveDir','C:\\Windows\\...')
// 绕过下载落盘沙箱。空值视为清除，放行。
const { DIR_PREF_KEYS } = approvedDirs;

// H9: Whitelist of allowed preference keys to prevent arbitrary key injection
// 键全集 = 主进程 prefs.get() 读取的键 ∪ 渲染层 getPref/setPref 使用的键
// 白名单只登记「有消费方、且有写入口」的键：挂了名字却没代码读的键，
// set-pref 照样回 true，等于对调用方承诺"设置已保存"而这件事永远不会发生；被代码
// 读着却进不了白名单的键，则是谁都改不动的死旋钮。两个方向由
// test/prefs-key-reconciliation.test.js 双向对账，新键与它的消费方/控件必须同一次落地。
//
// 2026-12（旧渲染层 src/renderer/js 整层删除后）：旧层专属的 18 枚键随旧层一起删净 ——
// 自动下载歌词/封面、淡入淡出、歌词字号与逐曲偏移、播放进度记忆与迁移标记、
// 发现页布局、「不感兴趣」清单、定时下载、新手引导、播放统计、队列完成后的动作、
// 首次下载庆祝标记、会话快照、分平台音质覆盖表。它们在全仓（除本文件的声明本身）
// 已无任何消费方：留着只是「写得进去、读不出来」的假开关，set-pref 对它们回 true
// 仍然是在对调用方承诺一件永远不会发生的事。这里同步从两张表里摘除，
// 老备份里残留的这些键也不再被导入流程装回 prefs.json。
const ALLOWED_PREF_KEYS = new Set([
  // ── 渲染层读写的键（新层 src/renderer/app）────────────────
  'saveDir', 'localDirPath', 'theme', 'language', 'quality',
  'playerVolume', 'playbackRate', 'lyricOffset', 'recentlyPlayed',
  // 歌词外观：字号百分比 / 字体族 id / 桌面歌词版式（single | double | scroll）/ 沉浸歌词模式（lyrics | starlight）
  'lyricFontScale', 'lyricFontFamily', 'desktopLyricLayout', 'immersiveLyricMode',
  // 无缝交叉时长（ms，关/500/1000/2000；0 为硬切）与单源交接开关（不改动重叠档位）
  'crossfadeMs', 'singleSourceHandoff',
  // 无缝播放开关（列表内自动连播在曲末交界点无静音缝接上下一首；默认开）
  'gaplessEnabled',
  // 封面微尘 / 舞台频谱氛围（默认关）
  'coverParticles', 'spectrumAtmosphere',
  // 心动模式开关（设置→播放写，播放队列播完后续播前读；默认关）
  'heartbeatEnabled',
  // 睡眠定时上次选的档位（0 关 / -1 播完当前曲 / 分钟数）：播放条写，启动时预填菜单；定时本身不跨重启
  'sleepTimerMinutes',
  // 参与 beta 预发布更新通道（设置→关于写，主进程 updater.js 读；默认关）
  'betaUpdatesEnabled',
  // ── 主进程自己维护的键（设置页或导入流程写，主进程读）────────
  'concurrency', 'perSourceConcurrency', 'maxAttempts', 'speedLimit',
  'namingTemplate', 'notifications',
  // 3-C 音质策略规则：有序 [{id, enabled, params}]；downloadQueue 取流前读
  'qualityPolicyRules',
  // 换源总开关与被排除的平台清单（fallbackPolicy / resolveTrackService 读）
  'crossSourceAutoFallback', 'fallbackDisabledPlatforms',
  // 剪贴板链接识别开关（主进程 clipboardWatch 每 tick 读）
  'clipboardWatch',
  // 四枚全局动作各自的开关键与 accelerator（主进程 registerGlobalShortcuts 读；
  // 候选白名单与默认值的家在 src/shared/accelerators.js）
  'globalShortcuts', 'shortcutPlayPause', 'shortcutPrev', 'shortcutNext', 'shortcutShowHide',
  // EQ 预设 / 增益 / 旁路（cloudSync 导入与 utils/dataMigration 读写）
  'eqPreset', 'eqGains', 'eqBypass',
  // ReplayGain 响度均衡模式（off / track / album / smart）
  'replayGainMode',
  // 播放进度映射（utils/fileRelink.js 重连本地文件时读）
  'playProgressMap',
  // 队列模板 / 搜索历史（主进程内部写入，但导入流程会经 set 写）
  'downloadTemplates', 'searchHistory',
  // 听歌记录凭证键（SECRET_KEYS）：实际读写走 scrobble-* 专用通道；
  // 登记在写侧是「导入侧按 SECRET_KEYS 排除」口径的前提（对账测试钉住）。
  'lastfmApiSecret', 'lastfmSessionKey', 'listenbrainzToken',
]);

// ── 读侧白名单（get-pref）─────────────────────────────────
// 写侧有白名单、读侧没有，等于「写不进来的键照样读得走」：被 XSS 的渲染层能读走
// 本机 prefs.json 里的任何一项（凭证键更会被解回明文）。
// 键的来源 = 渲染层真实的读取调用点（grep 核过一遍）：
//   · src/renderer/app/core/prefs.ts 的 getPref / getPrefBool
//   · src/renderer/app/core/i18n.ts 的 callSafe('getPref', ['language'])
//   · 跨文件的键常量（CROSSFADE_PREF_KEY / HANDOFF_PREF_KEY /
//     COVER_PARTICLES_PREF_KEY / SPECTRUM_ATMOSPHERE_PREF_KEY /
//     HEARTBEAT_PREF_KEY / PREF_KEY）
// 双向对账在 test/prefs-whitelist.test.js：渲染层读了却没登记 ⇒ 读不到（红）；
// 登记了却没人读 ⇒ 幽灵键（红）。两边任何一侧漂移都当场变红。
// 凭证键（若将来新增）必须显式登记在册，且读到的只是「配过没有」的布尔，不是值。
// 主进程内部维护的键（searchHistory / downloadTemplates）各有专用 IPC 通道，
// 不在通用读通道上开口子。
const READABLE_PREF_KEYS = new Set([
  // 目录 / 通用
  'saveDir', 'localDirPath', 'theme', 'language', 'quality',
  // 播放行为与记忆
  'playerVolume', 'playbackRate', 'lyricOffset', 'recentlyPlayed',
  // 歌词外观
  'lyricFontScale', 'lyricFontFamily', 'desktopLyricLayout', 'immersiveLyricMode',
  // 无缝交叉 / 单源交接 / 无缝播放
  'crossfadeMs', 'singleSourceHandoff', 'gaplessEnabled',
  // 舞台氛围
  'coverParticles', 'spectrumAtmosphere',
  // 心动模式
  'heartbeatEnabled',
  // 睡眠定时上次选的档位
  'sleepTimerMinutes',
  // 参与 beta 预发布更新通道
  'betaUpdatesEnabled',
  // EQ 三键：设置→播放 的 EQ 面板读取（写侧早已在 ALLOWED_PREF_KEYS）
  'eqPreset', 'eqGains', 'eqBypass',
  // 听歌记录凭证键：仅在读白名单登记（get-pref 只回「配过没有」的布尔），
  // 实际读写走 scrobble-* 专用通道，界面拿不到明文。
  'lastfmApiSecret', 'lastfmSessionKey', 'listenbrainzToken',
  // ReplayGain 响度均衡模式：设置→播放读，启动恢复
  'replayGainMode',
]);

function register() {
  handle('get-pref', (_, key) => {
    if (!READABLE_PREF_KEYS.has(key)) {
      logger.warn('[prefs] 拒绝读取未白名单的键:', key);
      return undefined;
    }
    // 凭证键只回「配过没有」的布尔：prefs.get 对 SECRET_KEYS 是透明解密回明文的，
    // 界面不需要那根 Key，只问「配过没有」。
    // 这一支必须排在 prefs.get 之前 —— 顺序反了就是明文跨界。
    if (prefs.isSecretKey(key)) return prefs.hasSecret(key);
    return prefs.get(key);
  });
  handle('set-pref', (_, key, value) => {
    if (!ALLOWED_PREF_KEYS.has(key)) {
      logger.warn('[prefs] 拒绝写入未白名单的键:', key);
      return false;
    }
    if (DIR_PREF_KEYS.has(key) && value && !approvedDirs.isApprovedDir(value)) {
      logger.warn('[prefs] 拒绝未批准的目录:', key);
      return false;
    }
    // 凭证键在安全存储不可用时会返回 false（拒绝明文落盘）——
    // 如实回 false，别对调用方谎报「已保存」（渲染层据此提示用户）
    return prefs.set(key, value) !== false;
  });
  // 修复 B8：搜索历史通过 IPC 持久化到主进程 prefs.json（而非渲染端 localStorage）
  handle('get-search-history', () => prefs.get('searchHistory') || []);
  handle('set-search-history', (_, history) => {
    if (!Array.isArray(history)) return false;
    prefs.set('searchHistory', history.slice(0, 20)); // 上限 20 条
    return true;
  });
}

module.exports = { register, ALLOWED_PREF_KEYS, READABLE_PREF_KEYS };
