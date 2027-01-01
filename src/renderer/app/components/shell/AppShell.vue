<script setup lang="ts">
import { onMounted, onBeforeUnmount } from 'vue';
import { player } from '../../stores/player';
import { dialogState, settleDialog } from '../../core/dialog';
import NavRail from './NavRail.vue';
import TopBar from './TopBar.vue';
import ToastHost from './ToastHost.vue';
import DialogHost from './DialogHost.vue';
import SongContextMenu from '../data/SongContextMenu.vue';

function onGlobalKey(e: KeyboardEvent): void {
  if (e.key !== 'Escape') return;
  // ESC 关闭优先级：对话框 > 大屏歌词。
  // 模态焦点管理通常会先处理 Escape；此处仍保留对话框的全局兜底。
  if (dialogState.open) { settleDialog(false); return; }
  if (player.fullscreen) player.fullscreen = false;
}

onMounted(() => window.addEventListener('keydown', onGlobalKey));
onBeforeUnmount(() => window.removeEventListener('keydown', onGlobalKey));
</script>

<template>
  <div class="app">
    <NavRail />

    <div class="work">
      <TopBar />

      <main class="stage">
        <slot />
      </main>

      <div class="player-dock">
        <slot name="player" />
      </div>
    </div>

    <ToastHost />
    <DialogHost />
    <SongContextMenu />
  </div>
</template>

<style scoped>
.app {
  position: relative; z-index: 1;
  height: 100%; display: flex; overflow: hidden;
  background: var(--bg);
}
.work { flex: 1; min-width: 0; display: flex; flex-direction: column; }
.stage {
  flex: 1; min-height: 0; min-width: 0;
  display: flex; flex-direction: column;
  padding: var(--gap-app) var(--gap-app) 0;
  overflow: hidden;
}
.player-dock {
  flex-shrink: 0;
  padding: var(--gap-app);
  border-top: 1px solid var(--hairline);
  background: var(--glass);
  backdrop-filter: blur(var(--glass-blur));
  -webkit-backdrop-filter: blur(var(--glass-blur));
}
</style>