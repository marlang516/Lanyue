/**
 * stores/settings/scrobble.ts —— 听歌记录（Last.fm / ListenBrainz）
 */
import { callSafe } from '../../core/bridge';
import { toast } from '../../core/toast';
import { t } from '../../core/i18n';
import { settings } from './state';

interface ScrobbleReply {
  ok?: unknown;
  error?: unknown;
  detail?: unknown;
  url?: unknown;
  status?: unknown;
  lastfm?: unknown;
  listenbrainz?: unknown;
}

function applyScrobbleStatus(raw: unknown): void {
  const r = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : null;
  const src = r && r.status && typeof r.status === 'object'
    ? (r.status as Record<string, unknown>)
    : r;
  if (!src) return;
  const lf = src.lastfm && typeof src.lastfm === 'object'
    ? (src.lastfm as Record<string, unknown>)
    : null;
  const lb = src.listenbrainz && typeof src.listenbrainz === 'object'
    ? (src.listenbrainz as Record<string, unknown>)
    : null;
  if (lf) {
    settings.scrobble.lastfm = {
      enabled: lf.enabled === true,
      apiKeySet: lf.apiKeySet === true,
      apiSecretSet: lf.apiSecretSet === true,
      connected: lf.connected === true,
      username: typeof lf.username === 'string' ? lf.username : '',
      pendingAuth: lf.pendingAuth === true,
    };
  }
  if (lb) {
    settings.scrobble.listenbrainz = {
      enabled: lb.enabled === true,
      connected: lb.connected === true,
      username: typeof lb.username === 'string' ? lb.username : '',
    };
  }
}

function scrobbleErrorText(r: ScrobbleReply | null): string {
  const code = r && typeof r.error === 'string' ? r.error : '';
  const known: Record<string, string> = {
    LASTFM_NOT_CONFIGURED: t('scrobble.error.LASTFM_NOT_CONFIGURED'),
    LASTFM_NOT_CONNECTED: t('scrobble.error.LASTFM_NOT_CONNECTED'),
    LASTFM_API_ERROR: t('scrobble.error.LASTFM_API_ERROR'),
    NO_PENDING_AUTH: t('scrobble.error.NO_PENDING_AUTH'),
    SECRET_STORAGE_UNAVAILABLE: t('scrobble.error.SECRET_STORAGE_UNAVAILABLE'),
    LISTENBRAINZ_INVALID_TOKEN: t('scrobble.error.LISTENBRAINZ_INVALID_TOKEN'),
    HTTP_ERROR: t('scrobble.error.HTTP_ERROR'),
  };
  if (code && known[code]) return known[code];
  const detail = r && r.detail && typeof r.detail === 'object'
    ? (r.detail as Record<string, unknown>)
    : null;
  const msg = detail && typeof detail.message === 'string' && detail.message
    ? detail.message
    : code;
  return t('toast.scrobbleConnectFailed', { msg });
}

export async function loadScrobbleStatus(): Promise<void> {
  const r = await callSafe<ScrobbleReply | null>('scrobbleStatus', [], null);
  if (r) applyScrobbleStatus(r);
}

/** 保存听歌记录开关与非敏感凭据草稿（空草稿＝保持不变） */
export async function saveScrobble(silent = false): Promise<boolean> {
  if (settings.scrobble.busy) return false;
  settings.scrobble.busy = 'save';
  try {
    const cfg: Record<string, unknown> = {
      lastfmEnabled: settings.scrobble.lastfm.enabled,
      listenbrainzEnabled: settings.scrobble.listenbrainz.enabled,
    };
    const key = settings.scrobble.lastfmApiKeyDraft.trim();
    const secret = settings.scrobble.lastfmApiSecretDraft.trim();
    if (key) cfg.lastfmApiKey = key;
    if (secret) cfg.lastfmApiSecret = secret;
    const r = await callSafe<ScrobbleReply | null>('scrobbleSave', [cfg], null);
    if (!r || r.ok === false) {
      const msg = scrobbleErrorText(r);
      if (!silent) toast.error(msg);
      return false;
    }
    applyScrobbleStatus(r.status || r);
    settings.scrobble.lastfmApiKeyDraft = '';
    settings.scrobble.lastfmApiSecretDraft = '';
    if (!silent) {
      settings.scrobble.message = t('toast.scrobbleSaved');
      toast.success(settings.scrobble.message);
    }
    return true;
  } finally {
    settings.scrobble.busy = '';
  }
}

export async function changeScrobbleEnabled(provider: 'lastfm' | 'listenbrainz', on: boolean): Promise<void> {
  if (settings.scrobble.busy) return;
  const before = settings.scrobble[provider].enabled;
  settings.scrobble[provider].enabled = on;
  const cfg = provider === 'lastfm' ? { lastfmEnabled: on } : { listenbrainzEnabled: on };
  const r = await callSafe<ScrobbleReply | null>('scrobbleSave', [cfg], null);
  if (!r || r.ok === false) {
    settings.scrobble[provider].enabled = before;
    toast.error(scrobbleErrorText(r));
    return;
  }
  applyScrobbleStatus(r.status || r);
}

export async function connectLastfm(): Promise<void> {
  if (settings.scrobble.busy) return;
  if (settings.scrobble.lastfmApiKeyDraft.trim() || settings.scrobble.lastfmApiSecretDraft.trim()) {
    const saved = await saveScrobble(true);
    if (!saved) return;
  }
  settings.scrobble.busy = 'lastfm-start';
  try {
    const r = await callSafe<ScrobbleReply | null>('scrobbleLastfmAuthStart', [], null);
    if (!r || r.ok === false) {
      toast.error(scrobbleErrorText(r));
      return;
    }
    if (typeof r.url === 'string' && r.url) {
      await callSafe('openExternal', [r.url], null);
    }
    await loadScrobbleStatus();
    settings.scrobble.message = t('settings.scrobble.lastfmAuthStarted');
    toast.info(settings.scrobble.message);
  } finally {
    settings.scrobble.busy = '';
  }
}

export async function finishLastfmAuth(): Promise<void> {
  if (settings.scrobble.busy) return;
  settings.scrobble.busy = 'lastfm-finish';
  try {
    const r = await callSafe<ScrobbleReply | null>('scrobbleLastfmAuthFinish', [], null);
    if (!r || r.ok === false) {
      toast.error(scrobbleErrorText(r));
      return;
    }
    applyScrobbleStatus(r.status || r);
    await loadScrobbleStatus();
    settings.scrobble.message = '';
    toast.success(t('toast.scrobbleConnected', {
      provider: 'Last.fm',
      user: settings.scrobble.lastfm.username,
    }));
  } finally {
    settings.scrobble.busy = '';
  }
}

export async function disconnectLastfm(): Promise<void> {
  const r = await callSafe<ScrobbleReply | null>('scrobbleLastfmDisconnect', [], null);
  if (r) applyScrobbleStatus(r.status || r);
  settings.scrobble.message = '';
  toast.success(t('toast.scrobbleDisconnected'));
}

export async function connectListenbrainz(): Promise<void> {
  if (settings.scrobble.busy) return;
  const token = settings.scrobble.listenbrainzTokenDraft.trim();
  if (!token) {
    toast.warn(t('toast.scrobbleNeedToken'));
    return;
  }
  settings.scrobble.busy = 'listenbrainz';
  try {
    const r = await callSafe<ScrobbleReply | null>('scrobbleListenbrainzConnect', [token], null);
    if (!r || r.ok === false) {
      toast.error(scrobbleErrorText(r));
      return;
    }
    settings.scrobble.listenbrainzTokenDraft = '';
    applyScrobbleStatus(r.status || r);
    await loadScrobbleStatus();
    toast.success(t('toast.scrobbleConnected', {
      provider: 'ListenBrainz',
      user: settings.scrobble.listenbrainz.username,
    }));
  } finally {
    settings.scrobble.busy = '';
  }
}

export async function disconnectListenbrainz(): Promise<void> {
  const r = await callSafe<ScrobbleReply | null>('scrobbleListenbrainzDisconnect', [], null);
  if (r) applyScrobbleStatus(r.status || r);
  toast.success(t('toast.scrobbleDisconnected'));
}

export async function openScrobbleLink(kind: 'lastfm' | 'listenbrainz'): Promise<void> {
  const url = kind === 'lastfm'
    ? 'https://www.last.fm/api/account/create'
    : 'https://listenbrainz.org/settings/';
  await callSafe('openExternal', [url], null);
}
