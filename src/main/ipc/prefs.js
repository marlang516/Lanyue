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
// 键全集 = 主进程 prefs.get() 读取的键 ∪ 渲染层 getPref/setPref 使用的键（见 src/renderer/js/）
// 白名单只登记「有消费方、且有写入口」的键：挂了名字却没代码读的键，
// set-pref 照样回 true，等于对调用方承诺"设置已保存"而这件事永远不会发生；被代码
// 读着却进不了白名单的键，则是谁都改不动的死旋钮。两个方向由
// test/prefs-key-reconciliation.test.js 双向对账，新键与它的消费方/控件必须同一次落地。
const ALLOWED_PREF_KEYS = new Set([
  // 目录 / 通用
  'saveDir', 'localDirPath', 'theme', 'language',
  'quality', 'concurrency', 'speedLimit', 'notifications',
  // 发现页布局（2026-10-24）：a 内容优先 / b 双栏驾驶舱 / c 音乐门户，
  // 设置页写、boot-restore 与 views/settings/general.js 的 applyDiscoverLayout 读
  'discoverLayout',
  // 首次下载庆祝只弹一次的标记（firstDownloadCelebration.js 写，
  // 键名经常量 WELCOME_PREF_KEY 传入——prefs-whitelist 守卫的字面量扫描
  // 看不见这类动态键，2026-10-24 由运行时拒绝日志抓到后补登记）
  'firstDownloadCelebrated',
  // 命名模板（统一键名：下载页与设置页共用 namingTemplate）
  'namingTemplate',
  // 分平台音质覆盖表：平台 id → standard/hq/lossless，未列出的平台沿用 quality
  'qualityBySource',
  // 3-C quality policy rules: ordered [{id, enabled, params}]; downloadQueue reads it
  // before taking a stream; settings page writes it.
  'qualityPolicyRules',
  // 换源排除平台清单（设置页写，主进程 resolveTrackService 每次解析时读）
  'fallbackDisabledPlatforms',
  // 自动换源总开关（S1 改版：默认开，设置页可关；fallbackPolicy 每次解析时懒读）
  'crossSourceAutoFallback',
  // 播放会话快照（007 判据② 崩溃/重启恢复）：player.js 写（换歌/暂停/beforeunload，
  // 队列与条目都瘦身过——本地歌的 coverBase64 不入 prefs），boot-restore 读回
  // 队列+当前曲为暂停态；秒级进度不存这里，恢复播放时走 progressStore
  'lastSession',
  // 单平台并发上限 / 单曲失败尝试次数（设置页 GENERAL_PREFS 写，主进程 downloadQueue 读）
  'perSourceConcurrency', 'maxAttempts',
  // 下载完成钩子开关（autoLyric/autoCoverOnDone.js 读，设置页写）
  'autoLyric', 'autoCover',
  // 播放行为
  'lyricFontSize', 'lyricOffset', 'playProgressMemory', 'playerVolume',
  // 心动模式开关（设置→播放写，heartbeat.js 在队尾续播前读；默认关）
  'heartbeatEnabled',
  // 迁移标记：记忆播放进度默认改为关闭的一次性迁移标记（渲染层 app.js 读写，
  // 不在白名单的话 set-pref 会拒写，导致迁移每次启动都空跑一次）
  'playProgressMemoryMigrated',
  'playbackRate', 'globalShortcuts',
  // 四枚全局动作各自的 accelerator（主进程 registerGlobalShortcuts 读；
  // 候选白名单与默认值的家在 src/shared/accelerators.js）
  'shortcutPlayPause', 'shortcutPrev', 'shortcutNext', 'shortcutShowHide',
  // 播放淡入/淡出档位（ms，player/fade.js 读写）
  'fadeInMs', 'fadeOutMs',
  // 无缝交叉时长（ms，关/500/1000/2000；Vue 播放器读写，0 为硬切）
  'crossfadeMs',
  // 单源交接（与 crossfadeMs 并列，不改写重叠档位；打开后预热仍静音，交接只留一路出声）
  'singleSourceHandoff',
  // 封面微尘（播放设置写，舞台 / 全屏歌词 / 舞台投桌面读；默认关）
  'coverParticles',
  // 舞台频谱氛围（播放设置写，舞台 / 全屏歌词 / 舞台投桌面读；默认关）
  'spectrumAtmosphere',
  // 歌词区显隐与逐曲偏移覆盖（player/lyrics.js 读写）
  'lyricsVisible', 'lyricOverrides',
  // 搜索页「不感兴趣」屏蔽清单（views/dismissed.js 读写）
  'dismissedSongs',
  // 剪贴板链接识别开关（主进程 clipboardWatch 每 tick 读取）
  'clipboardWatch',
  // 订阅新歌的周期检查间隔（小时，主进程 subscriptions._intervalMs 读，设置页写）
  'subscriptionCheckIntervalHours',
  // 下载队列全部完成后的动作（none/quit/sleep/shutdown，渲染层 afterQueueDone.js 读写）
  'afterQueueDone',
  // 定时下载任务列表（渲染层 scheduledDownload.js 读写：[{id, at, lines}]）
  'scheduledDownloads',
  // 新手引导已看过标记（渲染层 welcome.js 读写）
  'welcomeSeen',
  // 播放状态持久化
  'recentlyPlayed', 'playStats', 'playProgressMap',
  // EQ
  'eqPreset', 'eqGains', 'eqBypass',
  // AI 音乐
  'aiMusicApiKey', 'aiMusicSaveDir',
  // 大模型厂商两件套（2026-10-15）：Key 是 secret（值改成 {厂商:Key} 的 JSON，
  // 键名不变，SECRET_KEYS/redact/cloudSync 排除那三处口径都不动），
  // 厂商与型号是非 secret。
  // **Base URL 不在这张表里**：它只能经 ai-provider-save 写入（那条通道走
  // src/api/aiProviders.js 的校验 + utils/urlGuard 的出网闸）。曾经它也在白名单里，
  // 于是渲染层能改基址 —— 而 Key 本体不过界、出网的却是它：改基址等于把计费 Key
  // 送到任意公网主机。Base URL 也不必在这里验：验它的地方是出网闸，
  // 在这儿再攒一份判据就是将来两处漂移的开始。
  'aiProvider', 'aiProviderModel',
  // 转码输出目录 / 响度归一开关（P0-B）
  'convertOutputDir', 'convertLoudnorm',
  // 队列模板 / 搜索历史（主进程内部写入，但导入流程会经 set）
  'downloadTemplates', 'searchHistory',
]);

// ── 读侧白名单（get-pref）─────────────────────────────────
// 写侧有白名单、读侧没有，等于「写不进来的键照样读得走」：被 XSS 的渲染层能读走
// 本机 prefs.json 里的任何一项（凭证键 aiMusicApiKey 更是解回明文）。
// 键的来源 = 渲染层真实的读取调用点（grep 核过一遍）：
//   · src/renderer/js 下的老层：api.getPref('…')、getPref('…')
//   · src/renderer/app 下的 Vue 层：core/prefs.ts 的 getPref / getPrefBool
//   · 设置页 GENERAL_PREFS 登记表（views/settings/general.js，键经 cfg.key 传入）
//   · 跨文件的键常量（WELCOME_PREF_KEY / OUTPUT_DIR_PREF / LOUDNORM_PREF /
//     CROSSFADE_PREF_KEY / HANDOFF_PREF_KEY / COVER_PARTICLES_PREF_KEY /
//     SPECTRUM_ATMOSPHERE_PREF_KEY / PREF_KEY / ppmKey / ppmMigratedKey）
// 双向对账在 test/prefs-whitelist.test.js：渲染层读了却没登记 ⇒ 读不到（红）；
// 登记了却没人读 ⇒ 幽灵键（红）。两边任何一侧漂移都当场变红。
// 凭证键登记在册（每个凭证键都必须显式登记），但读到的只是「配过没有」的布尔，
// 不是值 —— 口径与 src/api/aiProviders.js 的 providerConfig 一致。
const READABLE_PREF_KEYS = new Set([
  // 目录 / 通用
  'saveDir', 'localDirPath', 'theme', 'language',
  'quality', 'concurrency', 'speedLimit', 'notifications',
  'perSourceConcurrency', 'maxAttempts',
  'clipboardWatch', 'subscriptionCheckIntervalHours',
  // 发现页布局（boot-restore + 设置页回填）
  'discoverLayout',
  // 命名模板（boot-restore + 设置页回填）
  'namingTemplate',
  // 首次下载庆祝标记（firstDownloadCelebration.js 的 WELCOME_PREF_KEY）
  'firstDownloadCelebrated',
  // 音质与换源策略
  'qualityBySource', 'qualityPolicyRules',
  'crossSourceAutoFallback', 'fallbackDisabledPlatforms',
  // 下载完成钩子 / 队列收尾 / 定时下载
  'autoLyric', 'autoCover', 'afterQueueDone', 'scheduledDownloads',
  // 播放行为与记忆
  'playerVolume', 'playbackRate',
  'playProgressMemory', 'playProgressMemoryMigrated', 'playProgressMap',
  'recentlyPlayed', 'playStats', 'lastSession',
  'lyricFontSize', 'lyricOffset', 'lyricsVisible', 'lyricOverrides',
  'heartbeatEnabled', 'globalShortcuts',
  'shortcutPlayPause', 'shortcutPrev', 'shortcutNext', 'shortcutShowHide',
  'fadeInMs', 'fadeOutMs', 'crossfadeMs', 'singleSourceHandoff',
  'coverParticles', 'spectrumAtmosphere',
  'eqPreset', 'eqGains', 'eqBypass',
  // 页面状态
  'dismissedSongs', 'welcomeSeen',
  // 转码输出目录 / 响度归一
  'convertOutputDir', 'convertLoudnorm',
  // AI 音乐输出目录
  'aiMusicSaveDir',
  // 凭证键：登记在册，但读侧只回布尔（见下面 get-pref 的处理）
  'aiMusicApiKey',
]);

function register() {
  handle('get-pref', (_, key) => {
    if (!READABLE_PREF_KEYS.has(key)) {
      logger.warn('[prefs] 拒绝读取未白名单的键:', key);
      return undefined;
    }
    // 凭证键只回「配过没有」的布尔：prefs.get 对 SECRET_KEYS 是透明解密回明文的，
    // 界面不需要那根 Key（口径与 src/api/aiProviders.js 的 providerConfig 一致）。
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
