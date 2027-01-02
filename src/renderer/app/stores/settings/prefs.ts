/**
 * stores/settings/prefs.ts —— 外观 / 播放 / 下载偏好
 */
import { callSafe } from '../../core/bridge';
import { setPref } from '../../core/prefs';
import { toast } from '../../core/toast';
import { t } from '../../core/i18n';
import { ui, applyTheme, setLanguage as setUiLanguage } from '../ui';
import {
  setCoverParticles, setCrossfadeMs, setGaplessEnabled, setQuality, setSingleSourceHandoff, setSpectrumAtmosphere, setVolume,
} from '../player';
import { lyrics, setOffset } from '../lyrics';
import { settings } from './state';

/* ── 外观 ─────────────────────────────────────────────────── */

export async function chooseTheme(mode: string): Promise<void> {
  applyTheme(mode);
  settings.theme = ui.theme;
  toast.success(mode === 'dark' ? t('toast.themeDark') : t('toast.themeLight'));
}

const LANGUAGE_TOAST_KEYS: Record<string, string> = {
  en: 'toast.languageEn',
  'zh-Hant': 'toast.languageZhHant',
  zh: 'toast.languageZh',
};

export async function chooseLanguage(code: string): Promise<void> {
  await setUiLanguage(code);
  toast.success(t(LANGUAGE_TOAST_KEYS[code] || 'toast.languageZh'));
}

/* ── 播放 ─────────────────────────────────────────────────── */

export async function chooseQuality(q: string): Promise<void> {
  setQuality(q);
}

export async function changeVolume(v: number | string): Promise<void> {
  setVolume(Number(v) / 100);
}

export async function changeRate(v: number | string): Promise<void> {
  const { setRate } = await import('../player');
  setRate(v);
}

/** 无缝交叉档位。只接受播放器收进来的那几档，脏值会在那边被当成关。 */
export function changeCrossfade(ms: number): void {
  setCrossfadeMs(ms);
}

/** 单源交接。与交叉档位并列，打开后这一次切歌不再重叠。 */
export function changeHandoff(on: boolean): void {
  setSingleSourceHandoff(on);
}

/** 无缝播放。列表内自动连播在曲末交界点接上下一首，不留静音缝。 */
export function changeGapless(on: boolean): void {
  setGaplessEnabled(on);
}

/** 封面微尘。默认关，只叠在现有封面和桌面舞台上。 */
export function changeCoverParticles(on: boolean): void {
  setCoverParticles(on);
}

/** 舞台频谱。默认关，只在正在出声时叠在现有舞台上。 */
export function changeSpectrumAtmosphere(on: boolean): void {
  setSpectrumAtmosphere(on);
}

/**
 * 心动模式开关。写的是同一个偏好键 `heartbeatEnabled`，
 * 播放链路（stores/player.ts）在队列走空时读它决定要不要续播。
 */
export async function changeHeartbeat(on: boolean): Promise<void> {
  settings.heartbeatEnabled = on === true;
  await setPref('heartbeatEnabled', settings.heartbeatEnabled);
}

export async function changeLyricOffset(ms: number): Promise<void> {
  await setOffset(lyrics.offsetMs + ms);
}

/* ── 下载 ─────────────────────────────────────────────────── */

export async function chooseSaveDir(): Promise<void> {
  const dir = await callSafe<string | null>('selectDir', [], null);
  if (!dir) return;
  settings.saveDir = dir;
  await setPref('saveDir', dir);
  toast.success(t('toast.saveDirUpdated'));
}
