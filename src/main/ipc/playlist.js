/**
 * 用户歌单 IPC
 *
 * 注册：get-user-playlists / save-user-playlist / delete-user-playlist /
 *       add-to-user-playlist / remove-from-user-playlist
 *
 * 持久化到 userData/prefs.json
 *
 * 构造注入：register(deps = {})，deps.domain 为业务函数集，
 * deps.infra 为 {prefs, api, cookie, trash} 适配器。
 */

const logger = require('../../utils/logger');
const { aggregateAcrossSources, pickRepresentative, orderMergedResults, songKey: aggSongKey, SOURCE_FETCH_LIMIT } = require('../../utils/crossSourceAggregate');
const { handle } = require('./register');
const playlistDomain = require('./playlist/domain');
const { migrateLocalSongIds, localTrackId } = require('../../shared/localTrackId.mjs');
const tombstoneStore = require('../tombstoneStore');
const { playlistSongKey } = require('../../utils/syncTombstones');

function register(deps = {}) {
  const domain = deps.domain;
  const infra = deps.infra;
  if (!domain) throw new Error('playlist.register: 缺少 domain');
  if (!infra) throw new Error('playlist.register: 缺少 infra');

  const prefs = infra.prefs;
  const trashMod = infra.trash;
  const cookie = infra.cookie;

  const FAVORITES_ID = domain.FAVORITES_ID;
  const TRASH_KEY = domain.TRASH_KEY;

  const _trashArr = (typeof prefs.getTrash === 'function') ? prefs.getTrash() : (prefs.get(TRASH_KEY) || []);
  const { trash: alive, purged } = trashMod.purgeExpired(_trashArr, Date.now());
  if (purged.length) {
    if (typeof prefs.saveTrash === 'function') prefs.saveTrash(alive); else prefs.set(TRASH_KEY, alive);
  }

  function _trash() {
    return (typeof prefs.getTrash === 'function') ? prefs.getTrash() : (prefs.get(TRASH_KEY) || []);
  }
  function _saveTrash(t) {
    if (typeof prefs.saveTrash === 'function') prefs.saveTrash(t); else prefs.set(TRASH_KEY, t);
  }
  function _loadPlaylists() {
    const raw = (typeof prefs.loadUserPlaylists === 'function') ? prefs.loadUserPlaylists() : (prefs.get('userPlaylists') || []);
    return migrateLocalSongIds(raw).playlists;
  }
  function _savePlaylists(p) {
    if (typeof prefs.saveUserPlaylists === 'function') prefs.saveUserPlaylists(p); else prefs.set('userPlaylists', p);
  }

  function _noteRemovedSongs(playlistId, beforeSongs, afterSongs) {
    const left = new Set((afterSongs || []).map(s => domain.songKey(s)));
    for (const s of beforeSongs || []) {
      if (!s || left.has(domain.songKey(s))) continue;
      const key = playlistSongKey(playlistId, s.id, s.source);
      if (key) tombstoneStore.recordTombstoneFor('playlistSongs', key);
    }
  }

  function _noteAddedSongs(playlistId, songs) {
    for (const s of songs || []) {
      const key = playlistSongKey(playlistId, s && s.id, s && s.source);
      if (key) tombstoneStore.clearTombstoneFor('playlistSongs', key);
    }
  }

  handle('get-user-playlists', (_, opts) => {
    if (opts && opts.trash) return trashMod.trashView(_trash(), Date.now());
    const playlists = domain.ensureFavorites(_loadPlaylists());
    _savePlaylists(playlists);
    return playlists;
  });

  handle('save-user-playlist', (_, playlist) => {
    if (!playlist || !playlist.name) return { success: false, error: '歌单名称不能为空' };
    const playlists = domain.ensureFavorites(_loadPlaylists());
    const now = Date.now();

    if (playlist.id) {
      const idx = playlists.findIndex(p => p && p.id === playlist.id);
      if (idx >= 0) {
        const prev = playlists[idx];
        const next = { ...prev, ...playlist, updatedAt: now };
        playlists[idx] = next;
        if (Array.isArray(playlist.songs)) {
          _noteRemovedSongs(playlist.id, prev.songs, next.songs);
          const beforeKeys = new Set((prev.songs || []).map(s => domain.songKey(s)));
          const added = (next.songs || []).filter(s => s && !beforeKeys.has(domain.songKey(s)));
          _noteAddedSongs(playlist.id, added);
        }
        _savePlaylists(playlists);
        const tr0 = _trash();
        const rr0 = trashMod.trashRestore(playlists, tr0, playlist);
        if (rr0.trash.length !== tr0.length) _saveTrash(rr0.trash);
        return { success: true, playlist: playlists[idx] };
      }
      const rr = trashMod.trashRestore(playlists, _trash(), playlist);
      if (rr.restored) {
        _saveTrash(rr.trash);
        _savePlaylists(rr.playlists);
        tombstoneStore.clearTombstoneFor('playlists', String(playlist.id));
        return { success: true, playlist: rr.restored, restored: true };
      }
    }

    const res = domain.savePlaylist(playlists, playlist);
    if (!res.success) {
      if (res.notFound) {
        const rr = trashMod.trashRestore(playlists, _trash(), playlist);
        if (rr.restored) {
          _saveTrash(rr.trash);
          _savePlaylists(rr.playlists);
          return { success: true, playlist: rr.restored, restored: true };
        }
        const rest = { ...playlist };
        delete rest.id;
        const fresh = domain.savePlaylist(playlists, rest);
        if (fresh.success) {
          _savePlaylists(fresh.playlists);
          return { success: true, playlist: fresh.playlist };
        }
        return fresh;
      }
      return res;
    }
    _savePlaylists(res.playlists);
    return { success: true, playlist: res.playlist };
  });

  handle('delete-user-playlist', (_, playlistId) => {
    if (!playlistId) return { success: false, error: '缺少歌单ID' };
    const playlists = domain.ensureFavorites(_loadPlaylists());
    const pl = playlists.find(p => p && p.id === playlistId);
    if (pl && pl.system) return { success: false, error: '收藏歌单不能删除' };

    if (!pl) {
      const pr = trashMod.trashPurge(_trash(), playlistId);
      if (!pr.purged) return { success: false, error: '歌单不存在' };
      _saveTrash(pr.trash);
      tombstoneStore.recordTombstoneFor('playlists', String(playlistId));
      return { success: true, purged: true };
    }

    const res = trashMod.trashRemove(playlists, _trash(), playlistId, Date.now());
    if (!res.removed) return { success: false, error: '歌单不存在' };
    _savePlaylists(res.playlists);
    _saveTrash(res.trash);
    tombstoneStore.recordTombstoneFor('playlists', String(playlistId));
    return { success: true };
  });

  handle('add-to-user-playlist', (_, playlistId, song) => {
    if (!playlistId || !song) return { success: false, error: '参数不完整' };
    const playlists = _loadPlaylists() || [];
    const res = domain.addToPlaylist(playlists, playlistId, song);
    if (!res.success) return res;
    if (res.skipped) return { success: true, skipped: true };
    _noteAddedSongs(playlistId, [song]);
    _savePlaylists(res.playlists);
    return { success: true, playlist: res.playlist };
  });

  handle('remove-from-user-playlist', (_, playlistId, songId, source) => {
    if (!playlistId || !songId) return { success: false, error: '参数不完整' };
    const playlists = domain.ensureFavorites(_loadPlaylists());
    const before = playlists.find(p => p && p.id === playlistId);
    const res = domain.removeFromPlaylist(playlists, playlistId, songId, source);
    if (!res.success) return res;
    _noteRemovedSongs(playlistId, before && before.songs, res.playlist.songs);
    _savePlaylists(res.playlists);
    return { success: true, playlist: res.playlist };
  });

  handle('toggle-favorite', (_, source, songId, song) => {
    if (!songId || !song || typeof song !== 'object') {
      return { success: false, error: '参数不完整' };
    }
    const playlists = domain.ensureFavorites(_loadPlaylists());
    const beforeFav = playlists.find(p => p && p.id === FAVORITES_ID);
    const res = domain.toggleFavorite(playlists, source, songId, song);
    if (!res.success) return res;
    if (res.favorited) _noteAddedSongs(FAVORITES_ID, [{ id: songId, source }]);
    else _noteRemovedSongs(FAVORITES_ID, beforeFav && beforeFav.songs, res.playlist.songs);
    _savePlaylists(res.playlists);
    return { success: true, favorited: res.favorited, playlist: res.playlist };
  });

  handle('aggregate-cross-source', async (_, opts) => {
    const o = (opts && typeof opts === 'object' && !Array.isArray(opts)) ? opts : {};
    const mark = o.markDuplicates !== false;
    const includeLocal = o.includeLocal === true;
    const orderMerged = o.orderMerged === true;

    const playlists = _loadPlaylists() || [];
    const fav = playlists.find((p) => p && p.id === FAVORITES_ID);

    const groups = [];
    const failed = [];
    const fetched = {};

    const wantSources = Array.isArray(o.sources) && o.sources.length
      ? o.sources.map((x) => String(x || '').trim()).filter(Boolean)
      : null;

    if (Array.isArray(o.playlists) && o.playlists.length) {
      for (const t of o.playlists) {
        const src = String((t && t.source) || '').trim();
        const pid = String((t && t.id) || '').trim();
        if (!src || !pid) continue;
        if (wantSources && !wantSources.includes(src)) continue;
        try {
          const songs = await infra.api.getPlatformPlaylistSongs(src, pid);
          groups.push({ source: src, songs: Array.isArray(songs) ? songs : [] });
          fetched[src] = SOURCE_FETCH_LIMIT;
        } catch (e) {
          logger.warn('[aggregate] 拉取歌单失败，降级为空:', src, e && e.message);
          groups.push({ source: src, songs: [] });
          failed.push(src);
        }
      }
    } else {
      const bySource = new Map();
      for (const s of (fav && Array.isArray(fav.songs) ? fav.songs : [])) {
        if (!s || !s.source) continue;
        if (wantSources && !wantSources.includes(s.source)) continue;
        let arr = bySource.get(s.source);
        if (!arr) { arr = []; bySource.set(s.source, arr); }
        arr.push(s);
      }
      for (const [src, songs] of bySource) groups.push({ source: src, songs });
    }

    let localGroup = null;
    if (includeLocal) {
      try {
        const { loadIndex } = require('../../utils/libraryIndex');
        const idx = await loadIndex();
        const localSongs = ((idx && Array.isArray(idx.songs)) ? idx.songs : [])
          .filter((f) => f && f.filePath)
          .map((f) => ({
            source: 'local',
            id: localTrackId(f.filePath),
            filePath: f.filePath,
            title: f.title || f.fileName || '',
            artist: f.artist || '',
            album: f.album || '',
            cover: f.cover || undefined,
            duration: Number(f.durationMs) > 0 ? Number(f.durationMs) : 0,
          }));
        localGroup = { source: 'local', songs: localSongs };
      } catch (e) {
        logger.warn('[aggregate] 本地曲库组加载失败，跳过:', e && e.message);
        failed.push('local');
      }
    }

    const merged = aggregateAcrossSources(
      localGroup ? [localGroup, ...groups] : groups,
      { markDuplicates: mark, fetched }
    );

    const clusters = new Map();
    for (const s of merged.songs) {
      if (!s._crossSource || !Array.isArray(s._dupOf)) continue;
      const k = [...s._dupOf, aggSongKey(s)].sort().join('|');
      if (!clusters.has(k)) clusters.set(k, []);
      clusters.get(k).push(s);
    }

    const loggedIn = new Set(cookie.getLoggedInSources());
    const prefer = includeLocal ? ['local'] : null;

    for (const members of clusters.values()) {
      const rep = pickRepresentative(members, loggedIn, prefer);
      if (!rep) continue;
      const repKey = aggSongKey(rep);
      for (const s of members) {
        s._primary = aggSongKey(s) === repKey;
      }
      if (members.some((m) => m.source === 'local')) {
        for (const m of members) m._hasLocal = true;
      }
    }

    if (orderMerged) {
      merged.songs = orderMergedResults(merged.songs, loggedIn, prefer);
    }

    return { ...merged, failed };
  });
}

module.exports = {
  register,
  FAVORITES_ID: playlistDomain.FAVORITES_ID,
  FAVORITES_NAME: playlistDomain.FAVORITES_NAME,
  TRASH_KEY: playlistDomain.TRASH_KEY,
  songKey: playlistDomain.songKey,
};
