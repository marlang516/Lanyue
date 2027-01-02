/**
 * 取流解析服务（ResolveTrackService）
 *
 * 架构定位（见 docs/REFACTOR_PLAN_2026-09-17.md 阶段 1 / Sprint B）：
 *   本服务回答一个业务问题：**「给定一首歌，怎么拿到能播/能下的 URL」**。
 *   它是「换源机制」的唯一实现处 —— 在此之前，这段策略混在 api/index.js 里，
 *   与搜索、歌词、链接识别等无关逻辑挤在同一个文件，且难以单测
 *   （依赖真实的 gateway / 匹配器 / 健康度三个模块的模块级单例）。
 *
 * 职责边界（明确划清，避免又变成一个万能类）：
 *   ✅ 负责：本源取流 → 判定是否值得换源 → 跨源找候选 → 逐个尝试 → 记账健康度
 *   ❌ 不负责：下载落盘、队列管理、ID3、进度推送（属 main/ 下载链路）
 *   ❌ 不负责：搜索接口本身（通过注入的 searchFn 调用，本服务不管平台协议）
 *   ❌ 不负责：候选怎么匹配（通过注入的 findCandidates 调用 matchMusic 纯逻辑）
 *
 * 依赖注入（四个依赖全部显式传入，无处藏单例）：
 *   - getUrl(id, source, quality)      取单曲直链（生产实现 = gateway.getUrl）
 *   - searchFn(platformId, keyword)    跨源搜索（生产实现 = gateway.search 适配）
 *   - hasCookie(platformId)            是否已配置该平台 Cookie（影响付费候选排序）
 *   - findCandidates(deps, song)       跨源同曲候选匹配（生产实现 = matchMusic）
 *   - sourceHealth                     { recordResult, rankByHealth }（可注入桩）
 *   - probeUrl(url, result)            候选直链可播性预检（生产实现 = request.testAudioLink）。
 *       可选；只作用于换源候选（happy path 零新增延迟），判定见 isDecisivelyDeadProbe。
 *
 * 为什么用注入而不是直接 require：
 *   1. 可测 —— 单测用桩就能覆盖「本源失败→换源成功／全失败／记忆命中」全部分支，
 *      不触网、不加载 8 个平台；
 *   2. 无环 —— 本模块不 require gateway / matchMusic，避免再造一处循环依赖；
 *   3. 可换 —— 将来取流策略变化（如加缓存层）只需换注入实现。
 */

const logger = require('../../utils/logger');
const { ERROR_CODES, fail } = require('../../shared/errors');
const { normalizeSong, normalizeTrackResult, isTrackSuccess } = require('../../shared/dto');
const { shouldFallbackByCode, FALLBACK_CODES } = require('./fallbackCodes');
const { normalizeDisabledPlatforms, filterDisabledCandidates } = require('./fallbackPolicy');

/**
 * @typedef {Object} ResolveOptions
 * @property {boolean} [allowToggleSource]
 * @property {(event: {type: 'toggled', from: string|undefined, to: string|undefined, matchedSong?: unknown}) => void} [onToggleSource]
 * @property {string} [avoidSource]
 * @property {boolean} [useAltMemory]
 * @property {boolean} [isRefresh]
 */

/**
 * @typedef {{id?: string|number, source?: string}} CandidateSong
 */

/**
 * @typedef {Object} ResolveDeps
 * @property {(id: string, source: string, quality?: string) => Promise<import('../../shared/dto').TrackResult>} getUrl
 * @property {(platformId: string, keyword: string, page?: number) => Promise<unknown[]>} searchFn
 * @property {(platformId: string) => boolean} [hasCookie]
 * @property {(deps: {searchFn: (platformId: string, keyword: string) => Promise<unknown[]>, hasCookie: (platformId: string) => boolean}, song: import('../../shared/dto').Song) => Promise<CandidateSong[]>} findCandidates
 * @property {(song: import('../../shared/dto').Song, quality?: string) => Promise<{url: string, ext?: string, lxSource?: string, lxId?: string}|null>} [resolveLxUrl]
 * @property {{recordResult: (s: string, ok: boolean) => void, rankByHealth: (a: Array<{source?: string}>) => Array<{source?: string}>}} sourceHealth
 * @property {(url: string, result: import('../../shared/dto').TrackResult) => Promise<{ok?: boolean, status?: number|null, reason?: string}|null>} [probeUrl]
 * @property {() => unknown} [getDisabledPlatforms]
 * @property {() => boolean} [fallbackEnabled]
 * @property {(song: import('../../shared/dto').Song) => Promise<{filePath: string, title?: unknown, artist?: unknown, duration?: number, ext?: string}|null>} [findLocalMatch]
 * @property {number} [switchDeadlineMs]
 * @property {number} [resolveDeadlineMs]
 * @property {number} [previewClipTtlMs]
 * @property {() => number} [now]
 */

/** CDN 签名过期类 HTTP 错误：无 code 但也值得换源（直链临时失效，换源常能拿到新链） */
const FALLBACK_HTTP_RE = /HTTP\s*(403|404|410)/i;

/**
 * 值得跨源换源的 HTTP 状态（403 签名过期 / 404·410 资源不存在）。
 *
 * 2026-10-13：这条出口此前**实际是死的**。`src/api/request.js` 只把 5xx/429
 * 包成错误 reject，403 是 resolve 掉的；平台插件拿到 body 后多半只返回一句笼统
 * 中文文案，于是既没有 code、也没有 "HTTP 403" 文本 → 下面那条文本正则永远
 * 不命中 —— 一个专门为「CDN 签名过期就换源」预留的出口，就这么白挂了。
 *
 * 现在：平台若在返回值里透出 `status`（gateway 已统一挂 category），换源就能
 * 认出这条链只是过期了。**没有 status 时行为与从前完全一致**，所以对尚未接入
 * status 的平台是零回归。
 */
const { FALLBACK_HTTP_STATUSES } = require('./streamFailure');
const { fileUrlFromPath } = require('../../shared/fileUrl.mjs');

/**
 * 判定一次失败的取流结果是否值得跨源重试。
 *
 * 抽成导出的纯函数是刻意的：这是换源机制的**核心决策**，
 * 也是历史上最容易改错的地方（多换一次白费请求 / 少换一次用户听不了）。
 * 让它可被单独断言，比埋在长函数里安全。
 *
 * @param {import('../../shared/dto').TrackResult} result
 * @returns {boolean}
 */
function shouldFallbackToOtherSource(result) {
  if (isTrackSuccess(result)) return false;
  // 优先使用新模块的判定（白名单集中管理）
  if (shouldFallbackByCode(result && result.code)) return true;
  // 结构化状态优先于文本匹配：平台透出 status 时不必再猜文案里有没有那个数字
  const st = Number(result && result.status);
  if (Number.isFinite(st) && FALLBACK_HTTP_STATUSES.has(st)) return true;
  // 无 code 的失败（如 HTTP 403/404/410 CDN 签名过期）也换源重试
  if (result && FALLBACK_HTTP_RE.test(String(result.error || ''))) return true;
  // 未知数据源（B 站 id 传错等）不换——歌本身可能不存在
  return false;
}

/**
 * 探测结果是否构成**决定性死链证据**。
 *
 * 宁可漏判不可误杀：只有两类证据值得否决一条候选链 ——
 *   1. reason=not-audio：200 但返回 text/*（酷我 antiserver 的 "refuse request!" 形态），
 *      这条 URL 永远不会是音频；
 *   2. HTTP 404/410：资源明确不存在/已移除，重试同一 URL 无意义。
 * 其余失败（timeout、连接错误、5xx，甚至 403）都是**不定证据** ——
 * 可能只是探测请求缺了正确 Referer 或 CDN 抖动，播放器/下载器自己请求时
 * 未必失败，故一律保守接受（返回 false），由后续消费方的失败路径兜底。
 *
 * @param {{ok?:boolean, status?:number|null, reason?:string}|null|undefined} probe testAudioLink 形状
 * @returns {boolean}
 */
function isDecisivelyDeadProbe(probe) {
  if (!probe || typeof probe !== 'object' || probe.ok !== false) return false;
  if (probe.reason === 'not-audio') return true;
  return probe.status === 404 || probe.status === 410;
}

/**
 * 播放条点「换源」时传来的平台 id。别的形状一律当成没传。
 * @param {ResolveOptions|null|undefined} options
 * @returns {string}
 */
function avoidSourceOf(options) {
  if (!options || typeof options.avoidSource !== 'string') return '';
  const id = options.avoidSource.trim().toLowerCase();
  return /^[a-z0-9_-]{1,32}$/.test(id) ? id : '';
}

/**
 * @param {unknown} source
 * @param {string} avoid
 * @returns {boolean}
 */
function isAvoidedSource(source, avoid) {
  return !!avoid && String(source || '').trim().toLowerCase() === avoid;
}

/**
 * 试听片段判定阈值：实测长度不足声明时长的**一半**才算片段。
 *
 * 刻意宽松（而不是 0.9 之类贴近的值）：无损/变码率文件的 `br` 常常是档位哨兵
 * （网易云 lossless 请求 br=999000）而非实测平均码率，`size*8/br` 会系统性低估
 * 时长。误杀一条能听的整曲，代价远大于放过一段试听 —— 实测两类片段的比值分别是
 * 0.04（酷我占位片 11s/269s）与 0.30（汽水 60s/199s），离 0.5 都有倍数级余量。
 */
const PREVIEW_MAX_RATIO = 0.5;
/** 换源候选最多尝试数量：避免在一个明显不可用的歌曲上浪费太多时间 */
const MAX_CANDIDATE_TRIES = 3;
/**
 * 播放条一键换源的总期限。
 * 候选搜索自己有 15s，但候选取流前面的 DNS 不受 HTTP 超时约束，
 * 一条卡住的 getUrl 会让整次 resolve 永远不回来。播放条在这期间
 * 一直 loading，徽章就停在 disabled，也没有失败原因。
 */
const SWITCH_DEADLINE_MS = 10000;
/**
 * 普通取流的总期限。换源按钮用更短的 SWITCH_DEADLINE_MS；
 * 这里要盖住本源取流、15s 候选搜索和少量候选尝试，且不能短于 socket 空闲超时。
 */
const RESOLVE_DEADLINE_MS = 90000;
const SWITCH_TIMEOUT_ERROR = '暂无法获取音源，请稍后重试';
/**
 * 试听片段负缓存的有效期。
 * 酷我这类平台对没有版权的歌回一段 11 秒占位片，同一条候选每次都要完整取流
 * 一遍（实测 9–18s）才判得出来。判出过一次就记住，期间再解析同一首歌时直接跳过。
 * 只记试听片段：它来自结果元数据，是确定证据；预检判死可能只是 CDN 抖动，不记。
 */
const PREVIEW_CLIP_TTL_MS = 10 * 60 * 1000;
/** 负缓存条目上限，防止长时间运行后无限增长 */
const PREVIEW_CLIP_MAX_ENTRIES = 500;

/**
 * 合并请求时每个调用方各拿一份浅拷贝，谁改了结果都不影响别人
 * @param {import('../../shared/dto').TrackResult} r
 * @returns {import('../../shared/dto').TrackResult}
 */
function copyResult(r) {
  return (r && typeof r === 'object') ? { ...r } : r;
}

/**
 * 到期返回 fallback，不等原来的 promise。
 * 原来的请求继续在后台跑完，但调用方已经拿到失败，不会把界面挂死。
 * @template T
 * @param {Promise<T>} promise
 * @param {number} ms
 * @param {T} fallback
 * @returns {Promise<T>}
 */
function withDeadline(promise, ms, fallback) {
  /** @type {ReturnType<typeof setTimeout>|null} */
  let timer = null;
  const timeout = new Promise((resolve) => {
    timer = setTimeout(() => resolve(fallback), ms);
  });
  const guarded = Promise.resolve(promise).finally(() => {
    if (timer) clearTimeout(timer);
  });
  return Promise.race([guarded, timeout]);
}

/** 判定为片段时对外给出的理由与错误码（NO_AUDIO_STREAM 在换源白名单内） */
const PREVIEW_REJECT = Object.freeze({
  reason: '仅有试听片段（无整曲音源）',
  code: ERROR_CODES.NO_AUDIO_STREAM,
});
/** 探测判死时对外给出的理由与错误码（沿用历史上的 CDN 空响应口径） */
const DEAD_LINK_REJECT = Object.freeze({
  reason: '候选直链预检不可播',
  code: ERROR_CODES.CDN_EMPTY,
});

/**
 * 一次成功的取流结果是否其实只是**试听片段**（非整曲）。
 *
 * 只用结果自带元数据判定，零网络开销 —— 因此可以挂在本源/记忆成功路径上，
 * 不必等换源候选才校验。缺任一证据（声明时长 / 字节数 / 码率）一律放过：
 * 咪咕、5sing 的 duration 恒为 0，酷狗 / QQ / B 站的取流结果不给 size 或 br。
 *
 * @param {{size?:number, sizeBytes?:number, br?:number, bitrate?:number}} result
 * @param {number|undefined} durationMs 所请求歌曲的声明时长（毫秒）
 * @returns {boolean}
 */
function isPreviewClip(result, durationMs) {
  if (!result || typeof result !== 'object') return false;
  const declaredSec = Math.floor(Number(durationMs) / 1000);
  if (!Number.isFinite(declaredSec) || declaredSec <= 0) return false;
  const sizeBytes = Number(result.size ?? result.sizeBytes);
  const bitrate = Number(result.br ?? result.bitrate);
  if (!Number.isFinite(sizeBytes) || sizeBytes <= 0) return false;
  if (!Number.isFinite(bitrate) || bitrate <= 0) return false;
  return (sizeBytes * 8) / bitrate < declaredSec * PREVIEW_MAX_RATIO;
}

/**
 * 创建取流解析服务实例。
 *
 * @param {ResolveDeps} [deps]
 * @returns {Object} 冻结的服务实例
 */
function createResolveTrackService({
  getUrl,
  searchFn,
  hasCookie = () => false,
  findCandidates,
  resolveLxUrl,
  sourceHealth,
  probeUrl,
  getDisabledPlatforms,
  fallbackEnabled,
  findLocalMatch,
  switchDeadlineMs,
  resolveDeadlineMs,
  previewClipTtlMs,
  now,
} = /** @type {any} */ ({})) {
  if (typeof getUrl !== 'function') throw new Error('[ResolveTrack] 必须注入 getUrl');
  if (typeof findCandidates !== 'function') throw new Error('[ResolveTrack] 必须注入 findCandidates');
  if (!sourceHealth || typeof sourceHealth.recordResult !== 'function') {
    throw new Error('[ResolveTrack] 必须注入 sourceHealth.recordResult');
  }

  const rawSwitch = switchDeadlineMs;
  const explicitSwitchDeadlineMs = typeof rawSwitch === 'number' && Number.isFinite(rawSwitch) && rawSwitch >= 0
    ? rawSwitch
    : SWITCH_DEADLINE_MS;
  const rawResolve = resolveDeadlineMs;
  const explicitResolveDeadlineMs = typeof rawResolve === 'number' && Number.isFinite(rawResolve) && rawResolve >= 0
    ? rawResolve
    : RESOLVE_DEADLINE_MS;
  const rawClipTtl = previewClipTtlMs;
  const clipTtlMs = typeof rawClipTtl === 'number' && Number.isFinite(rawClipTtl) && rawClipTtl >= 0
    ? rawClipTtl
    : PREVIEW_CLIP_TTL_MS;
  const clock = typeof now === 'function' ? now : Date.now;

  /**
   * 试听片段负缓存：平台:id|音质|所请求歌的声明秒数 → 过期时刻。
   * 键里带声明时长：片段是「相对所请求那首歌」判出来的，同一条音源换一首
   * 时长不同的歌来请求，结论未必成立（例如它本来就是一首短歌）。
   */
  /** @type {Map<string, number>} */
  const _previewClips = new Map();
  /**
   * @param {string|number} id
   * @param {string|undefined} source
   * @param {string|undefined} quality
   * @param {number|undefined} declaredMs
   * @returns {string}
   */
  function clipKey(id, source, quality, declaredMs) {
    const sec = Math.floor(Number(declaredMs) / 1000);
    return `${source}:${id}|${quality || ''}|${Number.isFinite(sec) && sec > 0 ? sec : 0}`;
  }
  /**
   * @param {string} key
   * @returns {boolean}
   */
  function isKnownClip(key) {
    const exp = _previewClips.get(key);
    if (exp === undefined) return false;
    if (exp > clock()) return true;
    _previewClips.delete(key);
    return false;
  }
  /** @param {string} key */
  function rememberClip(key) {
    if (clipTtlMs <= 0) return;
    _previewClips.delete(key);
    if (_previewClips.size >= PREVIEW_CLIP_MAX_ENTRIES) {
      const t = clock();
      for (const [k, exp] of _previewClips) if (exp <= t) _previewClips.delete(k);
      // 仍然满：丢最早写入的一条（Map 保持插入序）
      if (_previewClips.size >= PREVIEW_CLIP_MAX_ENTRIES) {
        const oldest = _previewClips.keys().next().value;
        if (oldest !== undefined) _previewClips.delete(oldest);
      }
    }
    _previewClips.set(key, clock() + clipTtlMs);
  }

  /**
   * 同一首歌的并发解析合并：key → 进行中的 promise。
   * 渲染层切歌时会反复重排预取，被丢掉的预取在主进程这边照跑；
   * 不合并的话同一首歌会同时解析好几遍，互相抢网络，每一路都更慢。
   */
  /** @type {Map<string, Promise<import('../../shared/dto').TrackResult>>} */
  const _inflight = new Map();
  /**
   * @param {Partial<import('../../shared/dto').Song>|null|undefined} rawSong
   * @param {string|undefined} quality
   * @param {ResolveOptions} options
   * @returns {string}
   */
  function inflightKey(rawSong, quality, options) {
    if (!rawSong || typeof rawSong !== 'object') return '';
    // 换源回调是每个调用方自己的观察者，合并后后来者收不到事件，这种调用不合并。
    if (typeof options.onToggleSource === 'function') return '';
    const song = normalizeSong(rawSong);
    if (!song.id || !song.source) return '';
    const alt = rawSong._altSource;
    return JSON.stringify([
      song.source,
      String(song.id),
      quality || '',
      typeof options.allowToggleSource === 'boolean' ? options.allowToggleSource : null,
      typeof options.useAltMemory === 'boolean' ? options.useAltMemory : null,
      avoidSourceOf(options),
      options.isRefresh === true,
      alt && alt.source && alt.id ? `${alt.source}:${alt.id}` : '',
      Number(song.duration) || 0,
      song.title || '',
      song.artist || '',
    ]);
  }

  /** 安全记账：健康度统计失败绝不该影响取流主流程 */
  /**
   * @param {string} source
   * @param {unknown} ok
   */
  function record(source, ok) {
    try {
      sourceHealth.recordResult(source, !!ok);
    } catch (_e) { /* 统计不可用不影响取流 */ }
  }

  // 换源禁用平台清单：每次 resolve() 调用至多读一次 prefs（懒解析 + 单次缓存），
  // 本源成功的主流路径零开销；getter 抛错按「无禁用」处理，不阻断取流。
  /** @type {Set<string>|null} */
  let _disabledCache = null;
  function disabledPlatforms() {
    if (_disabledCache) return _disabledCache;
    let raw = null;
    try {
      if (typeof getDisabledPlatforms === 'function') raw = getDisabledPlatforms();
    } catch (_e) { /* 偏好不可读按未配置处理 */ }
    _disabledCache = normalizeDisabledPlatforms(raw);
    return _disabledCache;
  }

  // 跨源换源总开关：**服务本身不藏产品决策**，缺省按「开」，
  // 关掉与否由注入方（api/index.js 读 fallbackPolicy.crossSourceEnabled）决定。
  // getter 抛错同样按「开」处理 —— 读盘故障不该让本来能换源听到的歌彻底播不了。
  /** @type {boolean|null} */
  let _fallbackCache = null;
  function crossSourceOn() {
    if (_fallbackCache !== null) return _fallbackCache;
    let on = true;
    try {
      if (typeof fallbackEnabled === 'function') on = !!fallbackEnabled();
    } catch (_e) { /* 偏好不可读按开启处理 */ }
    _fallbackCache = on;
    return on;
  }

  /**
   * 尝试单个源的取流，并记账健康度。
   * @param {string} id
   * @param {string} source
   * @param {string|undefined} quality
   * @param {(r: import('../../shared/dto').TrackResult) => Promise<{reason?: string, code?: string}|null>} [verify] 成功后的追加校验（async，返回 reject 对象=判死、null=接受）。
   *        判死时记健康度失败并返回失败对象 —— 错误码仅供内部，不外泄
   *        （全候选被否决时 resolve 返回的是本源错误）。
   * @param {number} [declaredMs] 声明时长（ms），用于试听片段缓存键
   * @returns {Promise<import('../../shared/dto').TrackResult>} 取流结果（失败时带 error/code）
   */
  async function trySource(id, source, quality, verify, declaredMs) {
    const ck = verify ? clipKey(id, source, quality, declaredMs) : '';
    if (ck && isKnownClip(ck)) {
      logger.log(`[ResolveTrack] ${source} ${PREVIEW_REJECT.reason}（近期已判定，跳过取流）: ${id}`);
      return fail(PREVIEW_REJECT.code, `${source} ${PREVIEW_REJECT.reason}`);
    }
    try {
      const r = await getUrl(id, source, quality);
      if (isTrackSuccess(r) && verify) {
        let reject = null;
        try {
          // 取流结果经常不带 source。预检要用它补 Referer，这里补上正在试的平台，
          // 已有的 source / referer 不动。
          const forProbe = (r && typeof r === 'object')
            ? { ...r, source: r.source || source }
            : r;
          reject = await verify(forProbe);
        } catch (_e) { /* 探测自身故障按不定证据处理，不阻断换源 */ }
        if (reject) {
          if (reject === PREVIEW_REJECT && ck) rememberClip(ck);
          logger.log(`[ResolveTrack] ${source} ${reject.reason}，跳过: ${r.url}`);
          record(source, false);
          return fail(/** @type {string} */ (reject.code), `${source} ${reject.reason}`);
        }
      }
      record(source, isTrackSuccess(r));
      return r;
    } catch (e) {
      record(source, false);
      // gateway 已做错误收敛，此处仅兜底注入实现直接抛错的情况
      logger.warn(`[ResolveTrack] ${source} 取流异常:`, e instanceof Error ? e.message : e);
      return fail('INTERNAL_ERROR', e instanceof Error ? e.message : '取流异常');
    }
  }

  /**
   * 解析一首歌的取流地址（换源机制）。
   *
   * 流程（顺序即优先级）：
   *   0. 跨源换源总开关（注入的 fallbackEnabled）关闭 ⇒ 只走步骤 2，1 与 3 一并跳过；
   *   1. `_altSource` 记忆命中 —— 上次换源成功的源先试（lx toggleMusicInfo 模式），
   *      避免每次都在已知失败的源上浪费一次请求；
   *   2. 本源取流；
   *   3. 失败且**值得换源** ⇒ 跨源找同曲候选 → 按健康度重排（好源先试）→ 逐个尝试；
   *   4. 全失败 ⇒ **返回本源原始错误**（保证 UI 文案与「没换源时」一致）。
   *
   * @param {import('../../shared/dto').Song} rawSong
   * @param {string} [quality]
   * @param {ResolveOptions} [options] 单次调用的行为覆盖（不改全局设置）
   * options.allowToggleSource 覆盖跨源换源总开关。
   *        缺省 ⇒ 读注入的 fallbackEnabled（现有行为，零回归）。
   *        **必须显式区分「未传」与「传 false」** —— 用 typeof 判定而非 ??，
   *        否则 null 会被当成「未传」而悄悄放开了换源。
   * options.onToggleSource 换源回调：只在**真正发生切换**时调用
   *        （记忆路径与候选路径），本源成功不调用。给程序化消费方
   *        （MCP 工具 / AI 助手）一个事件通道 —— 它们从结果对象里读不到
   *        「中途换过源」这件事。
   * options.avoidSource 这一次不要试的平台 id（播放条一键换源）。
   *        只跳过这一个源，候选仍由 findCandidates 找、再按健康度重排。
   *        非字符串或空串按未传。要真的去试别的源，调用方还得允许换源
   *        （allowToggleSource 或全局开关）。
   * options.useAltMemory 是否先试 `_altSource` 记忆。缺省跟
   *        allowToggleSource / 全局开关走；显式布尔时单独决定（播放：记忆照用、不搜别家）。
   * options.isRefresh 强制重新解析，**跳过 `_altSource` 记忆**，
   *        强制走本源重新取流。
   *
   *        语义澄清（这一点与 spotube 的同名参数不同）：
   *        Lanyue 的**取流链路没有 URL 缓存层** —— `gateway.getUrl` 每次都重新
   *        调平台插件解析直链，渲染层的预取缓存（`playPrefetch.js`）又是
   *        「取用即失效」，一条直链只用一次。所以「绕过 URL 缓存」在这里
   *        **没有可绕的缓存**。
   *
   *        真正需要强制重解析的是 **`_altSource` 记忆**：上次换源成功的源会被
   *        优先尝试，而那条链可能已经失效（平台改了签名算法、换了 CDN、
   *        歌曲被下架重上）。此时「我怀疑记忆里那条源不行了，要重新找」就是
   *        本参数要表达的意思。
   *
   *        **不替代** streamProtocol 的 refreshUpstreamOn403 —— 那是播放中
   *        收到 403 的被动同源重取（主进程内，不跨进程）；本参数解决的是
   *        「还没开始播，但我怀疑记忆里那条链不行」这个**另一个时机**。
   *        两者不得互相调用。
   * @returns {Promise<import('../../shared/dto').TrackResult>}
   */
  async function resolve(rawSong, quality, options = {}) {
    const opts = options || {};
    const key = inflightKey(rawSong, quality, opts);
    if (key) {
      const pending = _inflight.get(key);
      if (pending) return pending.then(copyResult);
    }
    // 换源按钮用短期限；普通取流也要有总期限，否则卡住的 getUrl / DNS 会一直不返回。
    const ms = avoidSourceOf(opts) ? explicitSwitchDeadlineMs : explicitResolveDeadlineMs;
    const p = withDeadline(
      resolveOnce(rawSong, quality, opts),
      ms,
      normalizeTrackResult({ error: SWITCH_TIMEOUT_ERROR }),
    );
    if (!key) return p;
    _inflight.set(key, p);
    const clear = () => { if (_inflight.get(key) === p) _inflight.delete(key); };
    p.then(clear, clear);
    return p.then(copyResult);
  }

  /**
   * @param {Partial<import('../../shared/dto').Song>|null|undefined} rawSong
   * @param {string|undefined} quality
   * @param {ResolveOptions} [options]
   * @returns {Promise<import('../../shared/dto').TrackResult>}
   */
  async function resolveOnce(rawSong, quality, options = {}) {
    const song = normalizeSong(rawSong);
    if (!song.id || !song.source) {
      return normalizeTrackResult(fail('INVALID_ARGS', '参数无效：缺少歌曲 id/source'));
    }
    _disabledCache = null; // 每次解析重读偏好：设置页改完即刻生效，无需重启队列
    _fallbackCache = null; // 同上：换源总开关改动即刻生效

    /**
     * 本次调用的换源许可。
     *
     * 优先级：options.allowToggleSource（显式布尔）> 注入的全局开关。
     * 用 `typeof === 'boolean'` 判定「是否显式传了」——
     * `options.allowToggleSource ?? crossSourceOn()` 会把 null 当成「未传」，
     * 而 null 极可能来自「上游把参数原样透传但值是空」的情形。
     */
    const allowToggle = typeof options.allowToggleSource === 'boolean'
      ? options.allowToggleSource
      : crossSourceOn();
    const avoid = avoidSourceOf(options);
    /**
     * 是否先试 `_altSource` 记忆（上次换源成功的源）。
     * 缺省跟换源许可走（现有行为）；显式布尔时单独决定 ——
     * 播放用 { allowToggleSource:false, useAltMemory:true }：手动换过的歌下次直接播
     * 换过去的源，但记忆失败后不去别的平台搜。
     */
    const useAlt = typeof options.useAltMemory === 'boolean' ? options.useAltMemory : allowToggle;

    /**
     * 换源事件回调（可选）。
     *
     * 抛错必须被吞掉：回调是**观察者**，不是控制者。
     * 它抛错不该让一首歌播不出来 —— 与 `record()` 的容错纪律一致
     * （统计不可用不影响取流主流程）。
     */
    /**
     * @param {string|undefined} from
     * @param {string|undefined} to
     * @param {unknown} [matchedSong]
     */
    const notifyToggled = (from, to, matchedSong) => {
      if (typeof options.onToggleSource !== 'function') return;
      try {
        options.onToggleSource({ type: 'toggled', from, to, matchedSong });
      } catch (e) {
        logger.warn('[ResolveTrack] onToggleSource 回调抛错（已忽略）:', e instanceof Error ? e.message : e);
      }
    };

    /**
     * 试听片段校验（纯元数据，零网络）：三条取流路径共用。
     * 参照系是**所请求歌曲**的声明时长 —— 候选自带元数据算出的码率可能自洽
     * （汽水的 br 就是拿片段时长反推的），只有对着原曲时长才露馅。
     */
    /**
     * @param {import('../../shared/dto').TrackResult} r
     * @returns {Promise<{reason?: string, code?: string}|null>}
     */
    async function verifyPreviewClip(r) {
      return isPreviewClip(r, song.duration) ? PREVIEW_REJECT : null;
    }

    /**
     * 本地同曲回退（005 判据②）。刻意**不写** matchedSong 字段——渲染层把它
     * 记进 `_altSource` 换源记忆，而记忆路径会拿 (id,source) 去 gateway.getUrl
     * 取流，'local' 不是平台 id，记忆会把下一次播放带进死胡同。
     */
    async function tryLocalFallback() {
      if (isAvoidedSource('local', avoid)) return null;
      if (typeof findLocalMatch !== 'function') return null;
      let match = null;
      try {
        match = await findLocalMatch(song);
      } catch (e) {
        logger.warn('[ResolveTrack] 本地回退匹配失败（已忽略）:', e instanceof Error ? e.message : e);
        return null;
      }
      if (!match || !match.filePath) return null;
      logger.log(`[ResolveTrack] 本地回退: "${song.title}" ${song.source} → ${match.filePath}`);
      notifyToggled(song.source, 'local', match);
      return normalizeTrackResult({
        url: fileUrlFromPath(match.filePath),
        source: 'local',
        ext: match.ext || 'mp3',
        degradedLocal: true,
        localFile: match,
        matchedFrom: song.source,
      });
    }

    // 1. _altSource 记忆：上次换源成功的源先试。
    //    但本源已配置 Cookie 时跳过记忆、优先回试本源 —— 否则用户补了
    //    登录/Cookie 后，队列里带着旧换源记忆的歌（_altSource 随 play-queue
    //    持久化）会永远绕回别家源，本源 VIP 明明已可用却不再被尝试。
    //
    //    isRefresh 时**整段记忆跳过**：调用方明确表示「记忆里那条链不行了，
    //    重新找」。此时本源优先（步骤 2），失败后照常走跨源候选。
    //
    // 三条取流路径（记忆 / 本源 / 候选）一律过 verifyPreviewClip：试听片段判定只用
    // 元数据，零新增请求；记忆路径尤其不能免检 —— 一旦某次换源落在了酷我占位片上，
    // 记忆会让后续每次播放都直接回吐那段 11 秒。
    const alt = rawSong && rawSong._altSource;
    const skipAltMemory = options.isRefresh === true;
    if (!skipAltMemory
        && useAlt && alt && alt.source && alt.id && alt.source !== song.source && !hasCookie(song.source)
        && !disabledPlatforms().has(alt.source)
        && !isAvoidedSource(alt.source, avoid)) {
      const r = await trySource(String(alt.id), alt.source, quality, verifyPreviewClip, song.duration);
      if (isTrackSuccess(r)) {
        notifyToggled(song.source, alt.source, null);
        return normalizeTrackResult({
          ...r, source: alt.source, matchedFrom: song.source, fromAltMemory: true,
        });
      }
      // 记忆失效则继续走正常流程（不返回，不记日志噪声）
    }

    // 2. 本源。播放条点了换源、且正在听的就是本源时，这一步不打请求。
    let result = null;
    let skippedOwn = false;
    if (isAvoidedSource(song.source, avoid)) {
      skippedOwn = true;
    } else {
      result = await trySource(song.id, song.source, quality, verifyPreviewClip, song.duration);
      if (isTrackSuccess(result)) {
        return normalizeTrackResult(result);
      }
    }

    // 2.5 同平台 LX 音源兜底：内置平台没拿到可用直链（无版权/VIP/试听片段）时，
    //     尝试声明支持该平台的已启用 LX 音源。它仍是同一首歌、同一平台，不是跨源冒充，
    //     因此不受跨源换源总开关约束（onToggleSource 也不触发换源事件）。
    if (!skippedOwn && typeof resolveLxUrl === 'function') {
      let lx = null;
      try {
        lx = await resolveLxUrl(song, quality);
      } catch (e) {
        logger.warn('[ResolveTrack] LX 音源取流失败:', e instanceof Error ? e.message : e);
      }
      if (lx && typeof lx.url === 'string' && lx.url) {
        logger.log(`[ResolveTrack] LX 音源取流成功: "${song.title}" ${song.source} via ${lx.lxSource || lx.lxId || 'lx'}`);
        return normalizeTrackResult({
          url: lx.url,
          ext: lx.ext || 'mp3',
          source: song.source,
          matchedFrom: song.source,
          lxSource: lx.lxSource || '',
          lxId: lx.lxId || '',
          fromLxSource: true,
        });
      }
    }

    // 3. 失败且可换源 ⇒ 跨源候选逐个尝试
    //    主动换源（skippedOwn）同样要总开关或本次 allowToggle 允许，
    //    否则不因为多了一个 avoidSource 就擅自去搜别的平台。
    //    总开关关闭时这一步整体跳过：用户诉求是「播放即本源，本源没有音源就诚实失败」，
    //    宁可少播一首，也不要拿别家平台的版本冒充这首歌。
    //    本地回退（005）例外于这条诉求：本地文件是用户自己下载的副本，不是别家冒充，
    //    总开关关闭时依然尝试——断网/下架时能听比诚实失败更重要。
    if (!allowToggle || (!skippedOwn && !shouldFallbackToOtherSource(/** @type {import('../../shared/dto').TrackResult} */ (result)))) {
      const localHit = await tryLocalFallback();
      if (localHit && isTrackSuccess(localHit)) return localHit;
      return normalizeTrackResult(skippedOwn
        ? { error: '没有其他可用音源' }
        : /** @type {import('../../shared/dto').TrackResult} */ (result));
    }

    /** @type {CandidateSong[]} */
    let candidates = [];
    try {
      candidates = await findCandidates({
        searchFn: (platformId, keyword) => searchFn(platformId, keyword, 1),
        hasCookie,
      }, song);
    } catch (e) {
      logger.warn('[ResolveTrack] 跨源匹配失败:', e instanceof Error ? e.message : e);
    }

    // 用户排除清单：先剔除再重排 —— 禁用的源连健康度投票权都没有。
    // 注意只过滤跨源候选，本源取流（步骤 2）永远不受限。
    candidates = filterDisabledCandidates(candidates, disabledPlatforms());

    // 源可用性自动降级：候选按健康度重排（好源先试）。稳定排序保住匹配分序。
    if (Array.isArray(candidates) && candidates.length > 1
        && typeof sourceHealth.rankByHealth === 'function') {
      try {
        candidates = sourceHealth.rankByHealth(candidates);
      } catch (_e) { /* 重排失败则用原序，不影响流程 */ }
    }

    // 候选直链预检（go-music-dl Range 探测思路）：只挂在候选上 ——
    // 本源/_alt 成功路径零新增延迟；换源路径本就在慢通道，多一次 HEAD 划算。
    // 片段判定先于探测：证据已在结果里，不必花一次网络请求。
    const verifyCandidate = probeUrl
      ? async (/** @type {import('../../shared/dto').TrackResult} */ r) => (await verifyPreviewClip(r))
          || (isDecisivelyDeadProbe(await probeUrl(/** @type {string} */ (r.url), r)) ? DEAD_LINK_REJECT : null)
      : verifyPreviewClip;

    let tried = 0;
    let lastFail = null;
    for (const cand of (Array.isArray(candidates) ? candidates : [])) {
      if (!cand || !cand.id || !cand.source) continue;
      if (isAvoidedSource(cand.source, avoid)) continue;
      if (tried >= MAX_CANDIDATE_TRIES) break;
      tried++;
      const r = await trySource(String(cand.id), cand.source, quality, verifyCandidate, song.duration);
      if (!isTrackSuccess(r)) lastFail = r;
      if (isTrackSuccess(r)) {
        logger.log(`[ResolveTrack] 换源成功: "${song.title}" ${song.source} → ${cand.source}`);
        notifyToggled(song.source, cand.source, cand);
        return normalizeTrackResult({
          ...r, source: cand.source, matchedSong: /** @type {import('../../shared/dto').Song} */ (cand), matchedFrom: song.source,
        });
      }
    }

    // 4. 全失败：本地同曲回退（005）→ 仍无则返回本源原始错误（UI 文案与未换源时一致）。
    //    本源被这次换源跳过时，没有「本源原始错误」可回，改回最后一条候选失败，
    //    候选也没试到就告诉用户没有其他可用源。
    const localHit = await tryLocalFallback();
    if (localHit && isTrackSuccess(localHit)) return localHit;
    if (skippedOwn) {
      return normalizeTrackResult(lastFail || { error: '没有其他可用音源' });
    }
    return normalizeTrackResult(/** @type {import('../../shared/dto').TrackResult} */ (result));
  }

  return Object.freeze({
    resolve,
    // 导出决策函数便于消费方/测试直接断言（与模块级导出同源）
    shouldFallbackToOtherSource,
    FALLBACK_CODES,
  });
}

module.exports = {
  createResolveTrackService,
  shouldFallbackToOtherSource,
  isDecisivelyDeadProbe,
  isPreviewClip,
  FALLBACK_CODES,
};
