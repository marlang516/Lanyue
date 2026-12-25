<script setup lang="ts">
import { ref } from 'vue';
import { ui, toggleTheme, togglePalette, openSearch, openDownloadDir } from '../../stores/ui';
import Icon from '../common/Icon.vue';
import { t } from '../../core/i18n';
import WindowControls from './WindowControls.vue';

const kw = ref('');
const searchEl = ref<HTMLInputElement | null>(null);

function onEnter(): void {
  const v = kw.value.trim();
  if (!v) return;
  openSearch(v);
}

function focusSearch(): void {
  searchEl.value?.focus();
}

defineExpose({ focusSearch });
</script>

<template>
  <header class="top">
    <div class="drag-blank" aria-hidden="true"></div>

    <form class="ly-search top-search" role="search" @submit.prevent="onEnter">
      <Icon name="search" :size="16" />
      <input
        ref="searchEl"
        v-model="kw"
        :placeholder="t('shell.searchPlaceholder')"
        :aria-label="t('shell.searchLabel')"
        @keydown.enter.prevent="onEnter"
      />
      <kbd>Ctrl K</kbd>
    </form>

    <div class="actions">
      <button class="ly-icon-btn" :title="t('nav.openDownloadDir')" :aria-label="t('nav.openDownloadDir')" @click="openDownloadDir">
        <Icon name="folder" />
      </button>
      <button
        class="ly-icon-btn"
        :title="ui.theme === 'dark' ? t('shell.themeLight') : t('shell.themeDark')"
        :aria-label="ui.theme === 'dark' ? t('shell.themeLight') : t('shell.themeDark')"
        @click="toggleTheme()"
      >
        <Icon :name="ui.theme === 'dark' ? 'sun' : 'moon'" />
      </button>
      <button class="ly-icon-btn" :title="t('shell.commandPalette')" :aria-label="t('shell.commandPalette')" @click="togglePalette(true)">
        <Icon name="command" />
      </button>
      <WindowControls />
    </div>
  </header>
</template>

<style scoped>
.top {
  flex-shrink: 0;
  height: var(--topbar-h);
  display: flex; align-items: center; gap: var(--sp-4);
  padding: 0 var(--sp-5) 0 var(--sp-6);
  border-bottom: 1px solid var(--hairline);
  background: var(--glass);
  backdrop-filter: blur(var(--glass-blur)) saturate(150%);
  -webkit-backdrop-filter: blur(var(--glass-blur)) saturate(150%);
  z-index: var(--z-topbar);
}
.drag-blank { flex: 1; min-width: 8px; -webkit-app-region: drag; }

.top-search { flex: 0 1 min(560px, 52vw); min-width: 180px; -webkit-app-region: no-drag; }
.top-search kbd {
  font-family: var(--font-mono); font-size: var(--fs-2xs);
  color: var(--ink-3); border: 1px solid var(--hairline);
  border-radius: var(--r-xs); padding: 2px 6px; white-space: nowrap;
}

.actions { display: flex; align-items: center; gap: 2px; flex-shrink: 0; -webkit-app-region: no-drag; }
</style>