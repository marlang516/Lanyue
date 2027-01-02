<script setup lang="ts">
import { computed, onMounted } from 'vue';
import {
  settings, TABS, loadSettings, setTab, builtinPlatforms,
  chooseTheme, chooseLanguage, chooseQuality, changeVolume, changeRate,
  changeHandoff, changeGapless, changeCoverParticles, changeSpectrumAtmosphere, changeHeartbeat, changeLyricOffset, chooseSaveDir,
  toggleCookieEditor, saveCookie, verifyCookie, clearCookie, openLogin,
  saveTemplate, deleteTemplate, activateTemplate,
  exportData, exportDiagnostics, importData, checkUpdate, downloadUpdate, restartInstall,
  changeBetaUpdates,
  saveWebdav, syncWebdav, cancelWebdavSync, runSourceProbe, cancelSourceProbe,
  importUserSource, removeUserSource, toggleUserSource, pickUserSourceFile, installCatalogSource, refreshSourceCatalog, setProxySearchEnabled,
  saveScrobble, changeScrobbleEnabled, connectLastfm, finishLastfmAuth, disconnectLastfm,
  connectListenbrainz, disconnectListenbrainz, openScrobbleLink,
} from '../stores/settings';
import { platformName } from '../core/format';
import type { PlatformInfo } from '../stores/types';
import { ui } from '../stores/ui';
import {
  player, eqPresetName, applyEqPreset, setEqBand, setEqBypass, resetEq, setReplayGainMode,
} from '../stores/player';
import { EQ_PRESET_NAMES, EQ_BAND_LABELS, EQ_GAIN_MIN, EQ_GAIN_MAX, EQ_PRESET_CUSTOM } from '../core/eq';
import {
  lyrics, lyricLook, setLyricFontSize, setLyricFontFamily, setDesktopLyricLayout, setImmersiveLyricMode,
} from '../stores/lyrics';
import { lyricFontStack } from '../../../shared/lyricLook.mjs';
import { REPLAY_GAIN_MODES } from '../core/replayGain';
import { promptDialog } from '../core/dialog';
import { t } from '../core/i18n';
import Icon from '../components/common/Icon.vue';
import McpPanel from '../components/settings/McpPanel.vue';

onMounted(loadSettings);

const RATES = [0.5, 0.75, 1, 1.25, 1.5, 2];

/** 歌词字号档位（百分比，与 shared/lyricLook.mjs 的 5% 档对齐） */
const LYRIC_SIZES = [
  { value: 85, labelKey: 'settings.playback.lyricSizeSmall' },
  { value: 100, labelKey: 'settings.playback.lyricSizeNormal' },
  { value: 120, labelKey: 'settings.playback.lyricSizeLarge' },
  { value: 140, labelKey: 'settings.playback.lyricSizeHuge' },
];
/** 歌词字体族（id 进 shared/lyricLook.mjs，落到系统字体栈） */
const LYRIC_FAMILIES = [
  { id: 'default', labelKey: 'settings.playback.lyricFontDefault' },
  { id: 'sans', labelKey: 'settings.playback.lyricFontSans' },
  { id: 'serif', labelKey: 'settings.playback.lyricFontSerif' },
  { id: 'kai', labelKey: 'settings.playback.lyricFontKai' },
  { id: 'round', labelKey: 'settings.playback.lyricFontRound' },
];
/** 桌面歌词版式：单行 / 双行 / 滚动 */
const DESKTOP_LAYOUTS = [
  { id: 'single', labelKey: 'settings.playback.desktopLayoutSingle' },
  { id: 'double', labelKey: 'settings.playback.desktopLayoutDouble' },
  { id: 'scroll', labelKey: 'settings.playback.desktopLayoutScroll' },
];
/** 全屏沉浸歌词模式：纯歌词 / 星尘舞台 */
const IMMERSIVE_MODES = [
  { id: 'lyrics', labelKey: 'settings.playback.immersiveModeLyrics' },
  { id: 'starlight', labelKey: 'settings.playback.immersiveModeStarlight' },
];
function lyricFontPreview(id: string): string {
  return lyricFontStack(id);
}

/**
 * 当前音质 → 词典文案。
 * core/format.ts 的 qualityLabel 返回中文（那个文件不归本任务改），
 * 这里就地映射到词典，英文界面才不会漏中文。
 */
const qualityText = computed(() => {
  const raw = String(player.quality || '');
  const q = raw.toLowerCase();
  if (q === 'hq') return t('settings.playback.qualityHq');
  if (q === 'lossless') return t('settings.playback.qualityLossless');
  if (q === 'standard') return t('settings.playback.qualityStandard');
  return raw || t('settings.playback.qualityStandard');
});

async function newTemplate() {
  const name = await promptDialog({
    title: t('settings.general.templateNewTitle'),
    inputLabel: t('settings.general.templateNameLabel'),
    placeholder: t('settings.general.templateNamePlaceholder'),
  });
  if (!name) return;
  const path = await promptDialog({
    title: t('settings.general.templateFormatTitle'),
    inputLabel: t('settings.general.templateFormatLabel'),
    placeholder: '{artist}/{album}/{title}.{ext}',
  });
  if (!path) return;
  await saveTemplate({ name: name.trim(), path: path.trim() });
}

function cookieState(p: PlatformInfo) {
  return !!(settings.cookies && settings.cookies[p.id]);
}

/** 账号页只显示脱敏片段（界面提示已承诺），完整值仅在用户主动粘贴的编辑框内可见 */
function maskCookie(raw: string | undefined): string {
  const s = String(raw || '').trim();
  if (!s) return '';
  if (s.length <= 10) return '••••';
  return `${s.slice(0, 6)}…${s.slice(-4)}`;
}

/** WebDAV 上次同步时间：按当前界面语言格式化，从未同步时显示词条 */
const webdavLastSyncText = computed(() => (
  settings.webdav.lastSyncAt
    ? new Date(settings.webdav.lastSyncAt).toLocaleString(ui.lang === 'en' ? 'en-US' : ui.lang === 'zh-Hant' ? 'zh-TW' : 'zh-CN')
    : t('settings.advanced.webdavNeverSynced')
));

/** 音量滑杆：取值按 HTMLInputElement 收窄 */
function onVolumeInput(e: Event) {
  if (e.target instanceof HTMLInputElement) changeVolume(e.target.value);
}

/** 能力位 → 本地化标签；未知能力原样展示 */
const SOURCE_CAP_LABEL_KEYS: Readonly<Record<string, string>> = {
  search: 'settings.sources.capSearch',
  getUrl: 'settings.sources.capUrl',
  lyrics: 'settings.sources.capLyrics',
  lyricsByTitle: 'settings.sources.capLyrics',
  album: 'settings.sources.capAlbum',
  albumSongs: 'settings.sources.capAlbum',
  singer: 'settings.sources.capSinger',
  singerSongs: 'settings.sources.capSinger',
  singerAlbums: 'settings.sources.capSinger',
  linkDetail: 'settings.sources.capLink',
  cookie: 'settings.sources.capCookie',
  playlistSongs: 'settings.sources.capPlaylist',
  playlistDetail: 'settings.sources.capPlaylist',
  topList: 'settings.sources.capDiscover',
  recommendPlaylists: 'settings.sources.capDiscover',
  categoryPlaylists: 'settings.sources.capDiscover',
  newSongs: 'settings.sources.capDiscover',
  radioStations: 'settings.sources.capDiscover',
  hotSingers: 'settings.sources.capDiscover',
  ranking: 'settings.sources.capDiscover',
};
function sourceCapLabel(cap: string): string {
  const key = SOURCE_CAP_LABEL_KEYS[cap];
  return key ? t(key) : cap;
}

const EQ_PRESET_LABEL_KEYS: Readonly<Record<string, string>> = {
  flat: 'settings.playback.eqPreset.flat',
  pop: 'settings.playback.eqPreset.pop',
  rock: 'settings.playback.eqPreset.rock',
  classic: 'settings.playback.eqPreset.classic',
  vocal: 'settings.playback.eqPreset.vocal',
  dance: 'settings.playback.eqPreset.dance',
  jazz: 'settings.playback.eqPreset.jazz',
  bass: 'settings.playback.eqPreset.bass',
};
function eqPresetLabel(name: string): string {
  const key = EQ_PRESET_LABEL_KEYS[name];
  return key ? t(key) : name;
}
function onEqBand(index: number, e: Event) {
  if (e.target instanceof HTMLInputElement) setEqBand(index, Number(e.target.value));
}

const REPLAY_GAIN_LABEL_KEYS: Readonly<Record<string, string>> = {
  track: 'settings.playback.replayGainTrack',
  album: 'settings.playback.replayGainAlbum',
  smart: 'settings.playback.replayGainSmart',
};
function replayGainLabel(mode: string): string {
  if (mode === 'off') return t('settings.playback.off');
  const key = REPLAY_GAIN_LABEL_KEYS[mode];
  return key ? t(key) : mode;
}

</script>

<template>
  <div class="stv">
    <aside class="side ly-card">
      <h2>{{ t('settings.title') }}</h2>
      <button
        v-for="tab in TABS" :key="tab.id"
        class="navb" :class="{ on: settings.tab === tab.id }"
        @click="setTab(tab.id)"
      >
        <Icon :name="tab.icon" :size="16" />
        <span>{{ t(tab.labelKey) }}</span>
      </button>
      <div class="foot">
        <span>{{ t('app.title') }} {{ settings.version || ui.appVersion || 'v2' }}</span>
        <small>{{ t('settings.general.rebuiltUi') }}</small>
      </div>
    </aside>

    <section class="body ly-card">
      <div v-if="settings.loading" class="skels">
        <div v-for="n in 5" :key="n" class="ly-skeleton" style="height: 56px"></div>
      </div>

      <!-- 外观 -->
      <template v-else-if="settings.tab === 'appearance'">
        <h3>{{ t('settings.appearance') }}</h3>
        <p class="hint">{{ t('settings.appearance.hint') }}</p>

        <div class="group">
          <h4>{{ t('settings.general.theme') }}</h4>
          <div class="cards two">
            <button class="opt" :class="{ on: ui.theme === 'light' }" :aria-pressed="ui.theme === 'light'" @click="chooseTheme('light')">
              <span class="swatch light"></span>
              <b>{{ t('settings.general.theme.light') }}</b>
              <small>{{ t('settings.appearance.lightDesc') }}</small>
            </button>
            <button class="opt" :class="{ on: ui.theme === 'dark' }" :aria-pressed="ui.theme === 'dark'" @click="chooseTheme('dark')">
              <span class="swatch dark"></span>
              <b>{{ t('settings.appearance.dark') }}</b>
              <small>{{ t('settings.appearance.darkDesc') }}</small>
            </button>
          </div>
        </div>

        <div class="group">
          <h4>{{ t('settings.appearance.languageTitle') }}</h4>
          <div class="row">
            <button class="ly-btn" :class="{ 'ly-btn-primary': ui.lang === 'zh' }" :aria-pressed="ui.lang === 'zh'" @click="chooseLanguage('zh')">{{ t('settings.appearance.langZh') }}</button>
            <button class="ly-btn" :class="{ 'ly-btn-primary': ui.lang === 'zh-Hant' }" :aria-pressed="ui.lang === 'zh-Hant'" @click="chooseLanguage('zh-Hant')">{{ t('settings.appearance.langZhHant') }}</button>
            <button class="ly-btn" :class="{ 'ly-btn-primary': ui.lang === 'en' }" :aria-pressed="ui.lang === 'en'" @click="chooseLanguage('en')">{{ t('settings.appearance.langEn') }}</button>
          </div>
        </div>
      </template>

      <!-- 播放 -->
      <template v-else-if="settings.tab === 'playback'">
        <h3>{{ t('settings.playback') }}</h3>
        <p class="hint">{{ t('settings.playback.hint') }}</p>

        <div class="group">
          <h4>{{ t('settings.general.defaultQuality') }}</h4>
          <div class="row">
            <button class="ly-btn" :class="{ 'ly-btn-primary': player.quality === 'standard' }" :aria-pressed="player.quality === 'standard'" @click="chooseQuality('standard')">{{ t('settings.policy.q.standard') }}</button>
            <button class="ly-btn" :class="{ 'ly-btn-primary': player.quality === 'hq' }" :aria-pressed="player.quality === 'hq'" @click="chooseQuality('hq')">{{ t('settings.policy.q.hq') }}</button>
            <button class="ly-btn" :class="{ 'ly-btn-primary': player.quality === 'lossless' }" :aria-pressed="player.quality === 'lossless'" @click="chooseQuality('lossless')">{{ t('settings.policy.q.lossless') }}</button>
          </div>
          <p class="hint">{{ t('settings.playback.currentQuality', { q: qualityText }) }}</p>
        </div>

        <div class="group">
          <h4>{{ t('settings.playback.volume') }}</h4>
          <div class="row sl">
            <input type="range" min="0" max="100" :value="Math.round(player.volume * 100)" :aria-label="t('settings.playback.volume')" @input="onVolumeInput" />
            <span class="val">{{ Math.round(player.volume * 100) }}%</span>
          </div>
        </div>

        <div class="group eq-panel">
          <h4>{{ t('settings.playback.eq') }}</h4>
          <p class="hint">{{ t('settings.playback.eqHint') }}</p>
          <div class="row eq-presets" role="group" :aria-label="t('settings.playback.eqPresetLabel')">
            <button
              v-for="name in EQ_PRESET_NAMES" :key="name"
              class="ly-btn ly-btn-sm"
              :class="{ 'ly-btn-primary': eqPresetName === name }"
              :aria-pressed="eqPresetName === name"
              @click="applyEqPreset(name)"
            >{{ eqPresetLabel(name) }}</button>
            <span v-if="eqPresetName === EQ_PRESET_CUSTOM" class="ly-tag">{{ t('settings.playback.eqCustom') }}</span>
          </div>
          <div class="eq-bands" role="group" :aria-label="t('settings.playback.eqBandsLabel')">
            <label v-for="(band, i) in EQ_BAND_LABELS" :key="band" class="eq-band">
              <span class="eq-freq">{{ band }}</span>
              <input
                type="range" :min="EQ_GAIN_MIN" :max="EQ_GAIN_MAX" step="1"
                :value="player.eqGains[i]" :aria-label="band"
                @input="onEqBand(i, $event)"
              />
              <span class="val">{{ player.eqGains[i] > 0 ? '+' : '' }}{{ player.eqGains[i] }} dB</span>
            </label>
          </div>
          <div class="row">
            <div class="ly-seg toggle" role="group" :aria-label="t('settings.playback.eqBypass')">
              <button
                :class="{ on: !player.eqBypass }"
                :aria-pressed="!player.eqBypass"
                @click="setEqBypass(false)"
              >{{ t('settings.playback.on') }}</button>
              <button
                :class="{ on: player.eqBypass }"
                :aria-pressed="player.eqBypass"
                @click="setEqBypass(true)"
              >{{ t('settings.playback.eqBypass') }}</button>
            </div>
            <button class="ly-btn ly-btn-sm" @click="resetEq()">{{ t('settings.playback.eqReset') }}</button>
          </div>
          <p class="hint">{{ t('settings.playback.eqBypassHint') }}</p>
        </div>

        <div class="group rg-panel">
          <h4>{{ t('settings.playback.replayGain') }}</h4>
          <p class="hint">{{ t('settings.playback.replayGainHint') }}</p>
          <div class="ly-seg toggle" role="group" :aria-label="t('settings.playback.replayGain')">
            <button
              v-for="mode in REPLAY_GAIN_MODES" :key="mode"
              :class="{ on: player.replayGainMode === mode }"
              :aria-pressed="player.replayGainMode === mode"
              @click="setReplayGainMode(mode)"
            >{{ replayGainLabel(mode) }}</button>
          </div>
        </div>

        <!-- 单源交接：生产切歌始终硬切，交叉时长偏好仅内部兼容保留，不在界面暴露。 -->
        <div class="group">
          <h4>{{ t('settings.playback.handoff') }}</h4>
          <p class="hint">{{ t('settings.playback.handoffHint') }}</p>
          <div class="ly-seg toggle" role="group" :aria-label="t('settings.playback.handoff')">
            <button
              :class="{ on: !player.singleSourceHandoff }"
              :aria-pressed="!player.singleSourceHandoff"
              @click="changeHandoff(false)"
            >{{ t('settings.playback.off') }}</button>
            <button
              :class="{ on: player.singleSourceHandoff }"
              :aria-pressed="player.singleSourceHandoff"
              @click="changeHandoff(true)"
            >{{ t('settings.playback.on') }}</button>
          </div>
        </div>

        <!-- 无缝播放：列表内自动连播时在曲末交界点接上下一首，默认开。 -->
        <div class="group">
          <h4>{{ t('settings.playback.gapless') }}</h4>
          <p class="hint">{{ t('settings.playback.gaplessHint') }}</p>
          <div class="ly-seg toggle" role="group" :aria-label="t('settings.playback.gapless')">
            <button
              :class="{ on: !player.gaplessEnabled }"
              :aria-pressed="!player.gaplessEnabled"
              @click="changeGapless(false)"
            >{{ t('settings.playback.off') }}</button>
            <button
              :class="{ on: player.gaplessEnabled }"
              :aria-pressed="player.gaplessEnabled"
              @click="changeGapless(true)"
            >{{ t('settings.playback.on') }}</button>
          </div>
        </div>

        <!-- 封面微尘：默认关闭，只在正在出声时叠在现有舞台上。 -->
        <div class="group">
          <h4>{{ t('settings.playback.coverDust') }}</h4>
          <p class="hint">{{ t('settings.playback.coverDustHint') }}</p>
          <div class="ly-seg toggle" role="group" :aria-label="t('settings.playback.coverDust')">
            <button
              :class="{ on: !player.coverParticles }"
              :aria-pressed="!player.coverParticles"
              @click="changeCoverParticles(false)"
            >{{ t('settings.playback.off') }}</button>
            <button
              :class="{ on: player.coverParticles }"
              :aria-pressed="player.coverParticles"
              @click="changeCoverParticles(true)"
            >{{ t('settings.playback.on') }}</button>
          </div>
        </div>

        <!-- 舞台频谱：默认关闭，只在正在出声时叠在现有舞台上。 -->
        <div class="group">
          <h4>{{ t('settings.playback.stageSpectrum') }}</h4>
          <p class="hint">{{ t('settings.playback.stageSpectrumHint') }}</p>
          <div class="ly-seg toggle" role="group" :aria-label="t('settings.playback.stageSpectrum')">
            <button
              :class="{ on: !player.spectrumAtmosphere }"
              :aria-pressed="!player.spectrumAtmosphere"
              @click="changeSpectrumAtmosphere(false)"
            >{{ t('settings.playback.off') }}</button>
            <button
              :class="{ on: player.spectrumAtmosphere }"
              :aria-pressed="player.spectrumAtmosphere"
              @click="changeSpectrumAtmosphere(true)"
            >{{ t('settings.playback.on') }}</button>
          </div>
        </div>

        <!-- 心动模式：队列播完后自动续播相似歌曲，与其它布尔设置共用同一套分段开关 -->
        <div class="group">
          <h4>{{ t('settings.general.heartbeat') }}</h4>
          <div class="ly-seg toggle" role="group" :aria-label="t('settings.general.heartbeat')">
            <button
              :class="{ on: !settings.heartbeatEnabled }"
              :aria-pressed="!settings.heartbeatEnabled"
              @click="changeHeartbeat(false)"
            >{{ t('settings.playback.off') }}</button>
            <button
              :class="{ on: settings.heartbeatEnabled }"
              :aria-pressed="settings.heartbeatEnabled"
              @click="changeHeartbeat(true)"
            >{{ t('settings.playback.on') }}</button>
          </div>
        </div>

        <div class="group">
          <!-- 播放速度 -->
          <h4>{{ t('settings.playback.speed') }}</h4>
          <div class="row">
            <button v-for="r in RATES" :key="r" class="ly-btn ly-btn-sm" :class="{ 'ly-btn-primary': player.rate === r }" @click="changeRate(r)">{{ r }}x</button>
          </div>
        </div>

        <div class="group">
          <h4>{{ t('settings.playback.lyricOffset') }}</h4>
          <div class="row">
            <button class="ly-btn ly-btn-sm" @click="changeLyricOffset(-500)">-0.5s</button>
            <span class="val">{{ (lyrics.offsetMs / 1000).toFixed(1) }}s</span>
            <button class="ly-btn ly-btn-sm" @click="changeLyricOffset(500)">+0.5s</button>
            <span class="hint">{{ t('settings.playback.lyricOffsetHint') }}</span>
          </div>
        </div>

        <div class="group">
          <h4>{{ t('settings.playback.lyricStyle') }}</h4>
          <p class="hint">{{ t('settings.playback.lyricStyleHint') }}</p>
          <div class="row" role="group" :aria-label="t('settings.playback.lyricFontSize')">
            <button
              v-for="opt in LYRIC_SIZES" :key="opt.value"
              class="ly-btn ly-btn-sm"
              :class="{ 'ly-btn-primary': lyricLook.fontSize === opt.value }"
              :aria-pressed="lyricLook.fontSize === opt.value"
              @click="setLyricFontSize(opt.value)"
            >{{ t(opt.labelKey) }}</button>
          </div>
          <div class="row" role="group" :aria-label="t('settings.playback.lyricFontFamily')">
            <button
              v-for="opt in LYRIC_FAMILIES" :key="opt.id"
              class="ly-btn ly-btn-sm"
              :class="{ 'ly-btn-primary': lyricLook.fontFamily === opt.id }"
              :aria-pressed="lyricLook.fontFamily === opt.id"
              :style="{ fontFamily: lyricFontPreview(opt.id) }"
              @click="setLyricFontFamily(opt.id)"
            >{{ t(opt.labelKey) }}</button>
          </div>
        </div>

        <div class="group">
          <h4>{{ t('settings.playback.immersiveMode') }}</h4>
          <p class="hint">{{ t('settings.playback.immersiveModeHint') }}</p>
          <div class="ly-seg toggle" role="group" :aria-label="t('settings.playback.immersiveMode')">
            <button
              v-for="opt in IMMERSIVE_MODES" :key="opt.id"
              :class="{ on: lyricLook.immersiveMode === opt.id }"
              :aria-pressed="lyricLook.immersiveMode === opt.id"
              @click="setImmersiveLyricMode(opt.id)"
            >{{ t(opt.labelKey) }}</button>
          </div>
        </div>

        <div class="group">
          <h4>{{ t('settings.playback.desktopLyricLayout') }}</h4>
          <p class="hint">{{ t('settings.playback.desktopLyricLayoutHint') }}</p>
          <div class="ly-seg toggle" role="group" :aria-label="t('settings.playback.desktopLyricLayout')">
            <button
              v-for="opt in DESKTOP_LAYOUTS" :key="opt.id"
              :class="{ on: lyricLook.desktopLayout === opt.id }"
              :aria-pressed="lyricLook.desktopLayout === opt.id"
              @click="setDesktopLyricLayout(opt.id)"
            >{{ t(opt.labelKey) }}</button>
          </div>
        </div>
      </template>

      <!-- 下载 -->
      <template v-else-if="settings.tab === 'download'">
        <h3>{{ t('settings.download') }}</h3>

        <div class="group">
          <h4>{{ t('settings.general.downloadDir') }}</h4>
          <div class="row">
            <span class="path">{{ settings.saveDir || settings.defaultDir || t('settings.download.dirNotSet') }}</span>
            <button class="ly-btn" @click="chooseSaveDir">{{ t('settings.download.chooseDir') }}</button>
          </div>
        </div>

        <div class="group">
          <h4>{{ t('settings.download.templateTitle') }}</h4>
          <div class="tpls">
            <div v-for="tpl in settings.templates" :key="tpl.id" class="tpl" :class="{ on: settings.activeTemplate === tpl.id }">
              <div class="tpltx">
                <b>{{ tpl.name }}</b>
                <small>{{ tpl.subpath || tpl.path }}</small>
              </div>
              <button v-if="settings.activeTemplate !== tpl.id" class="ly-btn ly-btn-sm" @click="activateTemplate(tpl.id)">{{ t('settings.download.setDefault') }}</button>
              <span v-else class="ly-tag ly-tag-ok">{{ t('settings.download.defaultBadge') }}</span>
              <button class="ly-btn ly-btn-sm ly-btn-danger" @click="deleteTemplate(tpl.id)">{{ t('pl.card.delete') }}</button>
            </div>
            <div v-if="!settings.templates.length" class="hint">{{ t('settings.download.noTemplates') }}</div>
          </div>
          <div class="row">
            <button class="ly-btn ly-btn-primary" @click="newTemplate"><Icon name="plus" :size="14" /> {{ t('settings.general.newTemplate') }}</button>
          </div>
        </div>

        </template>

      <!-- 账号 -->
      <template v-else-if="settings.tab === 'accounts'">
        <h3>{{ t('settings.accounts.cookieTitle') }}</h3>
        <p class="hint">{{ t('settings.accounts.cookieHint') }}</p>

        <!-- 源可用性实测（R-06）：主动探测入口 + 逐源结果 -->
        <div class="group">
          <h4>{{ t('settings.accounts.probeTitle') }}</h4>
          <p class="hint">{{ t('settings.accounts.probeHint') }}</p>
          <div class="row">
            <button class="ly-btn" :disabled="settings.probeBusy" @click="runSourceProbe">
              <Icon name="refresh" :size="14" :class="{ spin: settings.probeBusy }" />
              {{ settings.probeBusy ? t('settings.accounts.probeRunning') : t('settings.accounts.probeRun') }}
            </button>
            <button v-if="settings.probeBusy" class="ly-btn ly-btn-danger" @click="cancelSourceProbe">
              {{ t('settings.accounts.probeCancel') }}
            </button>
          </div>
          <div v-if="settings.probeResults.length" class="row wrap">
            <span
              v-for="p in settings.probeResults" :key="p.source"
              class="ly-tag" :class="p.ok ? 'ly-tag-ok' : 'ly-tag-danger'"
            >{{ platformName(p.source) }} · {{ p.ok ? t('settings.accounts.probeOk') : t('settings.accounts.probeFail') }}</span>
          </div>
          <p v-if="settings.probeMsg" class="hint">{{ settings.probeMsg }}</p>
        </div>

        <div class="accounts">
          <div v-for="p in builtinPlatforms" :key="p.id" class="acc">
            <div class="acc-head">
              <div class="acc-name">
                <b>{{ p.name }}</b>
                <span class="ly-tag" :class="cookieState(p) ? 'ly-tag-ok' : ''">{{ cookieState(p) ? t('settings.accounts.loggedIn') : t('settings.accounts.notLoggedIn') }}</span>
              </div>
              <div class="acc-acts">
                <button v-if="!cookieState(p)" class="ly-btn ly-btn-sm" :disabled="settings.busy === p.id" @click="openLogin(p.id)">{{ t('settings.accounts.loginGet') }}</button>
                <button class="ly-btn ly-btn-sm" @click="toggleCookieEditor(p.id)">{{ t('settings.accounts.pasteCookie') }}</button>
                <button v-if="cookieState(p)" class="ly-btn ly-btn-sm ly-btn-danger" @click="clearCookie(p.id)">{{ t('settings.accounts.clear') }}</button>
              </div>
            </div>
            <div v-if="cookieState(p)" class="acc-cookie">{{ maskCookie(settings.cookies[p.id]) }}</div>

            <div v-if="settings.cookieOpen[p.id]" class="editor">
              <textarea v-model="settings.cookieDraft[p.id]" class="ly-input cookiebox" rows="4" :placeholder="t('settings.accounts.cookiePlaceholder')"></textarea>
              <div class="row">
                <button class="ly-btn ly-btn-primary ly-btn-sm" :disabled="settings.busy === p.id" @click="saveCookie(p.id)">{{ t('settings.accounts.save') }}</button>
                <button class="ly-btn ly-btn-sm" :disabled="settings.busy === p.id" @click="verifyCookie(p.id)">{{ t('settings.accounts.verify') }}</button>
              </div>
            </div>
          </div>
        </div>
      </template>

      <!-- 音源插件：内置源 + 用户导入源 -->
      <template v-else-if="settings.tab === 'sources'">
        <h3>{{ t('settings.sources.title') }}</h3>
        <p class="hint">{{ t('settings.sources.hint') }}</p>

        <div class="group">
          <h4>{{ t('settings.sources.proxySearchLabel') }}</h4>
          <p class="hint">{{ t('settings.sources.proxySearchHint') }}</p>
          <div class="ly-seg toggle" role="group" :aria-label="t('settings.sources.proxySearchLabel')">
            <button
              :class="{ on: !settings.sourcePlugins.proxySearchEnabled }"
              :aria-pressed="!settings.sourcePlugins.proxySearchEnabled"
              @click="setProxySearchEnabled(false)"
            >{{ t('settings.playback.off') }}</button>
            <button
              :class="{ on: settings.sourcePlugins.proxySearchEnabled }"
              :aria-pressed="settings.sourcePlugins.proxySearchEnabled"
              @click="setProxySearchEnabled(true)"
            >{{ t('settings.playback.on') }}</button>
          </div>
        </div>

        <div class="group">
          <h4>{{ t('settings.sources.builtinTitle') }}</h4>
          <div class="accounts">
            <div v-for="s in settings.sourcePlugins.builtin" :key="s.id" class="acc">
              <div class="acc-head">
                <div class="acc-name">
                  <b>{{ platformName(s.id) }}</b>
                  <span class="ly-tag ly-tag-ok">{{ t('settings.sources.builtinBadge') }}</span>
                </div>
                <div class="acc-acts">
                  <span v-for="c in s.caps" :key="c" class="ly-tag">{{ sourceCapLabel(c) }}</span>
                </div>
              </div>
            </div>
            <div v-if="!settings.sourcePlugins.builtin.length" class="hint">{{ t('settings.sources.emptyBuiltin') }}</div>
          </div>
        </div>

        <div class="group">
          <h4>{{ t('settings.sources.catalogTitle') }}</h4>
          <p class="hint">{{ t('settings.sources.catalogHint') }}</p>
          <div class="row wrap">
            <button class="ly-btn ly-btn-sm" :disabled="!!settings.sourceCatalogBusy" @click="refreshSourceCatalog">
              {{ t('settings.sources.catalogRefresh') }}
            </button>
          </div>
          <div class="accounts">
            <div v-for="c in settings.sourcePlugins.catalog" :key="c.id" class="acc">
              <div class="acc-head">
                <div class="acc-name">
                  <b>{{ c.name }}</b>
                  <span class="ly-tag ly-tag-ok">{{ t('settings.sources.lxBadge') }}</span>
                  <span class="ly-tag" :class="c.installed && c.enabled ? 'ly-tag-ok' : ''">
                    {{ c.installed ? (c.enabled ? t('settings.sources.catalogInstalledTag') : t('settings.sources.catalogInstalledDisabled')) : t('settings.sources.catalogNotInstalled') }}
                  </span>
                </div>
                <div class="acc-acts">
                  <button
                    class="ly-btn ly-btn-sm"
                    :class="c.installed ? '' : 'ly-btn-primary'"
                    :disabled="!!settings.sourceCatalogBusy"
                    @click="installCatalogSource(c.id)"
                  >
                    {{ settings.sourceCatalogBusy === c.id
                      ? t('settings.sources.importing')
                      : (c.installed ? t('settings.sources.catalogUpdate') : t('settings.sources.catalogInstall')) }}
                  </button>
                </div>
              </div>
              <div class="row wrap">
                <span v-for="pf in c.platforms" :key="pf" class="ly-tag">{{ pf }}</span>
                <span class="ly-tag">{{ c.author }}</span>
                <span class="ly-tag">{{ c.repo }}</span>
              </div>
              <p class="hint">{{ c.description }}</p>
            </div>
            <div v-if="!settings.sourcePlugins.catalog.length" class="hint">{{ t('settings.sources.catalogEmpty') }}</div>
          </div>
        </div>

        <div class="group">
          <h4>{{ t('settings.sources.userTitle') }}</h4>
          <p class="hint">{{ t('settings.sources.userHint') }}</p>
          <div class="accounts">
            <div v-for="u in settings.sourcePlugins.user" :key="u.id" class="acc">
              <div class="acc-head">
                <div class="acc-name">
                  <b>{{ u.name }}</b>
                  <span class="ly-tag">{{ u.kind === 'lx' ? t('settings.sources.lxBadge') : t('settings.sources.localFormatBadge') }}</span>
                  <span v-if="u.kind === 'lx'" class="ly-tag" :class="u.searchable ? 'ly-tag-ok' : ''">
                    {{ u.searchable ? t('settings.sources.lxSearchable') : t('settings.sources.lxUrlOnly') }}
                  </span>
                  <span class="ly-tag">{{ u.id }} v{{ u.version }}</span>
                  <span class="ly-tag" :class="u.active ? 'ly-tag-ok' : (u.enabled ? 'ly-tag-danger' : '')">
                    {{ u.active ? t('settings.sources.statusActive') : (u.enabled ? t('settings.sources.statusError') : t('settings.sources.statusDisabled')) }}
                  </span>
                </div>
                <div class="acc-acts">
                  <button class="ly-btn ly-btn-sm" @click="toggleUserSource(u.id, !u.enabled)">
                    {{ u.enabled ? t('settings.sources.disable') : t('settings.sources.enable') }}
                  </button>
                  <button class="ly-btn ly-btn-sm ly-btn-danger" @click="removeUserSource(u.id)">{{ t('settings.sources.remove') }}</button>
                </div>
              </div>
              <div class="row wrap">
                <span v-for="c in u.caps" :key="c" class="ly-tag">{{ sourceCapLabel(c) }}</span>
                <span v-for="pf in (u.platforms || [])" :key="pf" class="ly-tag">{{ pf }}</span>
                <span v-for="o in u.origins" :key="o" class="ly-tag">{{ o }}</span>
                <span v-if="u.author" class="ly-tag">{{ u.author }}</span>
                <span v-if="u.repo" class="ly-tag">{{ u.repo }}</span>
              </div>
              <p v-if="u.error" class="hint">{{ u.error }}</p>
            </div>
            <div v-if="!settings.sourcePlugins.user.length" class="hint">{{ t('settings.sources.emptyUser') }}</div>
          </div>
        </div>

        <div class="group">
          <h4>{{ t('settings.sources.importTitle') }}</h4>
          <p class="hint">{{ t('settings.sources.importHint') }}</p>
          <textarea
            v-model="settings.sourceDraft"
            class="ly-input"
            rows="10"
            spellcheck="false"
            :placeholder="t('settings.sources.importPlaceholder')"
          ></textarea>
          <div class="row wrap">
            <button class="ly-btn ly-btn-primary" :disabled="settings.sourceBusy" @click="importUserSource">
              <Icon name="upload" :size="14" />
              {{ settings.sourceBusy ? t('settings.sources.importing') : t('settings.sources.importButton') }}
            </button>
            <button class="ly-btn ly-btn-sm" :disabled="settings.sourceBusy" @click="pickUserSourceFile">
              {{ t('settings.sources.pickFile') }}
            </button>
          </div>
          <p v-if="settings.sourceMsg" class="hint">{{ settings.sourceMsg }}</p>
          <p class="hint">{{ t('settings.sources.complianceHint') }}</p>
        </div>
      </template>

      <!-- 听歌记录 -->
      <template v-else-if="settings.tab === 'scrobble'">
        <h3>{{ t('settings.scrobble') }}</h3>
        <p class="hint">{{ t('settings.scrobble.hint') }}</p>

        <div class="group">
          <h4>Last.fm</h4>
          <div class="row">
            <span class="ly-tag" :class="settings.scrobble.lastfm.connected ? 'ly-tag-ok' : ''">
              {{ settings.scrobble.lastfm.connected
                ? t('settings.scrobble.connectedAs', { user: settings.scrobble.lastfm.username || 'Last.fm' })
                : t('settings.scrobble.notConnected') }}
            </span>
            <button class="ly-btn ly-btn-sm" @click="openScrobbleLink('lastfm')">{{ t('settings.scrobble.openApiPage') }}</button>
          </div>
          <p class="hint">{{ t('settings.scrobble.lastfmHint') }}</p>
          <div class="row scrobble-toggle">
            <span class="wd-lab">{{ t('settings.scrobble.enable') }}</span>
            <div class="ly-seg toggle" role="group" :aria-label="t('settings.scrobble.enable')">
              <button
                :class="{ on: !settings.scrobble.lastfm.enabled }"
                :aria-pressed="!settings.scrobble.lastfm.enabled"
                @click="changeScrobbleEnabled('lastfm', false)"
              >{{ t('settings.playback.off') }}</button>
              <button
                :class="{ on: settings.scrobble.lastfm.enabled }"
                :aria-pressed="settings.scrobble.lastfm.enabled"
                @click="changeScrobbleEnabled('lastfm', true)"
              >{{ t('settings.playback.on') }}</button>
            </div>
          </div>
          <div class="scrobble-form">
            <input
              v-model="settings.scrobble.lastfmApiKeyDraft" class="ly-input" type="text" spellcheck="false" autocomplete="off"
              :placeholder="settings.scrobble.lastfm.apiKeySet ? t('settings.scrobble.savedPlaceholder') : t('settings.scrobble.apiKey')"
              :aria-label="t('settings.scrobble.apiKey')"
            />
            <input
              v-model="settings.scrobble.lastfmApiSecretDraft" class="ly-input" type="password" autocomplete="off"
              :placeholder="settings.scrobble.lastfm.apiSecretSet ? t('settings.scrobble.savedPlaceholder') : t('settings.scrobble.apiSecret')"
              :aria-label="t('settings.scrobble.apiSecret')"
            />
          </div>
          <div class="row">
            <button class="ly-btn" :disabled="!!settings.scrobble.busy" @click="saveScrobble()">{{ t('settings.scrobble.saveCredentials') }}</button>
            <button class="ly-btn ly-btn-primary" :disabled="!!settings.scrobble.busy" @click="connectLastfm()">{{ t('settings.scrobble.connectLastfm') }}</button>
            <button
              v-if="settings.scrobble.lastfm.pendingAuth"
              class="ly-btn ly-btn-primary"
              :disabled="!!settings.scrobble.busy"
              @click="finishLastfmAuth()"
            >{{ t('settings.scrobble.finishLastfm') }}</button>
            <button
              v-if="settings.scrobble.lastfm.connected"
              class="ly-btn ly-btn-danger"
              :disabled="!!settings.scrobble.busy"
              @click="disconnectLastfm()"
            >{{ t('settings.scrobble.disconnect') }}</button>
          </div>
          <p v-if="settings.scrobble.message" class="hint">{{ settings.scrobble.message }}</p>
        </div>

        <div class="group">
          <h4>ListenBrainz</h4>
          <div class="row">
            <span class="ly-tag" :class="settings.scrobble.listenbrainz.connected ? 'ly-tag-ok' : ''">
              {{ settings.scrobble.listenbrainz.connected
                ? t('settings.scrobble.connectedAs', { user: settings.scrobble.listenbrainz.username || 'ListenBrainz' })
                : t('settings.scrobble.notConnected') }}
            </span>
            <button class="ly-btn ly-btn-sm" @click="openScrobbleLink('listenbrainz')">{{ t('settings.scrobble.openTokenPage') }}</button>
          </div>
          <p class="hint">{{ t('settings.scrobble.listenbrainzHint') }}</p>
          <div class="row scrobble-toggle">
            <span class="wd-lab">{{ t('settings.scrobble.enable') }}</span>
            <div class="ly-seg toggle" role="group" :aria-label="t('settings.scrobble.enable')">
              <button
                :class="{ on: !settings.scrobble.listenbrainz.enabled }"
                :aria-pressed="!settings.scrobble.listenbrainz.enabled"
                @click="changeScrobbleEnabled('listenbrainz', false)"
              >{{ t('settings.playback.off') }}</button>
              <button
                :class="{ on: settings.scrobble.listenbrainz.enabled }"
                :aria-pressed="settings.scrobble.listenbrainz.enabled"
                @click="changeScrobbleEnabled('listenbrainz', true)"
              >{{ t('settings.playback.on') }}</button>
            </div>
          </div>
          <div class="scrobble-form">
            <input
              v-model="settings.scrobble.listenbrainzTokenDraft" class="ly-input" type="password" autocomplete="off"
              :placeholder="t('settings.scrobble.token')"
              :aria-label="t('settings.scrobble.token')"
            />
          </div>
          <div class="row">
            <button class="ly-btn ly-btn-primary" :disabled="!!settings.scrobble.busy" @click="connectListenbrainz()">{{ t('settings.scrobble.connectListenbrainz') }}</button>
            <button
              v-if="settings.scrobble.listenbrainz.connected"
              class="ly-btn ly-btn-danger"
              :disabled="!!settings.scrobble.busy"
              @click="disconnectListenbrainz()"
            >{{ t('settings.scrobble.disconnect') }}</button>
          </div>
        </div>

        <p class="hint">{{ t('settings.scrobble.credentialHint') }}</p>
      </template>

      <!-- 高级 -->
      <template v-else-if="settings.tab === 'advanced'">
        <h3>{{ t('settings.advanced') }}</h3>

        <div class="group">
          <h4>{{ t('settings.advanced.backupTitle') }}</h4>
          <div class="row">
            <button class="ly-btn" :disabled="settings.busy === 'export'" @click="exportData">
              <Icon name="download" :size="14" /> {{ t('settings.advanced.exportAll') }}
            </button>
            <button class="ly-btn" :disabled="settings.busy === 'import'" @click="importData">
              <Icon name="upload" :size="14" /> {{ t('settings.advanced.importData') }}
            </button>
          </div>
          <p class="hint">{{ t('settings.advanced.exportHint') }}</p>
        </div>

        <!-- WebDAV 云同步配置面（R-05）：地址/账号/密码 + 明文 HTTP 授权开关 + 立即同步 -->
        <div class="group">
          <h4>{{ t('settings.advanced.webdavTitle') }}</h4>
          <p class="hint">{{ t('settings.advanced.webdavHint') }}</p>
          <div class="wd-form">
            <input
              v-model="settings.webdav.url" class="ly-input" type="url" spellcheck="false"
              :placeholder="t('settings.advanced.webdavUrl')" :aria-label="t('settings.advanced.webdavUrl')"
            />
            <input
              v-model="settings.webdav.user" class="ly-input" type="text" spellcheck="false" autocomplete="username"
              :placeholder="t('settings.advanced.webdavUser')" :aria-label="t('settings.advanced.webdavUser')"
            />
            <input
              v-model="settings.webdav.passDraft" class="ly-input" type="password" autocomplete="current-password"
              :placeholder="settings.webdav.hasPass ? t('settings.advanced.webdavPassSaved') : t('settings.advanced.webdavPass')"
              :aria-label="t('settings.advanced.webdavPass')"
            />
          </div>
          <div class="row wd-row">
            <span class="wd-lab">{{ t('settings.advanced.webdavAllowInsecure') }}</span>
            <div class="ly-seg toggle" role="group" :aria-label="t('settings.advanced.webdavAllowInsecure')">
              <button
                :class="{ on: !settings.webdav.allowInsecure }"
                :aria-pressed="!settings.webdav.allowInsecure"
                @click="settings.webdav.allowInsecure = false"
              >{{ t('settings.playback.off') }}</button>
              <button
                :class="{ on: settings.webdav.allowInsecure }"
                :aria-pressed="settings.webdav.allowInsecure"
                @click="settings.webdav.allowInsecure = true"
              >{{ t('settings.playback.on') }}</button>
            </div>
          </div>
          <p class="hint">{{ t('settings.advanced.webdavAllowInsecureHint') }}</p>
          <div class="row">
            <button class="ly-btn ly-btn-primary" :disabled="!!settings.webdavBusy" @click="saveWebdav">
              {{ t('settings.advanced.webdavSave') }}
            </button>
            <button class="ly-btn" :disabled="!!settings.webdavBusy || !settings.webdav.url" @click="syncWebdav">
              {{ settings.webdavBusy === 'sync' ? t('settings.advanced.webdavSyncing') : t('settings.advanced.webdavSyncNow') }}
            </button>
            <button v-if="settings.webdavBusy === 'sync'" class="ly-btn ly-btn-danger" @click="cancelWebdavSync">
              {{ t('settings.advanced.webdavCancel') }}
            </button>
          </div>
          <p class="hint">{{ t('settings.advanced.webdavLastSync', { at: webdavLastSyncText }) }}</p>
          <p v-if="settings.webdavMsg" class="hint">{{ settings.webdavMsg }}</p>
        </div>

        <div class="group">
          <h4>{{ t('settings.advanced.diagnosticsTitle') }}</h4>
          <div class="row">
            <button class="ly-btn" :disabled="settings.busy === 'diagnostics'" @click="exportDiagnostics">
              <Icon name="download" :size="14" /> {{ t('settings.advanced.exportDiagnostics') }}
            </button>
          </div>
          <p class="hint">{{ t('settings.advanced.exportDiagnosticsHint') }}</p>
        </div>

        <div class="group">
          <h4>{{ t('settings.advanced.updateTitle') }}</h4>
          <div class="row">
            <button class="ly-btn ly-btn-primary" :disabled="settings.checking" @click="checkUpdate">
              <Icon name="refresh" :size="14" :class="{ spin: settings.checking }" />
              {{ settings.checking ? t('settings.advanced.checking') : t('settings.about.checkUpdate') }}
            </button>
            <button class="ly-btn" :disabled="settings.busy === 'update'" @click="downloadUpdate">{{ t('settings.advanced.downloadUpdate') }}</button>
            <button class="ly-btn" @click="restartInstall">{{ t('settings.advanced.restartInstall') }}</button>
          </div>
          <p v-if="settings.updateMsg" class="hint">{{ settings.updateMsg }}</p>
          <!--
            常驻安全提示。必须常驻而不是只在更新失败时弹：用户判断
            「这个安装包能不能放心装」的时刻，早于任何一次更新失败。
            项目已决定不采购代码签名证书，所以这不是「暂时没有」而是长期状态。
          -->
          <p class="hint">{{ t('settings.about.updateSecurityHint') }}</p>
        </div>

        <!-- AI Agent 接入（MCP）：旧层整层删除后，这块面板由新层承接 -->
        <McpPanel />

        <div class="group">
          <h4>{{ t('settings.advanced.securityTitle') }}</h4>
          <p class="hint">{{ t('settings.advanced.securityHint') }}</p>
        </div>
      </template>

      <!-- 关于 -->
      <template v-else>
        <h3>{{ t('settings.about.title') }}</h3>
        <div class="about">
          <div class="logo">揽</div>
          <div>
            <h2>{{ t('app.title') }}</h2>
            <p class="hint">{{ t('settings.about.tagline') }}</p>
            <div class="row">
              <span class="ly-tag">{{ t('settings.about.version', { v: settings.version || ui.appVersion || '—' }) }}</span>
              <span class="ly-tag">Electron</span>
              <span class="ly-tag">Vue 3</span>
            </div>
          </div>
        </div>
        <div class="group">
          <h4>{{ t('settings.about.platforms') }}</h4>
          <div class="row wrap">
            <span v-for="p in settings.platforms" :key="p.id" class="ly-tag">{{ p.name }}</span>
          </div>
        </div>
        <!-- 参与测试版（beta）更新通道（FR-C3）：默认关，稳定通道永不收 pre-release -->
        <div class="group">
          <h4>{{ t('settings.about.betaTitle') }}</h4>
          <p class="hint">{{ t('settings.about.betaHint') }}</p>
          <div class="ly-seg toggle" role="group" :aria-label="t('settings.about.betaTitle')">
            <button
              :class="{ on: !settings.betaUpdatesEnabled }"
              :aria-pressed="!settings.betaUpdatesEnabled"
              @click="changeBetaUpdates(false)"
            >{{ t('settings.playback.off') }}</button>
            <button
              :class="{ on: settings.betaUpdatesEnabled }"
              :aria-pressed="settings.betaUpdatesEnabled"
              @click="changeBetaUpdates(true)"
            >{{ t('settings.playback.on') }}</button>
          </div>
          <p v-if="settings.channelMsg" class="hint">{{ settings.channelMsg }}</p>
        </div>
        <div class="group">
          <h4>{{ t('settings.about.thanks') }}</h4>
          <p class="hint">{{ t('settings.about.thanksText') }}</p>
        </div>
      </template>
    </section>
  </div>
</template>

<style scoped>
.stv { flex: 1; min-height: 0; display: grid; grid-template-columns: 190px 1fr; gap: var(--gap-app); }
.side { display: flex; flex-direction: column; gap: 3px; padding: var(--sp-4) var(--sp-3); }
.side h2 { font-size: var(--fs-lg); font-weight: var(--fw-bold); padding: 0 var(--sp-2) var(--sp-3); }
.navb {
  display: flex; align-items: center; gap: 10px;
  height: 38px; padding: 0 var(--sp-3); border: 0; border-radius: var(--r-md);
  background: transparent; color: var(--ink-2); text-align: left; cursor: pointer;
  font-size: var(--fs-sm);
  transition: background var(--dur-1), color var(--dur-1);
}
.navb:hover { background: var(--glass-3); color: var(--ink); }
.navb.on { background: var(--accent-soft); color: var(--au-1-ink); box-shadow: inset 0 0 0 1px var(--accent-line); }
.foot { margin-top: auto; padding: var(--sp-3) var(--sp-2) 0; border-top: 1px solid var(--hairline); display: flex; flex-direction: column; gap: 2px; font-size: var(--fs-xs); color: var(--ink-2); }
.foot small { font-size: var(--fs-2xs); color: var(--ink-3); }

.body { min-height: 0; overflow-y: auto; padding: var(--sp-6); }
.body h3 { font-size: var(--fs-2xl); font-weight: var(--fw-black); }
.hint { margin-top: var(--sp-2); font-size: var(--fs-xs); color: var(--ink-3); line-height: 1.7; }

.group { margin-top: var(--sp-6); }
.group h4 { font-size: var(--fs-sm); font-weight: var(--fw-bold); margin-bottom: var(--sp-3); }
.row { display: flex; align-items: center; gap: var(--sp-2); flex-wrap: wrap; }
.row.wrap { flex-wrap: wrap; }
.wd-form { display: flex; flex-direction: column; gap: var(--sp-2); max-width: 520px; margin-bottom: var(--sp-3); }
.scrobble-form { display: flex; flex-direction: column; gap: var(--sp-2); max-width: 520px; margin: var(--sp-3) 0; }
.scrobble-toggle { margin: var(--sp-3) 0 0; }
.wd-row { margin-bottom: var(--sp-1); }
.wd-lab { font-size: var(--fs-xs); color: var(--ink-2); }
.row.sl { max-width: 420px; }
.row.sl input { flex: 1; accent-color: var(--au-1-ink); }
.val { min-width: 52px; text-align: center; font-size: var(--fs-xs); color: var(--ink-2); font-variant-numeric: tabular-nums; }
.eq-presets { margin-bottom: var(--sp-3); }
.eq-bands { display: flex; flex-direction: column; gap: var(--sp-2); max-width: 460px; margin-bottom: var(--sp-3); }
.eq-band { display: grid; grid-template-columns: 56px 1fr 62px; align-items: center; gap: var(--sp-2); }
.eq-band input { width: 100%; accent-color: var(--au-1-ink); }
.eq-freq { font-size: var(--fs-xs); color: var(--ink-2); font-variant-numeric: tabular-nums; }
.path { flex: 1; min-width: 240px; padding: 8px var(--sp-3); border-radius: var(--r-md); background: var(--glass-3); border: 1px solid var(--hairline); font-family: var(--font-mono); font-size: var(--fs-xs); color: var(--ink-2); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }

.cards { display: grid; gap: var(--sp-3); }
.cards.two { grid-template-columns: repeat(2, minmax(0, 1fr)); max-width: 620px; }
.cards.three { grid-template-columns: repeat(3, minmax(0, 1fr)); }
.opt {
  display: flex; flex-direction: column; gap: 4px; align-items: flex-start;
  padding: var(--sp-4); border-radius: var(--r-lg);
  border: 1px solid var(--hairline); background: var(--glass-3);
  color: inherit; text-align: left; cursor: pointer;
  transition: border-color var(--dur-1), box-shadow var(--dur-1), background var(--dur-1);
}
.opt:hover { background: var(--glass-2); }
.opt.on { border-color: var(--accent-line); box-shadow: inset 0 0 0 1px var(--accent-soft); background: var(--accent-soft); }
.opt b { font-size: var(--fs-sm); font-weight: var(--fw-bold); }
.opt small { font-size: var(--fs-2xs); color: var(--ink-3); line-height: 1.5; }
.swatch { width: 100%; height: 52px; border-radius: var(--r-md); margin-bottom: 6px; }
.swatch.light { background: linear-gradient(135deg, #f2f4f9, #e6ecff 55%, #ffe9f5); border: 1px solid var(--hairline); }
.swatch.dark { background: linear-gradient(135deg, #0d1020, #1a2246 55%, #2a1230); border: 1px solid rgba(255,255,255,.08); }

.tpls { display: flex; flex-direction: column; gap: var(--sp-2); margin-bottom: var(--sp-3); }
.tpl { display: flex; align-items: center; gap: var(--sp-3); padding: 10px var(--sp-3); border-radius: var(--r-md); background: var(--glass-3); border: 1px solid var(--hairline); }
.tpl.on { border-color: var(--accent-line); }
.tpltx { flex: 1; min-width: 0; }
.tpltx b { display: block; font-size: var(--fs-sm); }
.tpltx small { display: block; margin-top: 2px; font-family: var(--font-mono); font-size: var(--fs-2xs); color: var(--ink-3); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }

/* 布尔设置统一分段开关：选中态一律用同一套强调样式，杜绝「关」态误用主渐变 */
.toggle button { height: 30px; padding: 0 18px; font-size: var(--fs-sm); }
.toggle button.on { color: var(--au-1-ink); background: var(--accent-soft); box-shadow: inset 0 0 0 1px var(--accent-line); }

.accounts { display: flex; flex-direction: column; gap: var(--sp-2); margin-top: var(--sp-5); }
.acc { padding: var(--sp-4); border-radius: var(--r-lg); border: 1px solid var(--hairline); background: var(--glass-3); }
.acc-head { display: flex; align-items: center; justify-content: space-between; gap: var(--sp-3); }
.acc-name { display: flex; align-items: center; gap: var(--sp-2); }
.acc-name b { font-size: var(--fs-sm); }
.acc-acts { display: flex; gap: var(--sp-2); }
.acc-cookie { margin-top: var(--sp-2); font-family: var(--font-mono); font-size: var(--fs-2xs); color: var(--ink-3); word-break: break-all; }
.editor { margin-top: var(--sp-3); display: flex; flex-direction: column; gap: var(--sp-2); }
.cookiebox { width: 100%; resize: vertical; font-family: var(--font-mono); font-size: var(--fs-xs); }

.about { display: flex; align-items: center; gap: var(--sp-5); margin-top: var(--sp-5); }
.logo {
  width: 84px; height: 84px; border-radius: 26px; flex-shrink: 0;
  display: flex; align-items: center; justify-content: center;
  background: var(--au-grad-3); color: #fff; font-size: 30px; font-weight: var(--fw-black);
  box-shadow: var(--glow-accent);
}
.about h2 { font-size: var(--fs-2xl); font-weight: var(--fw-black); }
.spin { animation: spin 1s linear infinite; }
@keyframes spin { to { transform: rotate(360deg); } }
.skels { display: flex; flex-direction: column; gap: var(--sp-2); }

@media (max-width: 1100px) {
  .stv { grid-template-columns: 170px 1fr; }
  .body { padding: var(--sp-5); }
}
@media (max-width: 920px) {
  .stv { grid-template-columns: 150px 1fr; }
  .body { padding: var(--sp-4); }
  .cards.two { grid-template-columns: 1fr; }
  .acc-head { flex-wrap: wrap; }
  .acc-acts { flex-wrap: wrap; }
}
</style>