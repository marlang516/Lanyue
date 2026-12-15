/**
 * 换源记忆的写入与「要不要立刻保存播放队列」。
 *
 * 播放队列只在 setState('playQueue' | 'playIdx' | …) 时落盘。原地改
 * song._altSource 不会通知订阅者，退出前若没有下一次队列变更，记忆就丢了。
 * 这里回答两件事：写成什么样，以及队列里是否已经有这首歌（有才需要 flush）。
 *
 * 用 .mjs 的理由与 playReferer.mjs 相同：渲染层 Vite 要具名导出，
 * 主进程与单测用 require() 加载，.js 里的 export 在本仓库会被当成 CJS。
 * 渲染层的严格类型检查也会读到这个文件，参数类型写在 JSDoc 里。
 */

/** @typedef {{ source?: unknown, id?: unknown }} AltLike */
/** @typedef {Record<string, any>} SongRow */

/**
 * @param {unknown} matched
 * @returns {matched is AltLike}
 */
function validAlt(matched) {
  if (!matched || typeof matched !== 'object') return false;
  const m = /** @type {AltLike} */ (matched);
  return !!(m.source && m.id != null);
}

/**
 * @param {SongRow | null | undefined} song
 * @param {unknown} matched
 * @returns {boolean} 是否写上了
 */
function assignAltSource(song, matched) {
  if (!song || typeof song !== 'object' || !validAlt(matched)) return false;
  song._altSource = { source: String(matched.source), id: String(matched.id) };
  return true;
}

/**
 * @param {SongRow | null | undefined} a
 * @param {SongRow | null | undefined} b
 * @returns {boolean}
 */
function sameTrack(a, b) {
  return !!(a && b && a.source === b.source && String(a.id) === String(b.id));
}

/**
 * 写到 song 上，并写到队列里每一份 id+source 相同的对象。有任何一份在队列里就返回 true，
 * 调用方应立刻 notify('playQueue')。歌还不在队列里时只改 song，返回 false
 * （随后的 setState('playQueue') 会带上这份记忆）。
 *
 * @param {unknown} queue
 * @param {SongRow | null | undefined} song
 * @param {unknown} matched
 * @returns {boolean}
 */
function applyAltSourceToQueue(queue, song, matched) {
  if (!assignAltSource(song, matched)) return false;
  if (!Array.isArray(queue)) return false;
  let hit = queue.includes(song);
  for (const row of queue) {
    if (!row || row === song || !sameTrack(row, song)) continue;
    assignAltSource(row, matched);
    hit = true;
  }
  return hit;
}

/**
 * 清掉记忆。队列里有这首歌，或任何一份同一首歌还带着记忆时返回 true，调用方应 flush。
 * @param {unknown} queue
 * @param {SongRow | null | undefined} song
 * @returns {boolean}
 */
function clearAltSourceInQueue(queue, song) {
  if (!song || typeof song !== 'object') return false;
  const had = !!song._altSource;
  if (had) delete song._altSource;
  if (!Array.isArray(queue)) return false;
  let hit = had && queue.includes(song);
  for (const row of queue) {
    if (!row || row === song || !sameTrack(row, song) || !row._altSource) continue;
    delete row._altSource;
    hit = true;
  }
  return hit;
}

/**
 * 队列里每一份同一首歌是不是都已经是这份记忆。
 * 必须在写入之前问：全是才不必落盘；有一份还是旧记忆就要落盘。
 * 队列里没有这首歌时返回 false（没有可比较的行）。
 * @param {unknown} queue
 * @param {SongRow | null | undefined} song
 * @param {unknown} matched
 * @returns {boolean}
 */
function altUnchangedOnQueue(queue, song, matched) {
  if (!validAlt(matched) || !Array.isArray(queue) || !song) return false;
  const alt = /** @type {AltLike} */ (matched);
  const wantS = String(alt.source);
  const wantI = String(alt.id);
  let seen = 0;
  for (const row of queue) {
    if (!row || typeof row !== 'object') continue;
    const held = /** @type {SongRow} */ (row);
    if (held !== song && !sameTrack(held, song)) continue;
    seen += 1;
    const prev = held._altSource;
    if (!prev || String(prev.source) !== wantS || String(prev.id) !== wantI) return false;
  }
  return seen > 0;
}

/**
 * 会话快照只留 source 与 id。没有合法记忆时返回 undefined，JSON 会丢掉这个键。
 * @param {SongRow | null | undefined} song
 * @returns {{source: string, id: string}|undefined}
 */
function slimAltSource(song) {
  const alt = song && song._altSource;
  if (!validAlt(alt)) return undefined;
  return { source: String(alt.source), id: String(alt.id) };
}

export {
  assignAltSource,
  applyAltSourceToQueue,
  altUnchangedOnQueue,
  clearAltSourceInQueue,
  slimAltSource,
};
