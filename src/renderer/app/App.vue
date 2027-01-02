<script setup lang="ts">
import { onMounted } from 'vue';
import { ui, bootUi } from './stores/ui';
import { initDownloads } from './stores/download';
import { initOutputSync, restorePlaybackPrefs, restoreQueue } from './stores/player';
import { loadLyricLook, loadOffset } from './stores/lyrics';
import { initImportFiles, fileDrop } from './stores/importFiles';
import { t } from './core/i18n';
import { callSafe } from './core/bridge';
import { rememberPlatformNames } from './core/format';
import type { PlatformInfo } from './stores/types';
import AppShell from './components/shell/AppShell.vue';
import ErrorBoundary from './components/shell/ErrorBoundary.vue';
import DiscoverView from './views/DiscoverView.vue';
import SearchView from './views/SearchView.vue';
import RadioView from './views/RadioView.vue';
import LibraryView from './views/LibraryView.vue';
import DownloadView from './views/DownloadView.vue';
import RecentView from './views/RecentView.vue';
import PlaylistView from './views/PlaylistView.vue';
import SettingsView from './views/SettingsView.vue';
import PlaceholderView from './views/PlaceholderView.vue';
import PlayerBar from './components/player/PlayerBar.vue';
import PlayQueueDrawer from './components/player/PlayQueueDrawer.vue';
import NowPlayingView from './views/NowPlayingView.vue';

onMounted(async () => {
  // did-finish-load 的队列快照只发一次。订阅必须在任何 await 之前，
  // 否则用户后来才打开下载页时，启动前就在跑的队列是空的。
  // 桌面歌词 / 迷你播放器同理：窗口打开后来要全量状态，订晚了首帧是空的。
  initDownloads();
  initOutputSync();
  // 平台元数据（显示名 / 播放来源页）由主进程下发；先拿到再恢复播放，
  // 避免从本地库直接播放时还缺 referer。
  const platforms = await callSafe<PlatformInfo[], PlatformInfo[]>('getPlatforms', [], []);
  rememberPlatformNames(platforms);
  await bootUi();
  await restorePlaybackPrefs();
  await Promise.all([restoreQueue(), loadOffset(), loadLyricLook()]);
  // 文件关联/拖拽导入要在播放队列恢复完成后再认领，否则恢复会把先导入的队列覆盖掉
  initImportFiles();
});
</script>

<template>
  <AppShell>
    <ErrorBoundary :key="ui.view">
      <Transition name="ly-fade" mode="out-in">
        <DiscoverView v-if="ui.view === 'home'" key="home" />
        <SearchView v-else-if="ui.view === 'search'" key="search" />
        <RadioView v-else-if="ui.view === 'radio'" key="radio" />
        <LibraryView v-else-if="ui.view === 'library'" key="library" />
        <DownloadView v-else-if="ui.view === 'download'" key="download" />
        <RecentView v-else-if="ui.view === 'recent'" key="recent" />
        <PlaylistView v-else-if="ui.view === 'playlist'" key="playlist" />
        <SettingsView v-else-if="ui.view === 'settings'" key="settings" />
        <PlaceholderView v-else :id="ui.view" :key="ui.view" />
      </Transition>
    </ErrorBoundary>

    <PlayQueueDrawer />
    <NowPlayingView />

    <template #player>
      <ErrorBoundary>
        <PlayerBar />
      </ErrorBoundary>
    </template>
  </AppShell>

  <div v-if="fileDrop.active" class="drop-veil" aria-hidden="true">
    <div class="ring">
      <div class="hint">{{ t('drop.hint') }}</div>
      <div class="sub">{{ t('drop.sub') }}</div>
    </div>
  </div>
</template>

<style scoped>
.drop-veil {
  position: fixed; inset: 0; z-index: 9999;
  display: flex; align-items: center; justify-content: center;
  pointer-events: none;
  background: color-mix(in srgb, var(--bg) 70%, transparent);
  backdrop-filter: blur(6px);
}
.ring {
  padding: var(--sp-8) var(--sp-10);
  border: 2px dashed var(--au-1);
  border-radius: var(--r-xl);
  background: var(--glass-3);
  box-shadow: var(--shadow-pop);
  text-align: center;
}
.hint { font-size: var(--fs-2xl); font-weight: 600; color: var(--ink); }
.sub { margin-top: var(--sp-2); font-size: var(--fs-md); color: var(--ink-2); }
</style>