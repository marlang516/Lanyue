/**
 * core/skipPrep.ts —— 切歌预取（生产播放器 stores/player.ts 用）
 *
 * 家：共享内核。原先住在旧层 src/renderer/js/skipPrep.js；旧层整层删除后
 * 它的家在 app/core —— 新层播放器是它唯一的生产使用方。
 *
 * 点「下一首」之后才去 getDownloadUrlSmart，再等 proxyPlay，这两次串行往返
 * 就是切歌后要缓冲一阵才出声的应用侧原因。可预测的邻居（顺序 / 列表循环的
 * 上一首和下一首）在当前这首一开始就解析；点击时 join 已有结果或在飞的同一次
 * 请求，不再另起一条。
 *
 * 随机和单曲循环的下一首不可预测，这里不猜。解析失败只记冷却，不打扰正在听的歌。
 * scheme URL 本身不过期（上游签名过期由主进程 403 重取），所以这里不套用
 * 预取直链那 90 秒的裸 TTL。
 */

/** 同一首歌预取失败后的冷却，避免逐帧打音源 */
export const PREP_RETRY_MS = 60 * 1000;

/** 参与预取的曲目：只用到 id / source / filePath，其余字段原样带过 */
export interface PrepSong {
  id?: unknown;
  source?: unknown;
  filePath?: string;
  [key: string]: unknown;
}

/** 队列播放模式 */
export type PrepMode = 'order' | 'list-loop' | 'single' | 'shuffle' | string;

/**
 * 队列里可预测的邻居下标。没有、或下一首就是自己时返回 null。
 * @param dir 1 下一首，-1 上一首
 */
export function neighborIndex(len: number, idx: number, mode: PrepMode, dir: number): number | null {
  const n = Number.isFinite(len) ? Math.trunc(len) : 0;
  if (n <= 0) return null;
  const i = Number.isFinite(idx) ? Math.trunc(idx) : -1;
  if (i < 0 || i >= n) return null;
  if (mode === 'shuffle' || mode === 'single') return null;
  const step = dir < 0 ? -1 : 1;
  let next = i + step;
  if (next < 0) {
    if (mode === 'list-loop') next = n - 1;
    else return null;
  } else if (next >= n) {
    if (mode === 'list-loop') next = 0;
    else return null;
  }
  if (next === i) return null;
  return next;
}

/**
 * 预取键。拖入即播没有稳定 id；本地文件仍要键，这样切歌可以复用已经打开的 file URL。
 */
export function prepKey(song: PrepSong | null | undefined, quality?: string): string | null {
  if (!song || typeof song !== 'object') return null;
  if (song.id === null || song.id === undefined || String(song.id).trim() === '') return null;
  const source = String(song.source || '').trim().toLowerCase();
  if (!source || source === 'drop') return null;
  const id = String(song.id).trim().toLowerCase();
  const q = String(quality || 'standard');
  return `${source}:${id}:${q}`;
}

/** 一次预取命中的结果 */
export interface PrepHit {
  fileUrl: string;
}

/** 预取就绪时的回调载荷 */
export interface PrepReadyInfo {
  song: PrepSong;
  fileUrl: string;
  key: string;
  role: string;
}

/** 取流函数：拿到一个能播的地址 */
export type PrepResolver = (song: PrepSong, quality: string) => Promise<{ fileUrl?: string } | null | undefined>;

/** createSkipPrep 的入参 */
export interface SkipPrepOptions {
  /** 取流函数。运行期必填：缺了直接抛，不给「半可用」的预取器。 */
  resolve?: PrepResolver;
  onReady?: ((info: PrepReadyInfo) => void) | null;
  onDrop?: ((key: string) => void) | null;
  now?: () => number;
}

/** arm 的入参 */
export interface SkipPrepArmOptions {
  queue?: PrepSong[];
  index?: number;
  mode?: PrepMode;
  quality?: string;
  /** 正在接手的那首，即使不再是邻居也不拆 */
  holdKey?: string | null;
  /** 命中则跳过解析（例如刚换过源的那首） */
  skipResolve?: (song: PrepSong, quality: string) => boolean;
}

/** 预取器对外接口 */
export interface SkipPrep {
  arm(opts?: SkipPrepArmOptions): void;
  join(song: PrepSong, quality: string): Promise<PrepHit | null>;
  peek(song: PrepSong, quality: string): PrepHit | null;
  isInflight(song: PrepSong, quality: string): boolean;
  invalidate(): void;
  readyCount(): number;
}

/**
 * 创建切歌预取器。
 *
 * 所有副作用都经注入的依赖完成，本模块不碰 DOM。
 */
export function createSkipPrep(options: SkipPrepOptions = {}): SkipPrep {
  const resolve = options.resolve;
  const onReady = options.onReady;
  const onDrop = options.onDrop;
  const nowFn = options.now || Date.now;
  const ready = new Map<string, PrepHit>();
  const inflight = new Map<string, Promise<PrepHit | null>>();
  const fails = new Map<string, { key: string; at: number }>();
  let generation = 0;

  if (typeof resolve !== 'function') {
    throw new Error('createSkipPrep: resolve is required');
  }
  const resolveTrack: PrepResolver = resolve;

  function retryAllowed(fail: { key: string; at: number } | undefined, key: string, now: number): boolean {
    if (!fail || fail.key !== key) return true;
    return now - Number(fail.at) >= PREP_RETRY_MS;
  }

  function dropKey(key: string, notify: boolean): void {
    ready.delete(key);
    inflight.delete(key);
    if (notify && onDrop) onDrop(key);
  }

  function start(song: PrepSong, quality: string, role: string, key: string, gen: number): void {
    let pending: Promise<{ fileUrl?: string } | null | undefined>;
    try {
      pending = resolveTrack(song, quality);
    } catch (_e) {
      pending = Promise.resolve(null);
    }
    const p: Promise<PrepHit | null> = Promise.resolve(pending).then((res) => {
      if (inflight.get(key) !== p || gen !== generation) return null;
      inflight.delete(key);
      if (!res || !res.fileUrl) {
        fails.set(key, { key, at: nowFn() });
        return null;
      }
      fails.delete(key);
      const hit: PrepHit = { fileUrl: res.fileUrl };
      ready.set(key, hit);
      if (onReady) onReady({ song, fileUrl: res.fileUrl, key, role });
      return hit;
    }).catch(() => {
      if (inflight.get(key) === p) inflight.delete(key);
      if (gen === generation) fails.set(key, { key, at: nowFn() });
      return null;
    });
    inflight.set(key, p);
  }

  return {
    arm(opts: SkipPrepArmOptions = {}): void {
      const list = Array.isArray(opts.queue) ? opts.queue : [];
      const quality = opts.quality || 'standard';
      const gen = generation;
      const wanted = new Map<string, { song: PrepSong; role: string }>();
      const consider = (dir: number, role: string): void => {
        const at = neighborIndex(list.length, opts.index ?? -1, opts.mode || '', dir);
        const song = at == null ? null : list[at];
        if (!song) return;
        const key = prepKey(song, quality);
        if (!key || wanted.has(key)) return;
        wanted.set(key, { song, role });
      };
      consider(1, 'next');
      consider(-1, 'prev');

      for (const key of [...ready.keys(), ...inflight.keys()]) {
        if (wanted.has(key) || key === opts.holdKey) continue;
        dropKey(key, true);
      }

      for (const [key, info] of wanted) {
        if (typeof opts.skipResolve === 'function' && opts.skipResolve(info.song, quality)) continue;
        if (ready.has(key)) {
          const hit = ready.get(key);
          if (hit && onReady) onReady({ song: info.song, fileUrl: hit.fileUrl, key, role: info.role });
          continue;
        }
        if (inflight.has(key)) continue;
        const fail = fails.get(key);
        if (fail && !retryAllowed(fail, key, nowFn())) continue;
        start(info.song, quality, info.role, key, gen);
      }
    },

    /**
     * 取已完成或在飞的结果。没有则 null（调用方自己冷解析），不会新开请求。
     */
    async join(song: PrepSong, quality: string): Promise<PrepHit | null> {
      const key = prepKey(song, quality);
      if (!key) return null;
      if (ready.has(key)) return ready.get(key) || null;
      const p = inflight.get(key);
      if (!p) return null;
      await p;
      return ready.get(key) || null;
    },

    peek(song: PrepSong, quality: string): PrepHit | null {
      const key = prepKey(song, quality);
      if (!key) return null;
      return ready.get(key) || null;
    },

    isInflight(song: PrepSong, quality: string): boolean {
      const key = prepKey(song, quality);
      return !!(key && inflight.has(key));
    },

    invalidate(): void {
      generation += 1;
      const keys = new Set([...ready.keys(), ...inflight.keys()]);
      ready.clear();
      inflight.clear();
      fails.clear();
      for (const key of keys) {
        if (onDrop) onDrop(key);
      }
    },

    readyCount(): number {
      return ready.size;
    },
  };
}
