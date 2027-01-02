/**
 * Scrobble 协议纯函数：Last.fm 签名 / 参数 / ListenBrainz 载荷。
 *
 * 不触碰文件、网络与 Electron：所有判据可离线单测。IO 在 service.js。
 */
'use strict';

const crypto = require('crypto');

const LASTFM_ENDPOINT = 'https://ws.audioscrobbler.com/2.0/';
const LASTFM_AUTH_URL = 'https://www.last.fm/api/auth/';
const LISTENBRAINZ_BASE = 'https://api.listenbrainz.org';
const CLIENT_NAME = 'Lanyue';

/** @param {string} input */
function md5Hex(input) {
  // Last.fm api_sig 协议强制要求 MD5（请求校验值，不是口令/数据存储）；非弱哈希用途。
  // codeql[js/weak-cryptographic-algorithm]
  // codeql[js/weak-sensitive-data-hashing]
  return crypto.createHash('md5').update(String(input), 'utf8').digest('hex');
}

/**
 * Last.fm api_sig：按参数名升序拼接 key+value，末尾追加 secret，再取 md5。
 * format / callback 不参与签名；空值视为未提供（与 Last.fm 文档口径一致）。
 *
 * @param {Record<string, string | number>} params
 * @param {string} secret
 */
function signLastfm(params, secret) {
  const keys = Object.keys(params || {})
    .filter((k) => k !== 'format' && k !== 'callback' && k !== 'api_sig')
    .filter((k) => params[k] !== undefined && params[k] !== null && String(params[k]) !== '')
    .sort();
  const base = keys.map((k) => `${k}${params[k]}`).join('') + String(secret || '');
  return md5Hex(base);
}

/**
 * 组装带签名的 Last.fm 参数（不含 format；由调用方决定 GET/POST）。
 *
 * @param {string} method
 * @param {Record<string, string | number>} params
 * @param {{ apiKey: string, apiSecret: string, sessionKey?: string }} credentials
 * @returns {Record<string, string>}
 */
function lastfmSignedParams(method, params, credentials) {
  const { apiKey, apiSecret, sessionKey } = credentials || {};
  /** @type {Record<string, string>} */
  const out = { method: String(method), api_key: String(apiKey || '') };
  for (const [k, v] of Object.entries(params || {})) {
    if (v === undefined || v === null || String(v) === '') continue;
    out[k] = String(v);
  }
  if (sessionKey) out.sk = String(sessionKey);
  out.api_sig = signLastfm(out, apiSecret);
  return out;
}

/**
 * Last.fm 授权页地址（用户在浏览器里登录并批准后，再调用 auth.getSession）。
 * @param {unknown} apiKey
 * @param {unknown} token
 */
function buildLastfmAuthUrl(apiKey, token) {
  const u = new URL(LASTFM_AUTH_URL);
  u.searchParams.set('api_key', String(apiKey || ''));
  u.searchParams.set('token', String(token || ''));
  return u.toString();
}

/**
 * 上报载荷归一化：缺标题/歌手直接拒绝；时长与时间戳收成非负整数。
 *
 * @param {unknown} raw
 * @returns {{ type: string, title: string, artist: string, album: string, albumArtist: string, duration: number, timestamp: number } | null}
 */
function normalizeTrackEvent(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const src = /** @type {Record<string, unknown>} */ (raw);
  const title = typeof src.title === 'string' ? src.title.trim() : '';
  const artist = typeof src.artist === 'string' ? src.artist.trim() : '';
  if (!title || !artist) return null;
  const type = src.type === 'scrobble' ? 'scrobble' : 'playing_now';
  const duration = Math.max(0, Math.min(86400, Math.round(Number(src.duration) || 0)));
  const ts = Math.round(Number(src.timestamp) || 0);
  const timestamp = ts > 0 ? ts : Math.floor(Date.now() / 1000);
  return {
    type,
    title: title.slice(0, 500),
    artist: artist.slice(0, 500),
    album: (typeof src.album === 'string' ? src.album.trim() : '').slice(0, 500),
    albumArtist: (typeof src.albumArtist === 'string' ? src.albumArtist.trim() : '').slice(0, 500),
    duration,
    timestamp,
  };
}

/**
 * Last.fm 曲目参数（track.updateNowPlaying / track.scrobble 共用）。
 * 注意 Last.fm 用 `track` 作为「曲名」参数名，不是类型名。
 * @param {NonNullable<ReturnType<typeof normalizeTrackEvent>>} track
 */
function lastfmTrackParams(track) {
  /** @type {Record<string, string>} */
  const params = {
    artist: track.artist,
    track: track.title,
  };
  if (track.album) params.album = track.album;
  if (track.albumArtist) params.albumArtist = track.albumArtist;
  if (track.duration > 0) params.duration = String(track.duration);
  if (track.type === 'scrobble') params.timestamp = String(track.timestamp);
  return params;
}

/**
 * ListenBrainz submit-listens 请求体。
 *
 * playing_now 不携带 listened_at；scrobble 必须带。
 * @param {NonNullable<ReturnType<typeof normalizeTrackEvent>>} track
 * @param {{ version?: string }} [opts]
 */
function listenbrainzPayload(track, opts = {}) {
  /** @type {Record<string, string | number>} */
  const additional = {
    media_player: CLIENT_NAME,
    submission_client: CLIENT_NAME,
  };
  if (opts.version) additional.submission_client_version = String(opts.version);
  if (track.duration > 0) additional.duration_ms = track.duration * 1000;
  /** @type {Record<string, unknown>} */
  const metadata = {
    artist_name: track.artist,
    track_name: track.title,
    additional_info: additional,
  };
  if (track.album) metadata.release_name = track.album;
  if (track.albumArtist) metadata.artist_names = [track.albumArtist];

  if (track.type === 'playing_now') {
    return { listen_type: 'playing_now', payload: [{ track_metadata: metadata }] };
  }
  return {
    listen_type: 'single',
    payload: [{ listened_at: track.timestamp, track_metadata: metadata }],
  };
}

module.exports = {
  LASTFM_ENDPOINT,
  LASTFM_AUTH_URL,
  LISTENBRAINZ_BASE,
  CLIENT_NAME,
  md5Hex,
  signLastfm,
  lastfmSignedParams,
  buildLastfmAuthUrl,
  normalizeTrackEvent,
  lastfmTrackParams,
  listenbrainzPayload,
};
