<script setup lang="ts">
/**
 * 最小渲染边界：一个子树在渲染/生命周期里抛错时，只把这一块换成可重试的面板，
 * 而不是把整个 App 的组件树卸掉变成白屏。错误本身交给 core/errorBoundary 上报。
 */
import { onErrorCaptured, ref } from 'vue';
import { t } from '../../core/i18n';
import { reportRendererError } from '../../core/errorBoundary';

const failed = ref(false);

onErrorCaptured((err, _instance, info) => {
  reportRendererError('vue', err, { info, source: 'ErrorBoundary' });
  failed.value = true;
  return false;
});

function retry(): void {
  failed.value = false;
}
</script>

<template>
  <div v-if="failed" class="error-boundary" role="alert">
    <p class="title">{{ t('error.boundaryTitle') }}</p>
    <p class="hint">{{ t('error.boundaryHint') }}</p>
    <button class="ly-btn" type="button" @click="retry">{{ t('error.retry') }}</button>
  </div>
  <slot v-else />
</template>

<style scoped>
.error-boundary {
  flex: 1;
  display: flex; flex-direction: column; align-items: center; justify-content: center;
  gap: var(--sp-3);
  padding: var(--sp-8);
  text-align: center;
}
.title { font-size: var(--fs-lg); font-weight: 600; color: var(--ink); }
.hint { max-width: 34ch; font-size: var(--fs-sm); color: var(--ink-2); }
</style>
