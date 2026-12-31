<script setup lang="ts">
import { computed, ref } from 'vue';
import {
  player, currentKey, togglePlay, next, prev, seekTo, setVolume, setRate,
  setQuality, cycleMode, forceSyncOutputs, setDesktopStage, openDesktopLyricWindow,
  switchPlaySource, acceptQueueContinue, dismissQueueContinue,
  eqActive, eqPresetName, replayGainActive, replayGainDb,
  armSleepTimer, armSleepEndOfTrack, cancelSleepTimer,
} from '../../stores/player';
import { EQ_PRESET_CUSTOM } from '../../core/eq';
import type { PlayMode } from '../../stores/types';
import { lyrics } from '../../stores/lyrics';
import { playlists, isFavorite, toggleFavorite } from '../../stores/playlist';
import { callSafe } from '../../core/bridge';
import { fmtDuration, pct, platformName } from '../../core/format';
import { t } from '../../core/i18n';
import { toast } from '../../core/toast';
import {
  SLEEP_MAX_MINUTES,
  SLEEP_PRESET_MINUTES,
  formatSleepRemaining,
} from '../../core/sleepTimer';
import Icon from '../common/Icon.vue';

const MODE_ICON: Readonly<Record<PlayMode, string>> = {
  order: 'list', 'list-loop': 'repeat', single: 'repeatOne', shuffle: 'shuffle',
};
/**
 * 播放模式文案。模块级常量只求值一次，直接写中文会切语言后不更新，
 * 所以这里只放 i18n 键，文案在渲染时取（modeLabel）。
 */
const MODE_LABEL_KEY: Readonly<Record<PlayMode, string>> = {
  order: 'player.modeOrder', 'list-loop': 'player.modeListLoop',
  single: 'player.modeSingle', shuffle: 'player.modeShuffle',
};
const RATES: readonly number[] = [0.5, 0.75, 1, 1.25, 1.5, 2];

const fav = computed(() => (player.current ? isFavorite(player.current) : false));
const sourceId = computed(() => player.playSource || player.current?.source || '');
const sourceLabel = computed(() => (sourceId.value ? platformName(sourceId.value) : ''));
const canSwitchSource = computed(() => {
  const song = player.current;
  if (!song || song.source === 'drop' || player.loading) return false;
  return !!sourceId.value;
});
const sourceTitle = computed(() => (
  sourceLabel.value ? t('player.switchSourceHint', { source: sourceLabel.value }) : ''
));

function onSwitchSource(): void {
  void switchPlaySource();
}
const modeIcon = computed(() => MODE_ICON[player.mode] || 'list');
const modeLabel = computed(() => t(MODE_LABEL_KEY[player.mode] || 'player.modeOrder'));
const progressPct = computed(() => pct(player.progress, player.duration));
const eqTitle = computed(() => {
  const name = eqPresetName.value;
  const label = name === EQ_PRESET_CUSTOM ? t('settings.playback.eqCustom') : eqPresetLabel(name);
  return t('player.eqOn', { preset: label });
});
function eqPresetLabel(name: string): string {
  switch (name) {
    case 'flat': return t('settings.playback.eqPreset.flat');
    case 'pop': return t('settings.playback.eqPreset.pop');
    case 'rock': return t('settings.playback.eqPreset.rock');
    case 'classic': return t('settings.playback.eqPreset.classic');
    case 'vocal': return t('settings.playback.eqPreset.vocal');
    case 'dance': return t('settings.playback.eqPreset.dance');
    case 'jazz': return t('settings.playback.eqPreset.jazz');
    case 'bass': return t('settings.playback.eqPreset.bass');
    default: return name;
  }
}
const rgTitle = computed(() => {
  const db = replayGainDb.value ?? 0;
  const gain = `${db > 0 ? '+' : ''}${db.toFixed(1)}`;
  return t('player.replayGainOn', { gain });
});

function onScrub(e: MouseEvent): void {
  const track = e.currentTarget;
  if (!(track instanceof HTMLElement)) return;
  const r = track.getBoundingClientRect();
  seekTo(((e.clientX - r.left) / r.width) * (player.duration || 0));
}
function onScrubKeydown(e: KeyboardEvent): void {
  const duration = Math.max(0, player.duration);
  let target: number;
  switch (e.key) {
    case 'ArrowLeft':
    case 'ArrowDown':
      target = player.progress - 5;
      break;
    case 'ArrowRight':
    case 'ArrowUp':
      target = player.progress + 5;
      break;
    case 'PageDown':
      target = player.progress - Math.max(1, duration * 0.1);
      break;
    case 'PageUp':
      target = player.progress + Math.max(1, duration * 0.1);
      break;
    case 'Home':
      target = 0;
      break;
    case 'End':
      target = duration;
      break;
    default:
      return;
  }
  e.preventDefault();
  seekTo(Math.max(0, Math.min(duration, target)));
}
function onRate(e: Event): void {
  if (e.target instanceof HTMLSelectElement) setRate(e.target.value);
}
function onQuality(e: Event): void {
  if (e.target instanceof HTMLSelectElement) setQuality(e.target.value);
}
function openNow(): void {
  player.fullscreen = true;
}
function openQueue(): void {
  player.queueOpen = true;
}
function openDesktopLyric(): void {
  openDesktopLyricWindow();
}
function toggleDesktopStage(): void {
  setDesktopStage(!player.desktopStage);
}
function openMini(): void {
  void callSafe('openMiniPlayer', [], null).then(() => forceSyncOutputs());
}
function onHeart(): void {
  if (player.current) toggleFavorite(player.current);
}

/** 静音/恢复：窄屏隐藏音量滑杆后，喇叭按钮仍能独立控制音量 */
const lastVolume = ref(0.8);
function onVolume(e: Event): void {
  if (e.target instanceof HTMLInputElement) {
    if (Number(e.target.value) > 0) lastVolume.value = Number(e.target.value) / 100;
    setVolume(Number(e.target.value) / 100);
  }
}
function toggleMute(): void {
  if (player.volume > 0) {
    lastVolume.value = player.volume;
    setVolume(0);
  } else {
    setVolume(lastVolume.value || 0.8);
  }
}

/** 低频播放工具收进「更多」弹层，避免右侧控件过密 */
const moreOpen = ref(false);
function runMore(fn: () => void): void {
  moreOpen.value = false;
  fn();
}

/** 睡眠定时：倒计时显示在按钮上，弹层里选档位 / 播完当前曲 / 自定义分钟 */
const SLEEP_PRESETS = SLEEP_PRESET_MINUTES;
const sleepOpen = ref(false);
const sleepCustom = ref('');

const sleepLeftText = computed(() => formatSleepRemaining(player.sleepRemainingMs));
const sleepTitle = computed(() => {
  if (player.sleepPhase === 'counting') return t('player.sleepRemaining', { time: sleepLeftText.value });
  if (player.sleepPhase === 'ending') return t('player.sleepArmedEnd');
  if (player.sleepPhase === 'fading') return t('player.sleepStopping');
  return t('player.sleepTimer');
});
function runSleep(fn: () => void): void {
  sleepOpen.value = false;
  fn();
}
function toggleSleepMenu(): void {
  sleepOpen.value = !sleepOpen.value;
  moreOpen.value = false;
  // 上次选过的分钟数（持久化在 prefs）预填到自定义框里，重启后也能一键续用
  if (sleepOpen.value && player.sleepLast > 0 && !sleepCustom.value) {
    sleepCustom.value = String(player.sleepLast);
  }
}
function onSleepCustom(): void {
  const raw = Number(sleepCustom.value);
  if (!Number.isInteger(raw) || raw < 1 || raw > SLEEP_MAX_MINUTES) {
    toast.warn(t('player.sleepInvalid'));
    return;
  }
  sleepOpen.value = false;
  armSleepTimer(raw);
}
</script>

<template>
  <footer class="pb ly-glass">
    <div class="left">
      <button class="thumb" :class="{ live: player.playing, ph: !player.current?.cover }" :title="player.current ? t('player.openNowPlaying') : ''" @click="openNow">
        <img v-if="player.current?.cover" :src="player.current.cover" alt="" />
        <Icon v-else name="disc" :size="18" />
      </button>
      <div class="tx">
        <div class="t" :title="player.current?.title">{{ player.current ? player.current.title : t('player.playing') }}</div>
        <div class="a">
          <span class="who">{{ player.current ? (player.current.artist || t('common.unknownArtist')) : t('player.pickFromList') }}</span>
          <button
            v-if="player.queueContinueOffer"
            type="button"
            class="ly-btn ly-btn-sm continue"
            @click="acceptQueueContinue"
          >{{ t('player.continueFromFavorites') }}</button>
          <button
            v-if="player.queueContinueOffer"
            type="button"
            class="ly-btn ly-btn-ghost ly-btn-sm"
            @click="dismissQueueContinue"
          >{{ t('player.collapse') }}</button>
          <button
            v-if="player.current && sourceLabel"
            class="ly-tag src-badge"
            type="button"
            :disabled="!canSwitchSource"
            :title="sourceTitle"
            :aria-label="sourceTitle"
            @click="onSwitchSource"
          >{{ sourceLabel }}</button>
        </div>
      </div>
      <button
        class="ly-icon-btn heart" :class="{ on: fav }"
        :title="fav ? t('player.favoriteRemove') : t('player.favoriteAdd')"
        :aria-label="fav ? t('player.favoriteRemove') : t('player.favoriteAdd')"
        :disabled="!player.current" @click="onHeart"
      >
        <Icon name="heart" :size="16" />
      </button>
    </div>

    <div class="center">
      <div class="ctl">
        <button class="ly-icon-btn" :title="modeLabel" :aria-label="modeLabel" @click="cycleMode">
          <Icon :name="modeIcon" :size="15" />
        </button>
        <button class="ly-icon-btn" :title="t('player.prevSong')" :aria-label="t('player.prevSong')" @click="prev">
          <Icon name="prev" :size="14" />
        </button>
        <button class="pp" :aria-label="player.playing ? t('player.pause') : t('player.play')" @click="togglePlay">
          <Icon :name="player.playing ? 'pause' : 'play'" :size="16" />
        </button>
        <button class="ly-icon-btn" :title="t('player.nextSong')" :aria-label="t('player.nextSong')" @click="next()">
          <Icon name="next" :size="14" />
        </button>
        <button class="ly-icon-btn" :title="t('player.playQueue')" :aria-label="t('player.playQueue')" @click="openQueue">
          <Icon name="queue" :size="15" />
          <span v-if="player.queue.length" class="qbadge">{{ player.queue.length }}</span>
        </button>
      </div>

      <div class="scrub">
        <span class="time">{{ fmtDuration(player.progress) }}</span>
        <div
          class="track" role="slider" :aria-label="t('player.progressAria')" tabindex="0"
          :aria-valuenow="Math.min(Math.round(player.progress), Math.round(player.duration))"
          aria-valuemin="0" :aria-valuemax="Math.round(player.duration)"
          :aria-valuetext="`${fmtDuration(player.progress)} / ${fmtDuration(player.duration)}`"
          :aria-disabled="player.duration <= 0"
          @click="onScrub" @keydown="onScrubKeydown"
        >
          <i :style="{ width: progressPct + '%' }"><b></b></i>
        </div>
        <span class="time">{{ fmtDuration(player.duration) }}</span>
      </div>

      <div v-if="player.error" class="err" :title="String(player.error)">{{ player.error }}</div>
    </div>

    <div class="right">
      <select class="mini-select quality" :value="player.quality" :title="t('player.quality')" :aria-label="t('player.quality')" @change="onQuality">
        <option value="standard">128K</option>
        <option value="hq">320K</option>
        <option value="lossless">FLAC</option>
      </select>

      <select class="mini-select rate" :value="player.rate" :title="t('player.speed')" :aria-label="t('player.speedAria')" @change="onRate">
        <option v-for="r in RATES" :key="r" :value="r">{{ r }}x</option>
      </select>

      <div class="vol">
        <button
          class="ly-icon-btn vol-btn"
          :title="player.volume === 0 ? t('player.unmute') : t('player.mute')"
          :aria-label="player.volume === 0 ? t('player.unmute') : t('player.mute')"
          @click="toggleMute"
        >
          <Icon :name="player.volume === 0 ? 'volumeMute' : 'volume'" :size="15" />
        </button>
        <div class="vol-slider">
          <i class="vol-track" aria-hidden="true"></i>
          <i class="vol-fill" aria-hidden="true" :style="{ width: Math.round(player.volume * 100) + '%' }"></i>
          <input type="range" min="0" max="100" :value="Math.round(player.volume * 100)" :aria-label="t('player.volume')" @input="onVolume" />
        </div>
      </div>

      <div class="sleep-wrap" @mouseleave="sleepOpen = false">
        <button
          class="ly-icon-btn sleep-btn"
          :class="{ on: player.sleepPhase !== 'off' }"
          :title="sleepTitle" :aria-label="sleepTitle"
          :aria-expanded="sleepOpen"
          @click="toggleSleepMenu"
        >
          <Icon name="sleep" :size="15" />
          <span v-if="player.sleepPhase === 'counting'" class="sleep-left">{{ sleepLeftText }}</span>
          <span v-else-if="player.sleepPhase === 'ending'" class="sleep-left">{{ t('player.sleepEndShort') }}</span>
        </button>
        <div v-if="sleepOpen" class="sleep-menu ly-card">
          <button v-if="player.sleepPhase !== 'off'" type="button" class="off" @click="runSleep(() => cancelSleepTimer())">
            <Icon name="x" :size="14" /> {{ t('player.sleepOff') }}
          </button>
          <button
            v-for="m in SLEEP_PRESETS" :key="m" type="button"
            :class="{ on: player.sleepPhase === 'counting' && player.sleepMinutes === m }"
            @click="runSleep(() => armSleepTimer(m))"
          >
            <Icon name="clock" :size="14" /> {{ t('player.sleepMinutes', { n: m }) }}
          </button>
          <button
            type="button"
            :class="{ on: player.sleepPhase === 'ending' }"
            @click="runSleep(armSleepEndOfTrack)"
          >
            <Icon name="disc" :size="14" /> {{ t('player.sleepEndOfTrack') }}
          </button>
          <form class="sleep-custom" @submit.prevent="onSleepCustom">
            <input
              v-model="sleepCustom" type="number" min="1" :max="SLEEP_MAX_MINUTES" step="1"
              :placeholder="t('player.sleepCustomPlaceholder')"
              :aria-label="t('player.sleepCustomPlaceholder')"
            />
            <button type="submit">{{ t('player.sleepCustomConfirm') }}</button>
          </form>
        </div>
      </div>

      <button class="ly-icon-btn" :title="t('player.lyricsTitle')" :aria-label="t('player.lyricsTitle')" @click="openNow">
        <Icon name="quote" :size="15" />
      </button>

      <div class="more-wrap" @mouseleave="moreOpen = false">
        <button
          class="ly-icon-btn"
          :title="t('player.more')" :aria-label="t('player.more')"
          :aria-expanded="moreOpen"
          @click="moreOpen = !moreOpen; sleepOpen = false"
        >
          <Icon name="more" :size="15" />
        </button>
        <div v-if="moreOpen" class="more-menu ly-card">
          <button type="button" @click="runMore(openDesktopLyric)">
            <Icon name="layers" :size="15" /> {{ t('player.desktopLyric') }}
          </button>
          <button
            type="button" :class="{ on: player.desktopStage }"
            :aria-pressed="player.desktopStage"
            @click="runMore(toggleDesktopStage)"
          >
            <Icon name="wave" :size="15" /> {{ t('player.desktopStage') }}
          </button>
          <button type="button" @click="runMore(openMini)">
            <Icon name="external" :size="15" /> {{ t('player.miniPlayer') }}
          </button>
        </div>
      </div>
      <span v-if="eqActive" class="ly-tag eq-badge" :title="eqTitle" :aria-label="eqTitle">EQ</span>
      <span v-if="replayGainActive" class="ly-tag rg-badge" :title="rgTitle" :aria-label="rgTitle">RG</span>
      <span v-if="lyrics.items.length" class="ly-tag lyric-ok">LRC</span>
    </div>
  </footer>
</template>

<style scoped>
.pb {
  flex-shrink: 0; height: var(--player-h);
  display: grid; grid-template-columns: minmax(210px, 1fr) minmax(220px, 1.8fr) auto;
  align-items: center; gap: var(--sp-4);
  padding: 0 var(--sp-5);
  z-index: var(--z-player);
}

.left { display: flex; align-items: center; gap: 12px; min-width: 0; }
.thumb {
  width: 46px; height: 46px; flex-shrink: 0; border: 0; border-radius: 13px;
  overflow: hidden; background: var(--au-grad-3); color: #fff;
  display: flex; align-items: center; justify-content: center;
  cursor: pointer; box-shadow: var(--glow-accent);
}
.thumb.ph { background: linear-gradient(135deg, var(--glass-2), var(--accent-soft)); color: var(--ink-3); box-shadow: none; }
.thumb img { width: 100%; height: 100%; object-fit: cover; }
/* 播放态只加柔光环，不把封面由方变圆再旋转，避免暂停时形状跳变 */
.thumb.live { box-shadow: 0 0 0 2px var(--accent-line), var(--glow-accent); }
.tx { min-width: 0; flex: 1; }
.t { font-size: var(--fs-sm); font-weight: var(--fw-bold); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.a {
  margin-top: 2px; display: flex; align-items: center; gap: 6px; min-width: 0;
  font-size: var(--fs-xs); color: var(--ink-3);
}
.who { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.src-badge {
  flex-shrink: 0; max-width: 7em; overflow: hidden; text-overflow: ellipsis;
  cursor: pointer; font: inherit; letter-spacing: 0;
}
.src-badge:disabled { cursor: default; opacity: .7; }
.heart:disabled { opacity: .4; }
.heart.on { color: var(--au-3-ink); }
.ly-icon-btn.on { color: var(--au-1-ink); }

.center { display: flex; flex-direction: column; align-items: center; gap: 5px; min-width: 0; }
.ctl { display: flex; align-items: center; gap: 6px; }
.pp {
  width: 38px; height: 38px; flex-shrink: 0; border: 0; border-radius: 50%;
  background: var(--au-grad-btn); color: #fff; box-shadow: var(--glow-accent);
  display: inline-flex; align-items: center; justify-content: center;
  cursor: pointer; transition: transform var(--dur-1) var(--ease);
}
.pp:hover { transform: scale(1.06); }
.pp:active { transform: scale(.95); }
.qbadge {
  position: absolute; top: 0; right: 0;
  min-width: 16px; height: 16px; padding: 0 4px;
  border-radius: var(--r-full); background: var(--accent-soft); color: var(--au-1-ink);
  font-size: var(--fs-2xs); line-height: 16px; font-weight: var(--fw-bold);
}
.ly-icon-btn { position: relative; }

.scrub { display: flex; align-items: center; gap: 10px; width: 100%; max-width: 560px; }
.time { width: 38px; flex-shrink: 0; text-align: center; font-size: var(--fs-2xs); color: var(--ink-3); font-variant-numeric: tabular-nums; }
.track { position: relative; flex: 1; height: 14px; display: flex; align-items: center; cursor: pointer; }
.track:focus-visible { outline: 2px solid var(--accent-line); outline-offset: 3px; border-radius: var(--r-full); }
.track > i {
  position: relative; display: block; width: 0; height: 4px; border-radius: var(--r-full);
  background: var(--au-grad); transition: width .12s linear;
}
.track > i b {
  position: absolute; right: -4px; top: 50%; transform: translateY(-50%);
  width: 10px; height: 10px; border-radius: 50%; background: #fff;
  box-shadow: 0 1px 6px rgba(124, 92, 255, .35);
  opacity: 0; transition: opacity var(--dur-1);
}
.track:hover > i b { opacity: 1; }
.track::before {
  content: ""; position: absolute; left: 0; right: 0; height: 4px; border-radius: var(--r-full);
  background: var(--hairline-2);
}
.err { font-size: var(--fs-2xs); color: var(--danger-ink); max-width: 100%; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }

.right { display: flex; align-items: center; justify-content: flex-end; gap: 6px; min-width: 0; }
.mini-select {
  height: 26px; padding: 0 6px; border: 1px solid var(--hairline); border-radius: var(--r-sm);
  background: var(--glass-3); color: var(--ink-2); font-size: var(--fs-2xs);
  cursor: pointer;
}
.quality { width: 62px; }
.rate { width: 58px; }
.vol { display: flex; align-items: center; gap: 6px; color: var(--ink-3); flex-shrink: 0; }
/* 轨道保持 4px，输入框本身加高，方便按住拖动。音量换算仍是 value/100。 */
.vol-slider { position: relative; width: 140px; min-width: 140px; height: 28px; flex-shrink: 0; }
.vol-track, .vol-fill {
  position: absolute; left: 0; top: 50%; height: 4px; margin-top: -2px;
  border-radius: var(--r-full); pointer-events: none;
}
.vol-track { right: 0; background: var(--hairline-2); }
.vol-fill { background: var(--au-1); z-index: 1; }
.vol input {
  position: relative; z-index: 2;
  -webkit-appearance: none; appearance: none;
  width: 140px; min-width: 140px; height: 28px; flex-shrink: 0;
  margin: 0; padding: 0; background: transparent; cursor: pointer;
}
.vol input:focus-visible { outline: 2px solid var(--accent-line); outline-offset: 2px; border-radius: var(--r-full); }
.vol input::-webkit-slider-runnable-track {
  height: 4px; background: transparent; border: 0;
}
.vol input::-webkit-slider-thumb {
  -webkit-appearance: none; appearance: none;
  width: 12px; height: 12px; margin-top: -4px; border: 0; border-radius: 50%;
  background: #fff; box-shadow: 0 0 0 2px var(--au-1); cursor: pointer;
}
.vol input::-moz-range-track { height: 4px; background: transparent; border: 0; }
.vol input::-moz-range-thumb {
  width: 12px; height: 12px; border: 0; border-radius: 50%;
  background: #fff; box-shadow: 0 0 0 2px var(--au-1); cursor: pointer;
}
.lyric-ok { flex-shrink: 0; }
.eq-badge { flex-shrink: 0; color: var(--au-1-ink); }
.rg-badge { flex-shrink: 0; color: var(--au-1-ink); }
.more-wrap { position: relative; display: inline-flex; }
.more-menu {
  position: absolute; bottom: calc(100% + 8px); right: 0;
  min-width: 168px; padding: var(--sp-1);
  border-radius: var(--r-md); box-shadow: var(--shadow-pop);
  background: var(--surface-popover);
  backdrop-filter: blur(28px) saturate(140%);
  -webkit-backdrop-filter: blur(28px) saturate(140%);
  z-index: var(--z-popover);
  display: flex; flex-direction: column; gap: 2px;
}
.more-menu button {
  display: flex; align-items: center; gap: var(--sp-2);
  height: 34px; padding: 0 var(--sp-3); border: 0; border-radius: var(--r-sm);
  background: transparent; color: var(--ink-2); font-size: var(--fs-sm);
  text-align: left; cursor: pointer; white-space: nowrap;
}
.more-menu button:hover { background: var(--glass-3); color: var(--ink); }
.more-menu button.on { color: var(--au-1-ink); background: var(--accent-soft); }

.sleep-wrap { position: relative; display: inline-flex; }
.sleep-btn { width: auto; gap: 4px; padding: 0 6px; }
.sleep-btn.on { color: var(--au-1-ink); }
.sleep-left { font-size: var(--fs-2xs); font-variant-numeric: tabular-nums; white-space: nowrap; }
.sleep-menu {
  position: absolute; bottom: calc(100% + 8px); right: 0;
  min-width: 220px; padding: var(--sp-1);
  border-radius: var(--r-md); box-shadow: var(--shadow-pop);
  background: var(--surface-popover);
  backdrop-filter: blur(28px) saturate(140%);
  -webkit-backdrop-filter: blur(28px) saturate(140%);
  z-index: var(--z-popover);
  display: flex; flex-direction: column; gap: 2px;
}
.sleep-menu > button {
  display: flex; align-items: center; gap: var(--sp-2);
  height: 34px; padding: 0 var(--sp-3); border: 0; border-radius: var(--r-sm);
  background: transparent; color: var(--ink-2); font-size: var(--fs-sm);
  text-align: left; cursor: pointer; white-space: nowrap;
}
.sleep-menu > button:hover { background: var(--glass-3); color: var(--ink); }
.sleep-menu > button.on { color: var(--au-1-ink); background: var(--accent-soft); }
.sleep-menu > button.off { color: var(--danger-ink); }
/* 弹层与按钮之间 8px 的空隙也归属外层容器：鼠标慢慢移上去不会中途触发 mouseleave 把菜单关掉 */
.sleep-menu::after {
  content: ""; position: absolute; left: 0; right: 0; top: 100%; height: 8px;
}
.sleep-custom {
  display: flex; align-items: center; gap: 6px;
  padding: 4px var(--sp-2) var(--sp-1);
}
.sleep-custom input {
  flex: 1; min-width: 0; height: 30px; padding: 0 8px;
  border: 1px solid var(--hairline); border-radius: var(--r-sm);
  background: var(--glass-3); color: var(--ink); font-size: var(--fs-sm);
}
.sleep-custom button {
  height: 30px; padding: 0 10px; border: 0; border-radius: var(--r-sm);
  background: var(--au-grad-btn); color: #fff; font-size: var(--fs-sm); cursor: pointer;
  white-space: nowrap;
}

@media (max-width: 1180px) {
  .pb { grid-template-columns: minmax(190px, 1fr) minmax(200px, 1.5fr) auto; gap: var(--sp-3); }
  .mini-select.rate { display: none; }
  .vol-slider, .vol input { width: 92px; min-width: 92px; }
  .right { gap: 4px; }
}
@media (max-width: 1020px) {
  /* 窄屏只隐藏滑杆，保留静音按钮，避免喇叭变成死控件 */
  .vol-slider, .vol input { display: none; }
  .pb { grid-template-columns: minmax(150px, 1fr) minmax(170px, 1.4fr) auto; }
}
@media (max-width: 920px) {
  .mini-select.quality { display: none; }
}
</style>