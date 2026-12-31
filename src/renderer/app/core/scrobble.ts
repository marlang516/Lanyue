/**
 * 听歌记录（Last.fm / ListenBrainz）上报判据。
 *
 * 播放器只把当前曲目、播放态与进度喂给 tracker，tracker 返回要发出的动作：
 *   - playing_now：一首歌开始播放时发一次；
 *   - scrobble：累计「真实听过」的秒数达到阈值时发一次
 *     （时长 ≥ 30 秒才可记录；阈值 = 时长的一半，最多 4 分钟）。
 *
 * 进度跳变（拖动 / 切歌 / 单曲循环回卷）不累加：只有正常推进（0 < delta ≤ 3s）
 * 才计入听歌时长。单曲循环/回卷到开头视为新的一次收听。
 *
 * 纯函数、不依赖 Vue / bridge，node 测试可直接跑。
 */

export const MIN_SCROBBLE_DURATION_SEC = 30;
export const MAX_SCROBBLE_DELAY_SEC = 240;
const FORWARD_SEEK_GAP_SEC = 3;

export interface ScrobbleTrack {
  key: string;
  title: string;
  artist: string;
  album?: string;
  albumArtist?: string;
  durationSec: number;
}

export interface ScrobbleAction {
  type: 'playing_now' | 'scrobble';
  title: string;
  artist: string;
  album: string;
  albumArtist: string;
  duration: number;
  timestamp?: number;
}

export interface ScrobbleObservation {
  track: ScrobbleTrack | null;
  playing: boolean;
  progress: number;
  nowMs: number;
}

interface Session {
  key: string;
  track: ScrobbleTrack;
  startedAtSec: number;
  listened: number;
  lastProgress: number;
  scrobbled: boolean;
  nowPlayingSent: boolean;
}

/**
 * 曲目需要播满多久才 scrobble。
 * 时长不足 30 秒不记录；时长未知（≤0）按 4 分钟兜底。
 */
export function scrobbleThreshold(durationSec: number): number | null {
  const d = Number(durationSec);
  if (!Number.isFinite(d) || d <= 0) return MAX_SCROBBLE_DELAY_SEC;
  if (d < MIN_SCROBBLE_DURATION_SEC) return null;
  return Math.min(MAX_SCROBBLE_DELAY_SEC, d / 2);
}

function isEligible(track: ScrobbleTrack | null): track is ScrobbleTrack {
  if (!track) return false;
  const title = typeof track.title === 'string' ? track.title.trim() : '';
  const artist = typeof track.artist === 'string' ? track.artist.trim() : '';
  return title.length > 0 && artist.length > 0 && !!track.key;
}

function clampDuration(durationSec: number): number {
  return Math.max(0, Math.min(86400, Math.round(Number(durationSec) || 0)));
}

function makeSession(track: ScrobbleTrack, nowSec: number, progress: number): Session {
  return {
    key: track.key,
    track: { ...track },
    startedAtSec: nowSec,
    listened: 0,
    lastProgress: progress,
    scrobbled: false,
    nowPlayingSent: false,
  };
}

function actionOf(type: ScrobbleAction['type'], session: Session): ScrobbleAction {
  const action: ScrobbleAction = {
    type,
    title: session.track.title.trim(),
    artist: session.track.artist.trim(),
    album: typeof session.track.album === 'string' ? session.track.album.trim() : '',
    albumArtist: typeof session.track.albumArtist === 'string' ? session.track.albumArtist.trim() : '',
    duration: clampDuration(session.track.durationSec),
  };
  if (type === 'scrobble') action.timestamp = session.startedAtSec;
  return action;
}

function tryScrobble(session: Session, actions: ScrobbleAction[]): void {
  if (session.scrobbled) return;
  const threshold = scrobbleThreshold(session.track.durationSec);
  if (threshold === null) return;
  if (session.listened + 1e-6 < threshold) return;
  actions.push(actionOf('scrobble', session));
  session.scrobbled = true;
}

export interface ScrobbleTracker {
  observe(input: ScrobbleObservation): ScrobbleAction[];
  reset(): void;
}

export function createScrobbleTracker(): ScrobbleTracker {
  let session: Session | null = null;

  return {
    observe(input: ScrobbleObservation): ScrobbleAction[] {
      const actions: ScrobbleAction[] = [];
      const track = input && input.track ? input.track : null;
      const nowSec = Math.floor((Number(input?.nowMs) || Date.now()) / 1000);
      const rawProgress = Number(input?.progress);
      const progress = Number.isFinite(rawProgress) ? Math.max(0, rawProgress) : 0;
      const playing = input?.playing === true;

      if (!isEligible(track)) {
        if (session) tryScrobble(session, actions);
        session = null;
        return actions;
      }

      if (!session || session.key !== track.key) {
        if (session) tryScrobble(session, actions);
        session = makeSession(track, nowSec, progress);
      } else if (progress + 2 < session.lastProgress && progress < 1) {
        // 单曲循环 / 手动回到开头：当作新的一次收听
        tryScrobble(session, actions);
        session = makeSession(track, nowSec, 0);
      } else {
        session.track = { ...track };
      }

      const s: Session = session;
      if (playing && !s.nowPlayingSent) {
        actions.push(actionOf('playing_now', s));
        s.nowPlayingSent = true;
      }
      if (playing) {
        const delta = progress - s.lastProgress;
        if (delta > 0 && delta <= FORWARD_SEEK_GAP_SEC) s.listened += delta;
        tryScrobble(s, actions);
      }
      s.lastProgress = progress;
      return actions;
    },

    reset(): void {
      session = null;
    },
  };
}
