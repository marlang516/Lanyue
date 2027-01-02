/**
 * Scrobble IPC（Last.fm / ListenBrainz）
 *
 * 注册：scrobble-status / scrobble-save / scrobble-lastfm-auth-start /
 *      scrobble-lastfm-auth-finish / scrobble-lastfm-disconnect /
 *      scrobble-listenbrainz-connect / scrobble-listenbrainz-disconnect /
 *      scrobble-track
 *
 * 出网与凭证都留在主进程：渲染层只拿状态布尔与错误码。
 */
'use strict';

const { handle } = require('./register');
const prefs = require('../../utils/prefs');
const logger = require('../../utils/logger');
const { createScrobbleService } = require('../scrobble/service');
const pkg = require('../../../package.json');

/** @type {ReturnType<typeof createScrobbleService>|null} */
let _service = null;

function getService() {
  if (!_service) {
    _service = createScrobbleService({ prefs, logger, version: pkg.version });
  }
  return _service;
}

/**
 * 测试替换服务实例（不传则恢复默认惰性创建）
 * @param {ReturnType<typeof createScrobbleService>|null} [service]
 */
function setService(service) {
  _service = service || null;
}

/** @type {ReturnType<typeof setInterval>|null} */
let _flushTimer = null;

function startQueueFlusher() {
  if (_flushTimer) return;
  _flushTimer = setInterval(() => {
    getService().flushQueue().catch(() => {});
  }, 60_000);
  if (typeof _flushTimer.unref === 'function') _flushTimer.unref();
}

function register() {
  startQueueFlusher();
  handle('scrobble-status', () => getService().status());
  handle('scrobble-save', (_, cfg) => getService().saveConfig(cfg));
  handle('scrobble-lastfm-auth-start', () => getService().lastfmAuthStart());
  handle('scrobble-lastfm-auth-finish', () => getService().lastfmAuthFinish());
  handle('scrobble-lastfm-disconnect', () => getService().lastfmDisconnect());
  handle('scrobble-listenbrainz-connect', (_, token) => getService().listenbrainzConnect(token));
  handle('scrobble-listenbrainz-disconnect', () => getService().listenbrainzDisconnect());
  handle('scrobble-track', (_, event) => getService().track(event));
}

module.exports = { register, getService, setService };
