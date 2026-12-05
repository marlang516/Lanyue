<script setup lang="ts">
import { onMounted } from 'vue';
import { recent, loadRecent, clearRecent } from '../core/recent';
import { player, currentKey, playFromList } from '../stores/player';
import { confirmDialog } from '../core/dialog';
import { t } from '../core/i18n';
import SongTable from '../components/data/SongTable.vue';
import Icon from '../components/common/Icon.vue';

onMounted(loadRecent);

function onPlay(i: number) {
  if (recent.items[i]) playFromList(recent.items, i);
}

async function onClear() {
  const ok = await confirmDialog({
    title: t('recent.clearTitle'),
    body: t('recent.clearBody'),
    danger: true,
    okText: t('home.clear'),
  });
  if (!ok) return;
  clearRecent();
}
</script>

<template>
  <div class="rv">
    <section class="head ly-card">
      <div class="htx">
        <div class="tag">RECENTLY PLAYED</div>
        <h2>{{ t('nav.recent') }}</h2>
        <p>{{ t('recent.hint', { n: recent.items.length, max: 50 }) }}</p>
      </div>
      <button class="ly-btn ly-btn-danger" :disabled="!recent.items.length" @click="onClear">
        <Icon name="trash" :size="14" /> {{ t('home.clear') }}
      </button>
    </section>

    <section class="body ly-card">
      <SongTable
        :songs="recent.items" :active-key="currentKey" :empty-text="t('recent.empty')"
        @play="onPlay"
      />
    </section>
  </div>
</template>

<style scoped>
.rv { flex: 1; min-height: 0; display: flex; flex-direction: column; gap: var(--gap-app); }
.head { flex-shrink: 0; display: flex; align-items: flex-end; gap: var(--sp-4); padding: var(--sp-5) var(--sp-6); background: var(--glass); backdrop-filter: blur(var(--glass-blur)); -webkit-backdrop-filter: blur(var(--glass-blur)); border: 1px solid var(--stroke); border-radius: var(--r-xl); box-shadow: var(--shadow-card); }
.htx { flex: 1; }
.tag { font-size: var(--fs-2xs); letter-spacing: .28em; color: var(--au-1); font-weight: var(--fw-bold); }
h2 { margin-top: var(--sp-2); font-size: var(--fs-2xl); font-weight: var(--fw-black); background: linear-gradient(95deg, var(--ink) 25%, var(--au-1) 60%, var(--au-2)); -webkit-background-clip: text; background-clip: text; color: transparent; }
p { margin-top: var(--sp-2); font-size: var(--fs-xs); color: var(--ink-3); }
.body { flex: 1; min-height: 0; display: flex; flex-direction: column; padding: var(--sp-4) var(--sp-5); overflow: hidden; background: var(--glass); backdrop-filter: blur(var(--glass-blur)); -webkit-backdrop-filter: blur(var(--glass-blur)); border: 1px solid var(--stroke); border-radius: var(--r-xl); box-shadow: var(--shadow-card); }
</style>