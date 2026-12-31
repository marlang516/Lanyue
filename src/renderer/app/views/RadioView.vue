<script setup lang="ts">
import { computed } from 'vue';
import { player, currentKey, playFromList, appendToQueue } from '../stores/player';
import { radio, startRadio, stopRadio, refillRadio, radioPreset } from '../stores/radio';
import { GENRE_PRESETS, SCENE_PRESETS } from '../core/radioPresets';
import type { RadioPreset } from '../core/radioPresets';
import type { SongLike } from '../core/song';
import { t } from '../core/i18n';
import { toast } from '../core/toast';
import SongTable from '../components/data/SongTable.vue';
import Icon from '../components/common/Icon.vue';

const activePreset = computed(() => radioPreset());
const activeLabel = computed(() => (activePreset.value ? t(activePreset.value.labelKey) : ''));

async function tune(preset: RadioPreset) {
  const ok = await startRadio(preset.id);
  if (!ok) return;
  await playFromList(radio.songs, 0);
}

async function shuffleStation() {
  if (!radio.activeId) return;
  const ok = await startRadio(radio.activeId);
  if (!ok) return;
  await playFromList(radio.songs, 0);
  toast.success(t('radio.tuned', { name: activeLabel.value }));
}

async function addMore() {
  const fresh = await refillRadio();
  if (!fresh.length) {
    toast.info(t('radio.refillEmpty'));
    return;
  }
  const added = appendToQueue(fresh);
  toast.success(t('radio.added', { n: added }));
}

function endStation() {
  if (!radio.activeId) return;
  stopRadio();
  toast.info(t('radio.stopped'));
}

function playAt(i: number) {
  if (radio.songs[i]) void playFromList(radio.songs, i);
}

function onQueue(song: SongLike) {
  const n = appendToQueue([song]);
  toast.success(t('search.queued', { n }));
}
</script>

<template>
  <div class="rv">
    <section class="hero ly-card">
      <div class="hero-tx">
        <h1><Icon name="rss" :size="20" /> {{ t('radio.title') }}</h1>
        <p>{{ t('radio.subtitle') }}</p>
      </div>
      <span v-if="radio.activeId && player.playing" class="on-air">{{ t('radio.badge') }}</span>
    </section>

    <section v-if="radio.activeId" class="station ly-card">
      <header class="st-head">
        <div class="st-title">
          <span class="ly-tag ly-tag-accent">{{ t('radio.badge') }}</span>
          <h2>{{ activeLabel }}</h2>
          <p>{{ t('radio.songCount', { n: radio.songs.length }) }}</p>
        </div>
        <div class="st-acts">
          <button class="ly-btn" :disabled="radio.loading" @click="shuffleStation">
            <Icon name="refresh" :size="13" /> {{ t('radio.shuffle') }}
          </button>
          <button class="ly-btn" :disabled="radio.refilling || radio.loading" @click="addMore">
            <Icon name="plus" :size="13" /> {{ radio.refilling ? t('radio.adding') : t('radio.more') }}
          </button>
          <button class="ly-btn" @click="endStation">
            <Icon name="x" :size="13" /> {{ t('radio.stop') }}
          </button>
        </div>
      </header>

      <div v-if="radio.loading" class="st-loading" aria-hidden="true">
        <div v-for="n in 6" :key="n" class="ly-skeleton" style="height: 44px"></div>
      </div>
      <div v-else-if="radio.error" class="ly-empty">
        <Icon name="warning" />
        <b>{{ radio.error }}</b>
      </div>
      <SongTable
        v-else
        :songs="radio.songs" :active-key="currentKey"
        :empty-text="t('radio.empty')"
        @play="playAt" @queue="onQueue"
      />
    </section>

    <section class="pick ly-card">
      <div class="pick-group">
        <h3>{{ t('radio.genre') }}</h3>
        <div class="cards">
          <button
            v-for="p in GENRE_PRESETS" :key="p.id" type="button"
            class="pcard" :class="{ on: radio.activeId === p.id }"
            :aria-pressed="radio.activeId === p.id"
            @click="tune(p)"
          >
            <span class="pico"><Icon :name="p.icon" :size="18" /></span>
            <span class="plabel">{{ t(p.labelKey) }}</span>
          </button>
        </div>
      </div>
      <div class="pick-group">
        <h3>{{ t('radio.scene') }}</h3>
        <div class="cards">
          <button
            v-for="p in SCENE_PRESETS" :key="p.id" type="button"
            class="pcard" :class="{ on: radio.activeId === p.id }"
            :aria-pressed="radio.activeId === p.id"
            @click="tune(p)"
          >
            <span class="pico"><Icon :name="p.icon" :size="18" /></span>
            <span class="plabel">{{ t(p.labelKey) }}</span>
          </button>
        </div>
      </div>
    </section>
  </div>
</template>

<style scoped>
.rv { flex: 1; min-height: 0; display: flex; flex-direction: column; gap: var(--gap-app); overflow-y: auto; }
.hero {
  flex-shrink: 0; padding: var(--sp-3) var(--sp-4);
  display: flex; align-items: center; justify-content: space-between; gap: var(--sp-4);
}
.hero-tx { display: flex; align-items: baseline; gap: var(--sp-3); flex-wrap: wrap; min-width: 0; }
.hero-tx h1 { display: flex; align-items: center; gap: var(--sp-2); font-size: var(--fs-lg); font-weight: var(--fw-bold); }
.hero-tx p { font-size: var(--fs-xs); color: var(--ink-2); }
.on-air {
  flex-shrink: 0; padding: 4px 12px; border-radius: var(--r-full);
  font-size: var(--fs-xs); font-weight: var(--fw-med); color: #fff;
  background: var(--au-grad-btn); box-shadow: var(--glow-accent);
}

.station { flex-shrink: 0; padding: var(--sp-4) var(--sp-5); display: flex; flex-direction: column; gap: var(--sp-3); }
.st-head { display: flex; align-items: flex-start; justify-content: space-between; gap: var(--sp-4); flex-wrap: wrap; }
.st-title { display: flex; align-items: center; gap: var(--sp-2); flex-wrap: wrap; min-width: 0; }
.st-title h2 { font-size: var(--fs-lg); font-weight: var(--fw-bold); }
.st-title p { width: 100%; font-size: var(--fs-xs); color: var(--ink-3); }
.st-acts { display: flex; gap: var(--sp-2); flex-wrap: wrap; }
.st-loading { display: flex; flex-direction: column; gap: var(--sp-2); }

.pick { flex-shrink: 0; padding: var(--sp-3) var(--sp-4); display: flex; flex-direction: column; gap: var(--sp-2); }
.pick-group h3 { font-size: var(--fs-xs); font-weight: var(--fw-med); color: var(--ink-2); margin-bottom: var(--sp-1); }
.cards { display: grid; grid-template-columns: repeat(auto-fill, minmax(112px, 1fr)); gap: var(--sp-2); }
.pcard {
  display: flex; align-items: center; gap: var(--sp-2);
  padding: 6px 10px; border-radius: var(--r-md);
  border: 1px solid var(--stroke); background: var(--glass-2);
  color: var(--ink-2); text-align: left; cursor: pointer;
  transition: transform var(--dur-0) var(--ease), background var(--dur-1) var(--ease), color var(--dur-1) var(--ease), box-shadow var(--dur-1) var(--ease);
}
.pcard:hover { color: var(--ink); background: var(--glass-3); box-shadow: var(--shadow-card); }
.pcard:active { transform: scale(.97); }
.pcard.on {
  color: var(--on-accent); border-color: transparent;
  background: var(--au-grad-btn); box-shadow: var(--glow-accent);
}
.pico {
  width: 28px; height: 28px; flex-shrink: 0; border-radius: 8px;
  display: inline-flex; align-items: center; justify-content: center;
  background: var(--accent-soft); color: var(--au-2-ink);
}
.pcard.on .pico { background: rgba(255, 255, 255, .22); color: #fff; }
.plabel { min-width: 0; font-size: var(--fs-sm); font-weight: var(--fw-med); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }

@media (max-width: 920px) {
  .hero { flex-wrap: wrap; }
  .cards { grid-template-columns: repeat(auto-fill, minmax(108px, 1fr)); }
}
</style>
