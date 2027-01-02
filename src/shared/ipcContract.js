'use strict';
/**
 * IPC 单一契约（主进程 与 preload 共用的唯一事实来源）
 *
 * 背景（2026-09 架构改造）：原先通道清单散在三处 ——
 *   preload.js 的 SAFE_CHANNELS_SEND/RECEIVE/INVOKE + METHOD_MAP 手工对账、
 *   preload-secondary.js 的第二套清单、主进程各 ipc/*.js 里的裸 ipcMain.handle，
 * 任何一处漂移都静默坏掉（send-only 通道被 invoke → Promise 永远 pending），
 * 且每个 handler 各自手写参数校验/双形态 shim。
 *
 * 现在：
 *   - 本文件声明全部通道（方向 invoke/send/receive + 可见窗口 + 参数规格）
 *   - 两个 preload 由它派生白名单与方法表（Vite 在构建期内联，sandbox 下可用）
 *   - 主进程经 src/main/ipc/register.js 的 handle/on 注册，进 handler 前按规格校验
 *   - test/ipc-contract.test.js 静态比对源码，保证契约 ↔ 实现不漂移
 *
 * 约定：
 *   - invoke/send 通道的 args 为 [ [参数名, 规格], ... ]，null = 原样透传
 *   - 校验只做「形状」：类型钳制/截断/默认值，不改变合法值语义
 *   - 新增 receive 通道时必须同时想清楚暴露给哪个窗口（win 最小化原则）
 */

// ── 参数规格原语（纯数据，可被打包器安全内联） ─────────────────

/**
 * 单个参数的形状规格（判别联合，按 `k` 分派）。
 * @typedef {{ k: 'str', max: number }
 *   | { k: 'int', def: number, max: number }
 *   | { k: 'bool' }
 *   | { k: 'enum', values: string[], def?: string }
 *   | { k: 'obj' }
 *   | { k: 'arr', max: number }
 *   | { k: 'shape', fields: Record<string, ParamSpec>, required?: string[] }
 *   | { k: 'any' }} ParamSpec
 */

/** @typedef {[name: string, spec: ParamSpec]} ArgSpec */

/** @typedef {{ invoke?: string[], send?: string[], receive?: string[], args?: ArgSpec[] }} ChannelEntry */

/** @typedef {{ ok: boolean, args?: any[], error?: string }} NormalizeResult */

/** @typedef {{ v: number, win: string, invoke: string[], send: string[], receive: string[], envKey: string, methods: Record<string, string>, events: Record<string, string> }} ContractPayload */

/** @typedef {{ str: (max: number) => ParamSpec, int: (def: number, max: number) => ParamSpec, bool: () => ParamSpec, enum: (values: string[], def?: string) => ParamSpec, obj: () => ParamSpec, arr: (max: number) => ParamSpec, shape: (def: { fields: Record<string, ParamSpec>, required?: string[] }) => ParamSpec, any: () => ParamSpec }} ParamFactory */

/** @type {ParamFactory} */
const t = {
  str:   (max) => ({ k: 'str', max }),
  int:   (def, max) => ({ k: 'int', def, max }),
  bool:  () => ({ k: 'bool' }),
  enum:  (values, def) => ({ k: 'enum', values, def }),
  obj:   () => ({ k: 'obj' }),
  arr:   (max) => ({ k: 'arr', max }),
  /**
   * 字段级对象规格（白名单 + 逐字段类型）。与 obj() 的区别：obj() 只判「是不是对象」，
   * shape 还拒绝未声明字段与类型不符的字段 —— 用于参数会被整体持久化/合并的写通道。
   * 规格是纯数据（不含函数），可被 buildContractArg / MCP 的 JSON Schema 派生安全消费。
   */
  shape: (def) => ({
    k: 'shape',
    fields: (def && def.fields) || {},
    required: (def && def.required) || [],
  }),
  any:   () => ({ k: 'any' }),
};

// 便捷构造：dir 键（invoke/send/receive）的值为可见该方向的窗口清单
const MAIN = ['main'];
const BOTH = ['main', 'secondary'];

// 传输层信封标记键：register.js 把 handler 返回值包成
// { [ENVELOPE_KEY]: 1, ok, data | error }，preload 解包还原后再交给渲染层。
// 渲染层永远见不到信封；sandbox preload 不能 require 应用文件，
// 故实际键值经 buildContractArg 的 envKey 字段注入，这里是唯一声明处。
const ENVELOPE_KEY = '__ipcEnv';

/** 全部通道契约：通道名 → { 方向窗口清单, 可选参数规格 }。 @type {Record<string, ChannelEntry>} */
const CHANNELS = {
  // ── 搜索 / 歌词 / 推荐（invoke） ──────────────────
  'search-music':   { invoke: MAIN, args: [['keyword', t.str(200)], ['source', t.str(32)], ['page', t.int(1, 1000)]] },
  'search-singer':  { invoke: MAIN, args: [['keyword', t.str(200)], ['source', t.str(32)], ['page', t.int(1, 1000)]] },
  'search-album':   { invoke: MAIN, args: [['keyword', t.str(200)], ['source', t.str(32)], ['page', t.int(1, 1000)]] },
  // platform：歌手所属平台。纯数字 mid 在网易云和酷狗之间撞号，不带平台会取到别家同号歌手。
  'get-singer-songs':  { invoke: MAIN, args: [['singerMid', t.str(64)], ['limit', t.int(30, 200)], ['platform', t.str(32)]] },
  'get-singer-albums': { invoke: MAIN, args: [['singerMid', t.str(64)], ['source', t.str(32)], ['pageNo', t.int(1, 1000)], ['pageSize', t.int(20, 100)]] },
  'get-album-songs':   { invoke: MAIN, args: [['platform', t.str(32)], ['albumMid', t.str(64)], ['limit', t.int(999, 1000)]] },
  'get-playlist-songs':{ invoke: MAIN, args: [['platform', t.str(32)], ['id', t.str(128)], ['limit', t.int(200, 2000)]] },
  'get-song-by-link':  { invoke: MAIN, args: [['text', t.str(2000)]] },
  'get-lyrics':     { invoke: MAIN, args: [['id', t.any()], ['source', t.str(32)], ['title', t.str(200)], ['artist', t.str(200)]] },
  'get-home-section':         { invoke: MAIN, args: [['section', t.str(64)]] },
  'get-home-recommendations': { invoke: MAIN },
  // 心动模式：队列播完时按「当前歌 + 红心」生成续播候选（只读，不写队列）
  'generate-heartbeat': {
    invoke: MAIN,
    args: [['opts', t.shape({
      fields: {
        currentSong: t.shape({
          fields: {
            id: t.any(), title: t.str(500), artist: t.str(500), album: t.str(500), source: t.str(32),
          },
          required: [],
        }),
        exclude: t.arr(500),
        limit: t.int(30, 60),
      },
      required: [],
    })]],
  },
  'get-platforms':  { invoke: MAIN },
  'get-source-health': { invoke: MAIN },
  'probe-sources':  { invoke: MAIN },
  // 统一后台任务（job / 进度 / 取消）：start 立即返回 jobId，进度与终态走推送事件
  'job-start':      { invoke: MAIN, args: [['kind', t.str(32)], ['params', t.obj()]] },
  'job-cancel':     { invoke: MAIN, args: [['jobId', t.str(64)]] },
  // 音源插件体系：内置源清单 + 用户导入音源（脚本经静态分析与沙箱执行后才注册）
  'source-plugins-list':         { invoke: MAIN },
  'source-plugins-pick-file':    { invoke: MAIN },
  'source-plugins-import':       { invoke: MAIN, args: [['script', t.str(200000)]] },
  'source-plugins-remove':       { invoke: MAIN, args: [['id', t.str(64)]] },
  'source-plugins-set-enabled':  { invoke: MAIN, args: [['id', t.str(64)], ['enabled', t.bool()]] },
  'source-plugins-catalog-list':    { invoke: MAIN },
  'source-plugins-catalog-install': { invoke: MAIN, args: [['id', t.str(64)]] },
  'source-plugins-set-proxy-search': { invoke: MAIN, args: [['enabled', t.bool()]] },

  // ── 下载（invoke） ────────────────────────────────
  // id/source 的最终合法性判定仍留在 handler（safeId/safeToken，错误文案是产品约定）
  // id/source 跨平台可能是 string/number，故保持 t.any()；最终合法性由 handler 判。
  'get-download-url':       { invoke: MAIN, args: [['id', t.any()], ['source', t.any()], ['quality', t.enum(['lossless', 'hq', 'standard'], 'standard')]] },
  'get-download-url-smart': { invoke: MAIN, args: [['song', t.any()], ['quality', t.str(16)], ['options', t.shape({ fields: { allowToggleSource: t.bool(), isRefresh: t.bool(), avoidSource: t.str(32), useAltMemory: t.bool() }, required: [] })]] },
  'add-to-queue':           { invoke: MAIN, args: [['song', t.shape({ fields: { id: t.any(), source: t.str(32), title: t.str(500), artist: t.str(500), album: t.str(500), cover: t.str(4000), duration: t.int(0, 86400000), quality: t.str(16), saveDir: t.str(1024), forceRedownload: t.bool(), numId: t.any(), albumMid: t.str(64), filePath: t.str(1024), url: t.str(4000) }, required: [] })]] },
  'cancel-download':        { invoke: MAIN, args: [['taskId', t.any()]] },
  'retry-download':         { invoke: MAIN, args: [['taskId', t.any()]] },
  'remove-queue-item':      { invoke: MAIN, args: [['taskId', t.any()]] },
  'reorder-queue-item':     { invoke: MAIN, args: [['taskId', t.str(64)], ['action', t.enum(['up', 'down', 'top'])]] },
  'set-queue-paused':       { invoke: MAIN, args: [['paused', t.bool()]] },
  'clear-finished-queue':   { invoke: MAIN },
  'clear-all-queue':        { invoke: MAIN },
  'add-playlist-to-queue':  { invoke: MAIN, args: [['payload', t.shape({ fields: { songs: t.arr(5000) }, required: [] })]] },
  'export-playlist':        { invoke: MAIN, args: [['params', t.shape({ fields: { songs: t.arr(10000), format: t.enum(['m3u', 'pls'], 'm3u'), name: t.str(200) }, required: [] })]] },
  'system-power':           { invoke: MAIN, args: [['action', t.enum(['shutdown', 'sleep', 'quit'], 'quit')]] },
  'probe-audio':            { invoke: MAIN, args: [['filePath', t.str(1000)]] },
  // D-35：refresh 是同源重取标识（可选）。主进程据此在 403 时重新取流；
  // 这里的 source 必须是**实际出流的源**，不由渲染层决定重取走哪个源。
  'proxy-play':             { invoke: MAIN, args: [['url', t.str(4000)], ['referer', t.str(4000)], ['refresh', t.shape({ fields: {}, required: [] })]] },
  'get-download-templates': { invoke: MAIN },
  // template 会被整体持久化、并 merge 进既有记录，故用字段级 shape 收口：
  // 出现白名单外字段 / 字段类型不符 → 进 handler 前就拒绝（其余 obj 通道语义不变）。
  // required 留空：缺 name/path 仍由 handler 回产品文案（{success:false,error}），
  // 避免把「名称和路径不能为空」这句用户可见提示换成参数校验错误。
  'save-download-template': { invoke: MAIN, args: [['template', t.shape({
    fields: {
      id: t.str(64),
      name: t.str(200),
      path: t.str(2000),
      subpath: t.str(2000),
    },
  })]] },
  'delete-download-template': { invoke: MAIN, args: [['templateId', t.str(64)]] },
  'set-active-template':    { invoke: MAIN, args: [['templateId', t.str(64)]] },
  'preview-naming-template':{ invoke: MAIN, args: [['template', t.any()]] },

  // ── Cookie / 登录（invoke） ───────────────────────
  'get-cookies':        { invoke: MAIN },
  'save-cookie':        { invoke: MAIN, args: [['platform', t.str(32)], ['cookie', t.str(65536)]] },
  'clear-cookie':       { invoke: MAIN, args: [['platform', t.str(32)]] },
  'verify-cookie':      { invoke: MAIN, args: [['platform', t.str(32)], ['cookie', t.str(65536)]] },
  'open-login-window':  { invoke: MAIN, args: [['platform', t.str(32)]] },

  // ── 本地音乐库（invoke） ──────────────────────────
  // 路径参数的目录沙箱（approvedDirs）留在 handler，这里只钳形状
  'scan-local-library':   { invoke: MAIN, args: [['dirPath', t.str(1024)]] },
  'load-library-index':   { invoke: MAIN },
  'read-local-metadata':  { invoke: MAIN, args: [['filePath', t.str(1024)]] },
  'read-local-lrc':       { invoke: MAIN, args: [['filePath', t.str(1024)]] },
  'write-local-lrc':      { invoke: MAIN, args: [['filePath', t.str(1024)], ['lrc', t.str(2000000)]] },
  'update-id3-tags':      { invoke: MAIN, args: [['filePath', t.str(1024)], ['tags', t.shape({ fields: { title: t.str(500), artist: t.str(500), album: t.str(500), year: t.any(), genre: t.str(200) }, required: [] })]] },
  'update-id3-cover':     { invoke: MAIN, args: [['filePath', t.str(1024)], ['imageBase64', t.str(25000000)]] },
  'fetch-online-cover':   { invoke: MAIN, args: [['title', t.str(200)], ['artist', t.str(200)]] },
  'batch-fetch-lyrics':   { invoke: MAIN, args: [['songs', t.arr(5000)]] },
  'check-local-exists':   { invoke: MAIN, args: [['payload', t.shape({ fields: { saveDir: t.str(1024), items: t.arr(10000) }, required: [] })]] },
  'delete-file':          { invoke: MAIN, args: [['filePath', t.str(1024)]] },
  'rename-file':          { invoke: MAIN, args: [['oldPath', t.str(1024)], ['newPath', t.str(1024)]] },
  'find-content-duplicates': { invoke: MAIN, args: [['dirPath', t.str(1024)]] },
  // 文件关联 / 拖拽导入：只读解析音频元数据并交给渲染层进队列，不开放目录写权限
  'import-audio-files': { invoke: MAIN, args: [['paths', t.arr(200)]] },
  // 渲染层启动时认领冷启动/运行中积压的「用揽乐打开」文件路径
  'drain-opened-files': { invoke: MAIN },

  // ── 文件 / 目录 / 系统（invoke） ──────────────────
  'select-dir':       { invoke: MAIN },
  'get-default-dir':  { invoke: MAIN },
  'open-folder':      { invoke: MAIN, args: [['folder', t.str(1024)]] },
  'open-external':    { invoke: MAIN, args: [['url', t.str(4000)]] },
  'get-cache-size':   { invoke: MAIN },
  'clear-play-cache': { invoke: MAIN },

  // ── 设置 / 偏好（invoke） ─────────────────────────
  'get-pref':            { invoke: MAIN, args: [['key', t.str(64)]] },
  'set-pref':            { invoke: MAIN, args: [['key', t.str(64)], ['value', t.any()]] },
  'get-search-history':  { invoke: MAIN },
  'set-search-history':  { invoke: MAIN, args: [['history', t.arr(1000)]] },
  'get-version':         { invoke: MAIN },

  // ── 听歌记录（Last.fm / ListenBrainz，主进程出网） ─────
  'scrobble-status':                 { invoke: MAIN },
  'scrobble-save':                   { invoke: MAIN, args: [['cfg', t.shape({ fields: { lastfmEnabled: t.bool(), listenbrainzEnabled: t.bool(), lastfmApiKey: t.str(200), lastfmApiSecret: t.str(200) }, required: [] })]] },
  'scrobble-lastfm-auth-start':      { invoke: MAIN },
  'scrobble-lastfm-auth-finish':     { invoke: MAIN },
  'scrobble-lastfm-disconnect':      { invoke: MAIN },
  'scrobble-listenbrainz-connect':   { invoke: MAIN, args: [['token', t.str(400)]] },
  'scrobble-listenbrainz-disconnect':{ invoke: MAIN },
  'scrobble-track':                  { invoke: MAIN, args: [['event', t.shape({ fields: { type: t.enum(['playing_now', 'scrobble'], 'playing_now'), title: t.str(500), artist: t.str(500), album: t.str(500), albumArtist: t.str(500), duration: t.int(0, 86400), timestamp: t.int(0, 9999999999) }, required: ['type', 'title', 'artist'] })]] },

  // ── 播放队列持久化（invoke，注册在 main/index.js） ─
  'save-play-queue': { invoke: MAIN, args: [['data', t.any()]] },
  'load-play-queue': { invoke: MAIN },

  // ── 历史（invoke） ────────────────────────────────
  'query-history': { invoke: MAIN, args: [['opts', t.shape({ fields: { markMissing: t.bool(), limit: t.int(1, 10000), offset: t.int(0, 100000), keyword: t.str(200) }, required: [] })]] },
  'history-stats': { invoke: MAIN },
  'clear-history': { invoke: MAIN },
  'remove-history': { invoke: MAIN, args: [['entries', t.arr(1000)]] },

  // ── 用户歌单（invoke） ────────────────────────────
  'get-user-playlists':        { invoke: MAIN },
  'save-user-playlist':        { invoke: MAIN, args: [['playlist', t.obj()]] },
  'delete-user-playlist':      { invoke: MAIN, args: [['playlistId', t.str(64)]] },
  'add-to-user-playlist':      { invoke: MAIN, args: [['playlistId', t.str(64)], ['song', t.any()]] },
  'remove-from-user-playlist': { invoke: MAIN, args: [['playlistId', t.str(64)], ['songId', t.any()], ['source', t.str(32)]] },
  // songs 用 t.any()：批量移动不能截断选择（t.arr 会静默 slice），由 handler/domain 校验数组形状
  'move-to-user-playlist':     { invoke: MAIN, args: [['sourceId', t.str(64)], ['targetId', t.str(64)], ['songs', t.any()]] },
  'toggle-favorite':           { invoke: MAIN, args: [['source', t.str(32)], ['songId', t.any()], ['song', t.any()]] },

  // 3-B 跨源聚合：合并多份来源的曲目并标记跨源同曲（只读聚合层，不新增/修改数据）
  'aggregate-cross-source':   { invoke: MAIN, args: [['opts', t.shape({ fields: {}, required: [] })]] },

  // 3-A 电台：取刚播完那首的同歌手候选曲目（只读，无副作用）

  // ── 云同步 / 更新（invoke） ───────────────────────
  'export-all-data':    { invoke: MAIN },
  'export-diagnostics': { invoke: MAIN },
  'import-all-data':    { invoke: MAIN },
  'cloud-sync-config-get': { invoke: MAIN },
  'cloud-sync-config-set': { invoke: MAIN, args: [['cfg', t.shape({ fields: { url: t.str(2048), user: t.str(512), pass: t.str(1024), allowInsecure: t.bool() }, required: [] })]] },
  'cloud-sync-now':     { invoke: MAIN },

  // ── MCP 本地服务（invoke）─────────────────────────
  'mcp-status':     { invoke: MAIN },
  'mcp-set-config': { invoke: MAIN, args: [['cfg', t.shape({ fields: { enabled: t.bool(), port: t.int(0, 65535), rotateToken: t.bool() }, required: [] })]] },
  'mcp-audit':      { invoke: MAIN, args: [['opts', t.shape({ fields: { limit: t.int(50, 1000) }, required: [] })]] },
  'mcp-audit-clear': { invoke: MAIN },
  'mcp-connect-snippet': { invoke: MAIN },

  'check-for-update':   { invoke: MAIN },
  'download-update':    { invoke: MAIN },
  'restart-and-install':{ invoke: MAIN },
  // Beta 更新通道（FR-C3）：读/写「参与测试版（beta）更新」开关，主进程据此落定
  // autoUpdater.allowPrerelease；allowDowngrade 恒 false（切回稳定不自动降级）。
  'get-update-channel':  { invoke: MAIN },
  'set-update-channel':  { invoke: MAIN, args: [['beta', t.bool()]] },

  // ── 渲染层 → 主进程（send 单向） ──────────────────
  'window-minimize': { send: MAIN },
  'window-maximize': { send: MAIN },
  'window-close':    { send: MAIN },
  // 渲染层未捕获错误（Vue errorHandler / window error / unhandledrejection）：
  // 主进程落日志，渲染层崩溃不再无痕。字段是白名单，超长内容已在渲染层截断。
  'renderer-error': { send: MAIN, args: [['report', t.shape({
    fields: {
      kind: t.enum(['vue', 'error', 'unhandledrejection'], 'vue'),
      message: t.str(2000),
      stack: t.str(4000),
      info: t.str(500),
      source: t.str(500),
      line: t.int(0, 1000000),
      col: t.int(0, 1000000),
    },
    required: ['kind', 'message'],
  })]] },
  'open-mini-player':      { send: MAIN },
  'mini-player-update':    { send: MAIN, receive: BOTH, args: [['data', t.any()]] },
  // lyric：原来的桌面歌词条。stage：同一扇窗铺成舞台。off：关掉。没有壁纸模式。
  'open-desktop-lyric':    { send: MAIN, args: [['mode', t.enum(['lyric', 'stage', 'off'], 'lyric')]] },
  'desktop-lyric-update':  { send: MAIN, args: [['data', t.any()]] },
  'desktop-lyric-close':   { send: BOTH },
  'desktop-lyric-lock':    { send: BOTH, args: [['locked', t.bool()]] },
  'desktop-lyric-set-ignore-mouse': { send: BOTH, args: [['ignore', t.bool()]] },
  // 只给桌面歌词窗。true 打开舞台关闭钮的点击孔；其它值回到穿透并继续转发移动。
  'desktop-stage-hit': { send: ['secondary'], args: [['open', t.bool()]] },
  // 桌面歌词窗 A-/A+：主进程把方向转给主窗口渲染层，由它统一写 lyricFontScale 偏好
  'desktop-lyric-font-step': { send: BOTH, receive: MAIN, args: [['dir', t.enum(['up', 'down'], 'up')]] },
  'tray-update-play-state': { send: MAIN, args: [['state', t.any()]] },
  'set-global-shortcuts':   { send: MAIN, args: [['enabled', t.bool()]] },
  'mini-next':       { send: BOTH, receive: MAIN },
  'mini-prev':       { send: BOTH, receive: MAIN },
  'mini-toggle-play':{ send: BOTH, receive: MAIN },
  'mini-close':      { send: BOTH },

  // ── 主进程 → 渲染层（receive 事件） ───────────────
  'queue-updated':         { receive: MAIN },
  'queue-paused-changed':  { receive: MAIN },
  'clipboard-link':        { receive: MAIN },
  'download-progress':     { receive: MAIN },
  'download-error':        { receive: MAIN },
  'job-progress':          { receive: MAIN },
  'job-finished':          { receive: MAIN },
  'play-queue-restored':   { receive: MAIN },
  'local-lrc-fetched':     { receive: MAIN },
  'local-library-changed': { receive: MAIN },
  'open-audio-files':      { receive: MAIN },
  'sync-mini-player':      { receive: MAIN },
  'sync-desktop-lyric':    { receive: MAIN },
  'desktop-lyric-data':    { receive: ['secondary'] },
  'focus-search':          { receive: MAIN },
  'tray-toggle-play':      { receive: MAIN },
  'tray-next':             { receive: MAIN },
  'tray-prev':             { receive: MAIN },
  'update-available':          { receive: MAIN },
  'update-not-available':      { receive: MAIN },
  'update-download-progress':  { receive: MAIN },
  'update-downloaded':         { receive: MAIN },
  'update-error':              { receive: MAIN },
};

// ── 渲染层方法名（camelCase）→ 通道：主窗口 musicAPI 的生成清单 ──
/** @type {Record<string, string>} */
const METHODS = {
  // 窗口（send-only：主进程只有 ipcMain.on，走 invoke 会无人应答）
  windowClose: 'window-close',
  windowMinimize: 'window-minimize',
  windowMaximize: 'window-maximize',
  systemPower: 'system-power',
  // 渲染层错误上报（send-only）
  reportRendererError: 'renderer-error',
  // 搜索
  searchMusic: 'search-music',
  searchAlbum: 'search-album',
  searchSinger: 'search-singer',
  getSingerSongs: 'get-singer-songs',
  getSingerAlbums: 'get-singer-albums',
  getAlbumSongs: 'get-album-songs',
  getSongByLink: 'get-song-by-link',
  // 推荐
  getHomeSection: 'get-home-section',
  getHomeRecommendations: 'get-home-recommendations',
  generateHeartbeat: 'generate-heartbeat',
  getPlaylistSongs: 'get-playlist-songs',
  // 下载
  getDownloadUrl: 'get-download-url',
  getDownloadUrlSmart: 'get-download-url-smart',
  addToQueue: 'add-to-queue',
  proxyPlay: 'proxy-play',
  cancelDownload: 'cancel-download',
  retryDownload: 'retry-download',
  removeQueueItem: 'remove-queue-item',
  reorderQueueItem: 'reorder-queue-item',
  setQueuePaused: 'set-queue-paused',
  clearFinishedQueue: 'clear-finished-queue',
  clearAllQueue: 'clear-all-queue',
  addPlaylistToQueue: 'add-playlist-to-queue',
  exportPlaylist: 'export-playlist',
  getDownloadTemplates: 'get-download-templates',
  saveDownloadTemplate: 'save-download-template',
  deleteDownloadTemplate: 'delete-download-template',
  setActiveDownloadTemplate: 'set-active-template',
  previewNamingTemplate: 'preview-naming-template',
  // 歌词
  getLyrics: 'get-lyrics',
  // Cookie
  getCookies: 'get-cookies',
  saveCookie: 'save-cookie',
  clearCookie: 'clear-cookie',
  verifyCookie: 'verify-cookie',
  openLoginWindow: 'open-login-window',
  // 本地
  scanLocalLibrary: 'scan-local-library',
  loadLibraryIndex: 'load-library-index',
  readLocalMetadata: 'read-local-metadata',
  readLocalLrc: 'read-local-lrc',
  writeLocalLrc: 'write-local-lrc',
  checkLocalExists: 'check-local-exists',
  updateId3Tags: 'update-id3-tags',
  updateId3Cover: 'update-id3-cover',
  fetchOnlineCover: 'fetch-online-cover',
  batchFetchLyrics: 'batch-fetch-lyrics',
  probeAudio: 'probe-audio',
  deleteFile: 'delete-file',
  renameFile: 'rename-file',
  findContentDuplicates: 'find-content-duplicates',
  importAudioFiles: 'import-audio-files',
  drainOpenedFiles: 'drain-opened-files',
  // 文件
  selectDir: 'select-dir',
  getDefaultDir: 'get-default-dir',
  openFolder: 'open-folder',
  openExternal: 'open-external',
  // 设置
  getPref: 'get-pref',
  setPref: 'set-pref',
  getSearchHistory: 'get-search-history',
  setSearchHistory: 'set-search-history',
  // 听歌记录（Last.fm / ListenBrainz）
  scrobbleStatus: 'scrobble-status',
  scrobbleSave: 'scrobble-save',
  scrobbleLastfmAuthStart: 'scrobble-lastfm-auth-start',
  scrobbleLastfmAuthFinish: 'scrobble-lastfm-auth-finish',
  scrobbleLastfmDisconnect: 'scrobble-lastfm-disconnect',
  scrobbleListenbrainzConnect: 'scrobble-listenbrainz-connect',
  scrobbleListenbrainzDisconnect: 'scrobble-listenbrainz-disconnect',
  scrobbleTrack: 'scrobble-track',
  // 播放队列
  savePlayQueue: 'save-play-queue',
  loadPlayQueue: 'load-play-queue',
  // 历史
  queryHistory: 'query-history',
  getHistoryStats: 'history-stats',
  clearHistory: 'clear-history',
  removeHistory: 'remove-history',
  // 缓存
  getCacheSize: 'get-cache-size',
  clearPlayCache: 'clear-play-cache',
  // 播放
  getVersion: 'get-version',
  // 用户歌单
  getUserPlaylists: 'get-user-playlists',
  saveUserPlaylist: 'save-user-playlist',
  deleteUserPlaylist: 'delete-user-playlist',
  addToUserPlaylist: 'add-to-user-playlist',
  removeFromUserPlaylist: 'remove-from-user-playlist',
  moveToUserPlaylist: 'move-to-user-playlist',
  toggleFavorite: 'toggle-favorite',
  aggregateCrossSource: 'aggregate-cross-source',
  // 云
  exportAllData: 'export-all-data',
  exportDiagnostics: 'export-diagnostics',
  importAllData: 'import-all-data',
  cloudSyncConfigGet: 'cloud-sync-config-get',
  cloudSyncConfigSet: 'cloud-sync-config-set',
  cloudSyncNow: 'cloud-sync-now',
  // 更新
  checkForUpdate: 'check-for-update',
  downloadUpdate: 'download-update',
  restartAndInstall: 'restart-and-install',
  getUpdateChannel: 'get-update-channel',
  setUpdateChannel: 'set-update-channel',
  // mini / 歌词 / 托盘
  openMiniPlayer: 'open-mini-player',
  syncMiniPlayer: 'mini-player-update',
  openDesktopLyric: 'open-desktop-lyric',
  syncDesktopLyric: 'desktop-lyric-update',
  trayUpdatePlayState: 'tray-update-play-state',
  setGlobalShortcuts: 'set-global-shortcuts',
  getSourceHealth: 'get-source-health',
  probeSources: 'probe-sources',
  // 统一后台任务
  startJob: 'job-start',
  cancelJob: 'job-cancel',
  getPlatforms: 'get-platforms',
  sourcePluginsList: 'source-plugins-list',
  sourcePluginsPickFile: 'source-plugins-pick-file',
  sourcePluginsImport: 'source-plugins-import',
  sourcePluginsRemove: 'source-plugins-remove',
  sourcePluginsSetEnabled: 'source-plugins-set-enabled',
  sourcePluginsCatalogList: 'source-plugins-catalog-list',
  sourcePluginsCatalogInstall: 'source-plugins-catalog-install',
  sourcePluginsSetProxySearch: 'source-plugins-set-proxy-search',
};

// ── 主窗口订阅事件：方法名 → receive 通道 ────────────────────
/** @type {Record<string, string>} */
const EVENTS = {
  onQueueUpdated: 'queue-updated',
  onQueuePausedChanged: 'queue-paused-changed',
  onClipboardLink: 'clipboard-link',
  onDownloadProgress: 'download-progress',
  onDownloadError: 'download-error',
  onJobProgress: 'job-progress',
  onJobFinished: 'job-finished',
  onPlayQueueRestored: 'play-queue-restored',
  onLocalLrcFetched: 'local-lrc-fetched',
  onLocalLibraryChanged: 'local-library-changed',
  onOpenAudioFiles: 'open-audio-files',
  onSyncMiniPlayer: 'sync-mini-player',
  onSyncDesktopLyric: 'sync-desktop-lyric',
  onDesktopLyricFontStep: 'desktop-lyric-font-step',
  onMiniNext: 'mini-next',
  onMiniPrev: 'mini-prev',
  onMiniTogglePlay: 'mini-toggle-play',
  onTrayNext: 'tray-next',
  onTrayPrev: 'tray-prev',
  onTrayTogglePlay: 'tray-toggle-play',
};

// ── 校验 ─────────────────────────────────────────────────────

/**
 * shape 字段的类型判定：**只判不转**。
 *
 * 与 coerceVal 的 str 不同（那边把数字 String 化是历史口径），shape 的字段会被
 * 原样落库，静默改成 "42" 比明确拒绝更难解释；因此类型不符就是拒绝。
 * @param {ParamSpec} spec 字段规格
 * @param {*} v 字段值（已排除 undefined）
 * @returns {boolean}
 */
function shapeFieldMatches(spec, v) {
  switch (spec.k) {
    case 'any': return true;
    case 'str': return typeof v === 'string';
    case 'int': return typeof v === 'number' && Number.isFinite(v);
    case 'bool': return typeof v === 'boolean';
    case 'enum': return typeof v === 'string' && spec.values.includes(v);
    case 'obj': return v !== null && typeof v === 'object' && !Array.isArray(v);
    case 'arr': return Array.isArray(v);
    // 嵌套 shape：递归校验，非法时 coerceShape 返回新的错误对象，合法时原样返回
    case 'shape': return coerceShape(spec, v) === v;
    default: return false;
  }
}

/**
 * 按 shape 规格校验对象：白名单外字段、字段类型不符、必填缺失都算形状非法。
 * @param {{ fields?: Record<string, ParamSpec>, required?: string[] }} spec
 * @param {*} v 原始值
 * @returns {*} 合法时原样返回（不复制、不改写）；非法时返回 { __err }
 */
function coerceShape(spec, v) {
  if (v === undefined || v === null) return undefined;
  if (typeof v !== 'object' || Array.isArray(v)) return { __err: '应为对象' };
  const fields = spec.fields || {};
  // 空 fields 表示「开放对象」：等价于 t.obj()，只判「是不是对象」，不拒绝未知字段。
  // 用于「对象整体落库/合并」的写通道参数（如 mcp-set-config 的 cfg 那种自由形状）。
  const open = Object.keys(fields).length === 0;
  for (const key of Object.keys(v)) {
    if (!open && !Object.prototype.hasOwnProperty.call(fields, key)) {
      return { __err: `未知字段 ${key}` };
    }
    const val = v[key];
    if (val === undefined) continue;   // 视为未提供，交给 handler 的既有判空
    const fieldSpec = fields[key];
    if (fieldSpec && !shapeFieldMatches(fieldSpec, val)) {
      return { __err: `字段 ${key} 类型不符` };
    }
  }
  for (const key of spec.required || []) {
    if (v[key] === undefined || v[key] === null) {
      return { __err: `缺少必填字段 ${key}` };
    }
  }
  return v;
}

/**
 * 按参数规格钳制单个值（只做形状校验，不改变合法值语义）。
 * @param {ParamSpec} spec 参数规格
 * @param {*} v 原始值
 * @returns {*} 钳制后的值；形状非法时返回 { __err: string } 标记对象
 */
function coerceVal(spec, v) {
  switch (spec.k) {
    case 'any':  return v;
    case 'str': {
      if (v === undefined || v === null) return undefined;
      if (typeof v === 'object' || typeof v === 'function') return { __err: '应为字符串' };
      return String(v).slice(0, spec.max);
    }
    case 'int': {
      if (v === undefined || v === null || v === '') return spec.def;
      const n = parseInt(v, 10);
      return Number.isFinite(n) && n > 0 ? Math.min(n, spec.max) : spec.def;
    }
    case 'bool': return v === true;
    case 'enum': {
      if (v === undefined || v === null) return spec.def;
      return spec.values.includes(v) ? v : spec.def;
    }
    case 'obj': {
      if (v === undefined || v === null) return undefined;
      if (typeof v !== 'object' || Array.isArray(v)) return { __err: '应为对象' };
      return v;
    }
    case 'arr': {
      if (v === undefined || v === null) return undefined;
      if (!Array.isArray(v)) return { __err: '应为数组' };
      return v.length > spec.max ? v.slice(0, spec.max) : v;
    }
    case 'shape': return coerceShape(spec, v);
    default: return { __err: '未知参数规格' };
  }
}

/**
 * 把 ipcMain 收到的 rest 参数规整为契约声明的位置参数数组。
 * 兼容三种调用形态：位置参数（现状主流）、单数组、单对象（按声明的参数名取键）。
 * 返回 { ok, args } 或 { ok:false, error }。
 * @param {string} channel 通道名
 * @param {any[]} raw ipcMain 收到的 rest 参数
 * @returns {NormalizeResult}
 */
function normalizeArgs(channel, raw) {
  const entry = CHANNELS[channel];
  const specs = entry && entry.args;
  if (!specs) return { ok: true, args: raw };

  let list = raw;
  if (raw.length === 1 && Array.isArray(raw[0]) && raw[0].length && specs[0][1].k !== 'arr') {
    list = raw[0]; // 单数组形态：invoke('ch', [a, b])
  } else if (raw.length === 1 && raw[0] && typeof raw[0] === 'object' && !Array.isArray(raw[0])
             && specs.length > 1 && specs.some(([name]) => Object.prototype.hasOwnProperty.call(raw[0], name))) {
    list = specs.map(([name]) => raw[0][name]); // 单对象形态：invoke('ch', { a, b })
  }

  const out = [];
  for (let i = 0; i < specs.length; i++) {
    const [name, spec] = specs[i];
    const v = coerceVal(spec, list[i]);
    if (v && typeof v === 'object' && v.__err) {
      return { ok: false, error: `IPC 参数非法 [${channel}] ${name}: ${v.__err}` };
    }
    out.push(v);
  }
  return { ok: true, args: out };
}

// ── 供 preload 派生白名单 ────────────────────────────────────

/**
 * 取某个窗口在某方向（invoke/send/receive）上的通道白名单。
 * @param {string} win 窗口名（'main' / 'secondary'）
 * @param {'invoke'|'send'|'receive'} dir 方向
 * @returns {Set<string>} 该方向的通道名集合
 */
function channelsFor(win, dir) {
  const set = new Set();
  for (const [name, e] of Object.entries(CHANNELS)) {
    if (e[dir] && e[dir].includes(win)) set.add(name);
  }
  return set;
}

/**
 * 序列化某个窗口的契约清单，经 webPreferences.additionalArguments 注入，
 * preload 从 process.argv 解析 —— sandbox preload 运行时不能 require 应用
 * 相对路径（Vite 也不内联 CJS require），这是保持单一事实源的传递方式。
 * @param {string} win 窗口名（'main' / 'secondary'）
 * @returns {string} 形如 `--ipc-contract=<json>` 的启动参数
 */
function buildContractArg(win) {
  const invoke = [...channelsFor(win, 'invoke')];
  const send = [...channelsFor(win, 'send')];
  const receive = [...channelsFor(win, 'receive')];
  /** @type {ContractPayload} */
  const payload = { v: 1, win, invoke, send, receive, envKey: ENVELOPE_KEY, methods: {}, events: {} };
  if (win === 'main') {
    payload.methods = METHODS;
    payload.events = EVENTS;
  }
  return `--ipc-contract=${JSON.stringify(payload)}`;
}

module.exports = { t, CHANNELS, METHODS, EVENTS, normalizeArgs, coerceVal, channelsFor, buildContractArg, ENVELOPE_KEY };
