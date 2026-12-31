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
        <div class="tag">{{ t('recent.kicker') }}</div>
        <h2 class="ly-accent-text">{{ t('nav.recent') }}</h2>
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
/* 卡片表面与渐变标题统一复用 .ly-card / .ly-accent-text 原语 */
.head { flex-shrink: 0; display: flex; align-items: flex-end; gap: var(--sp-4); padding: var(--sp-5) var(--sp-6); }
.htx { flex: 1; }
.tag { font-size: var(--fs-2xs); letter-spacing: .28em; color: var(--au-1-ink); font-weight: var(--fw-bold); }
h2 { margin-top: var(--sp-2); font-size: var(--fs-2xl); font-weight: var(--fw-black); }
p { margin-top: var(--sp-2); font-size: var(--fs-xs); color: var(--ink-3); }
.body { flex: 1; min-height: 0; display: flex; flex-direction: column; padding: var(--sp-4) var(--sp-5); overflow: hidden; }
</style>