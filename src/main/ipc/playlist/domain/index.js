/**
 * 歌单域 —— 纯业务逻辑层（domain）
 *
 * 设计约束：零外部依赖。不 require electron、不 require prefs、
 * 不 require cookieStore、不 require api。所有函数接收数据数组并返回新数组 + 结果，不做 I/O。
 *
 * 由 IPC 层（src/main/ipc/playlist.js）组装使用，由 infra 层
 * 提供 prefs/api/cookie/trash 等外部能力。
 */

const { FAVORITES_ID, FAVORITES_NAME, TRASH_KEY } = require('./constants');

// ── 常量 ─────────────────────────────────────────────────────
// (FAVORITES_ID / FAVORITES_NAME / TRASH_KEY 已在 constants.js 定义)

/**
 * @typedef {Object} PlaylistSong
 * @property {string|number} [id]
 * @property {string} [source]
 * @property {string} [title]
 * @property {string} [artist]
 * @property {string} [album]
 * @property {number} [addedAt]
 */

/**
 * @typedef {Object} Playlist
 * @property {string} [id]
 * @property {string} [name]
 * @property {string} [desc]
 * @property {string} [cover]
 * @property {PlaylistSong[]} [songs]
 * @property {boolean} [system]
 * @property {number} [createdAt]
 * @property {number} [updatedAt]
 */

/** @typedef {{success: boolean, playlist?: Playlist, playlists: Playlist[], error?: string, skipped?: boolean, notFound?: boolean, notInList?: boolean, moveToTrash?: boolean, trash?: unknown[], favorited?: boolean}} PlaylistResult */

/**
 * 歌曲在歌单内的唯一键：只按 id 会跨平台撞车（网易云与 QQ 常有相同数字 id）
 * @param {{id?: unknown, source?: unknown}|null|undefined} s
 * @returns {string}
 */
function songKey(s) {
  return String(s && s.id) + ':' + String((s && s.source) || '');
}

/**
 * 确保收藏歌单存在，返回最新的歌单数组（纯函数，不写 prefs）
 * @param {unknown} playlists
 * @returns {Playlist[]}
 */
function ensureFavorites(playlists) {
  /** @type {Playlist[]} */
  const list = Array.isArray(playlists) ? playlists.slice() : [];
  if (!list.some(p => p && p.id === FAVORITES_ID)) {
    const now = Date.now();
    list.unshift({
      id: FAVORITES_ID,
      name: FAVORITES_NAME,
      desc: '红心收藏的歌曲',
      songs: [],
      system: true,
      createdAt: now,
      updatedAt: now,
    });
  }
  return list;
}

/**
 * 返回歌单列表；opts.trash 时返回 null 信号（IPC 层自行走 trashView）。
 * @param {unknown} playlists
 * @param {{trash?: boolean}} [opts]
 * @returns {Playlist[]|null}
 */
function listPlaylists(playlists, opts) {
  if (opts && opts.trash) return null;
  return Array.isArray(playlists) ? playlists : [];
}

/**
 * 新建或更新歌单。
 * @param {unknown} playlists
 * @param {Playlist} playlist
 * @returns {PlaylistResult}
 */
function savePlaylist(playlists, playlist) {
  if (!playlist || !playlist.name) return { success: false, error: '歌单名称不能为空', playlists: /** @type {Playlist[]} */ (playlists) };
  /** @type {Playlist[]} */
  const list = Array.isArray(playlists) ? playlists.slice() : [];
  const now = Date.now();

  if (playlist.id) {
    const idx = list.findIndex(p => p && p.id === playlist.id);
    if (idx >= 0) {
      list[idx] = { ...list[idx], ...playlist, updatedAt: now };
      return { success: true, playlist: list[idx], playlists: list };
    }
    // 带 id 却不在列表：返回 notFound 信号，由 IPC 层走 trashRestore
    return { success: false, notFound: true, playlist, playlists: list };
  }

  // 新建歌单
  /** @type {Playlist} */
  const newPlaylist = {
    id: 'pl_' + now + '_' + Math.random().toString(36).slice(2, 8),
    name: playlist.name,
    desc: playlist.desc || '',
    cover: playlist.cover || '',
    songs: playlist.songs || [],
    createdAt: now,
    updatedAt: now,
  };
  list.unshift(newPlaylist);
  return { success: true, playlist: newPlaylist, playlists: list };
}

/**
 * 硬删/移回收站/彻底删除。
 * @param {unknown} playlists
 * @param {unknown} trash
 * @param {string} playlistId
 * @param {number} [_now]
 * @returns {{success: boolean, playlists: Playlist[], trash: unknown[], purged?: boolean, error?: string, notInList?: boolean, moveToTrash?: boolean}}
 */
function deletePlaylist(playlists, trash, playlistId, _now) {
  if (!playlistId) {
    return {
      success: false, error: '缺少歌单ID',
      playlists: /** @type {Playlist[]} */ (playlists),
      trash: /** @type {unknown[]} */ (trash),
    };
  }
  /** @type {Playlist[]} */
  const list = Array.isArray(playlists) ? playlists.slice() : [];
  /** @type {unknown[]} */
  const tr = Array.isArray(trash) ? trash.slice() : [];
  const pl = list.find(p => p && p.id === playlistId);
  if (pl && pl.system) return { success: false, error: '收藏歌单不能删除', playlists: list, trash: tr };
  // 列表里没有、回收站里倒是有 ⇒ 彻底删除（由 IPC 层调 trashPurge）
  if (!pl) {
    return { success: false, notInList: true, playlists: list, trash: tr };
  }
  // 移回收站：返回 removed 信号，IPC 层调 trashRemove
  return { success: true, moveToTrash: true, playlists: list, trash: tr };
}

/**
 * 添加歌曲到歌单。
 * @param {unknown} playlists
 * @param {string} playlistId
 * @param {PlaylistSong} song
 * @returns {PlaylistResult}
 */
function addToPlaylist(playlists, playlistId, song) {
  if (!playlistId || !song) return { success: false, error: '参数不完整', playlists: /** @type {Playlist[]} */ (playlists) };
  /** @type {Playlist[]} */
  const list = Array.isArray(playlists) ? playlists.slice() : [];
  const idx = list.findIndex(p => p && p.id === playlistId);
  if (idx < 0) return { success: false, error: '歌单不存在', playlists: list };

  const pl = { ...list[idx] };
  const exists = Array.isArray(pl.songs) && pl.songs.some(s => s && s.source === song.source && s.id === song.id);
  if (exists) return { success: true, skipped: true, playlist: pl, playlists: list };

  const now = Date.now();
  pl.songs = (pl.songs || []).concat({ ...song, addedAt: now });
  pl.updatedAt = now;
  list[idx] = pl;
  return { success: true, playlist: pl, playlists: list };
}

/**
 * 从歌单移除歌曲。
 * @param {unknown} playlists
 * @param {string} playlistId
 * @param {unknown} songId
 * @param {unknown} source
 * @returns {PlaylistResult}
 */
function removeFromPlaylist(playlists, playlistId, songId, source) {
  if (!playlistId || !songId) return { success: false, error: '参数不完整', playlists: /** @type {Playlist[]} */ (playlists) };
  /** @type {Playlist[]} */
  const list = Array.isArray(playlists) ? playlists.slice() : [];
  const pl = list.find(p => p && p.id === playlistId);
  if (!pl) return { success: false, error: '歌单不存在', playlists: list };

  const wantId = String(songId);
  const wantSrc = source == null || source === '' ? null : String(source);
  const now = Date.now();
  const nextPl = { ...pl };
  nextPl.songs = (pl.songs || []).filter(s => !(
    String(s && s.id) === wantId &&
    (wantSrc === null || String((s && s.source) || '') === wantSrc)
  ));
  nextPl.updatedAt = now;
  const idx = list.findIndex(p => p && p.id === playlistId);
  list[idx] = nextPl;
  return { success: true, playlist: nextPl, playlists: list };
}

/**
 * 歌单内换序：把 from 位置的歌挪到 to 位置（与队列拖拽同一语义：先删后插）。
 * 非数组 / 越界 / 原地 → null（调用方按无变化处理）。
 * @param {unknown} songs
 * @param {number} from
 * @param {number} to
 * @returns {PlaylistSong[]|null}
 */
function moveSongInList(songs, from, to) {
  if (!Array.isArray(songs)) return null;
  if (!Number.isInteger(from) || !Number.isInteger(to)) return null;
  if (from < 0 || to < 0 || from >= songs.length || to >= songs.length || from === to) return null;
  /** @type {PlaylistSong[]} */
  const next = songs.slice();
  const [moved] = next.splice(from, 1);
  next.splice(to, 0, moved);
  return next;
}

/**
 * 批量把歌曲从源歌单移动到目标歌单（原子：一次写回，不留「两边都有」的中间态）。
 * 目标歌单已有的同曲跳过不重复加，但仍从源歌单移走；源歌单顺序保持不变。
 * @param {unknown} playlists
 * @param {string} sourceId
 * @param {string} targetId
 * @param {Array<{id?: unknown, source?: unknown}>} entries
 * @returns {{success: boolean, playlists: Playlist[], moved?: number, added?: number, skipped?: number, source?: Playlist, target?: Playlist, error?: string}}
 */
function moveBetweenPlaylists(playlists, sourceId, targetId, entries) {
  /** @type {Playlist[]} */
  const list = Array.isArray(playlists) ? playlists.slice() : [];
  if (!sourceId || !targetId || !Array.isArray(entries) || !entries.length) {
    return { success: false, error: '参数不完整', playlists: list };
  }
  if (String(sourceId) === String(targetId)) {
    return { success: false, error: '目标歌单不能是当前歌单', playlists: list };
  }
  const si = list.findIndex(p => p && p.id === sourceId);
  const ti = list.findIndex(p => p && p.id === targetId);
  if (si < 0 || ti < 0) return { success: false, error: '歌单不存在', playlists: list };

  const keys = new Set(entries.map(e => songKey(e)));
  const src = list[si];
  const tgt = list[ti];
  const srcSongs = Array.isArray(src.songs) ? src.songs : [];
  const tgtSongs = Array.isArray(tgt.songs) ? tgt.songs : [];
  const moving = srcSongs.filter(s => keys.has(songKey(s)));
  if (!moving.length) return { success: false, error: '歌曲不在源歌单', playlists: list };

  const now = Date.now();
  const existing = new Set(tgtSongs.map(songKey));
  const additions = moving.filter(s => !existing.has(songKey(s))).map(s => ({ ...s, addedAt: now }));
  const nextTgt = { ...tgt, songs: tgtSongs.concat(additions), updatedAt: now };
  const nextSrc = { ...src, songs: srcSongs.filter(s => !keys.has(songKey(s))), updatedAt: now };
  list[si] = nextSrc;
  list[ti] = nextTgt;
  return {
    success: true,
    playlists: list,
    moved: moving.length,
    added: additions.length,
    skipped: moving.length - additions.length,
    source: nextSrc,
    target: nextTgt,
  };
}

/**
 * 红心切换。
 * @param {unknown} playlists
 * @param {string} source
 * @param {unknown} songId
 * @param {PlaylistSong} song
 * @returns {PlaylistResult}
 */
function toggleFavorite(playlists, source, songId, song) {
  if (!songId || !song || typeof song !== 'object') {
    return { success: false, error: '参数不完整', playlists: /** @type {Playlist[]} */ (playlists) };
  }
  const list = ensureFavorites(Array.isArray(playlists) ? playlists : []);
  const pl = list.find(p => p && p.id === FAVORITES_ID);
  if (!pl) return { success: false, error: '收藏歌单不存在', playlists: list };

  const wantKey = String(songId) + ':' + String(source || '');
  const idx = (pl.songs || []).findIndex(s => songKey(s) === wantKey);
  const now = Date.now();
  const nextPl = { ...pl };
  if (idx >= 0) {
    /** @type {PlaylistSong[]} */
    const remaining = (pl.songs || []).slice();
    remaining.splice(idx, 1);
    nextPl.songs = remaining;
  } else {
    nextPl.songs = (pl.songs || []).concat(/** @type {PlaylistSong} */ ({ ...song, source, id: /** @type {string|number} */ (songId), addedAt: now }));
  }
  nextPl.updatedAt = now;
  const plIdx = list.findIndex(p => p && p.id === FAVORITES_ID);
  list[plIdx] = nextPl;
  return { success: true, favorited: idx < 0, playlist: nextPl, playlists: list };
}

module.exports = {
  FAVORITES_ID,
  FAVORITES_NAME,
  TRASH_KEY,
  songKey,
  ensureFavorites,
  listPlaylists,
  savePlaylist,
  deletePlaylist,
  addToPlaylist,
  removeFromPlaylist,
  moveSongInList,
  moveBetweenPlaylists,
  toggleFavorite,
};
// 注：FAVORITES_ID / FAVORITES_NAME / TRASH_KEY 已在上面对象字面量里导出，
// 原先又逐条重赋一次（TS 判为重复导出）。重复赋值与字面量等价，已删。
