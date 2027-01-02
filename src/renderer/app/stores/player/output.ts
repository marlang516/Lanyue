/**
 * 输出设备侧：托盘 / 迷你播放器 / 桌面歌词 / 系统媒体会话同步与听歌记录。
 *
 * 真正推载荷的逻辑在 core/outputSync.ts；这里只做 store 侧装配，等价于原先
 * player.ts 里的 output 调用点 + scrobble watch。
 */
import { watch } from 'vue';
import { callSafe } from '../../core/bridge';
import { createOutputSync } from '../../core/outputSync';
import type { OutputPlayer, OutputSyncDeps } from '../../core/outputSync';
import { createScrobbleTracker } from '../../core/scrobble';
import type { ScrobbleTrack } from '../../core/scrobble';
import { songKey } from '../../core/song';
import type { Song } from '../../core/song';

export function createPlaybackOutput(player: OutputPlayer, deps: OutputSyncDeps) {
  const output = createOutputSync(player, deps);
  return {
    output,
    forceSyncOutputs: (): void => output.forceSyncOutputs(),
    setDesktopStage: (on: boolean): void => output.setDesktopStage(on),
    openDesktopLyricWindow: (): void => output.openDesktopLyricWindow(),
    initOutputSync: (): void => output.initOutputSync(),
  };
}

export function scrobbleTrackOf(
  current: Song | null,
  duration: number,
): ScrobbleTrack | null {
  if (!current) return null;
  const durationSec = duration > 0 ? duration : (Number(current.duration) || 0) / 1000;
  return {
    key: songKey(current),
    title: current.title || '',
    artist: current.artist || '',
    album: current.album || '',
    durationSec,
  };
}

/** 听歌记录：只把当前曲目 / 播放态 / 进度喂给纯判据，动作交给主进程出网。 */
export function installScrobbleWatch(
  player: Pick<OutputPlayer, 'current' | 'playing' | 'progress' | 'duration'>,
): void {
  const scrobbleTracker = createScrobbleTracker();
  watch(
    () => [
      player.current ? songKey(player.current) : '',
      player.playing ? 1 : 0,
      Math.floor(Number(player.progress) || 0),
    ],
    () => {
      const actions = scrobbleTracker.observe({
        track: scrobbleTrackOf(player.current, player.duration),
        playing: player.playing,
        progress: player.progress,
        nowMs: Date.now(),
      });
      for (const action of actions) void callSafe('scrobbleTrack', [action], null);
    },
  );
}
