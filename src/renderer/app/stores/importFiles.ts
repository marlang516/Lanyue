/**
 * stores/importFiles.ts —— 系统「用揽乐打开」与拖拽音频文件到窗口导入
 *
 * 两条入口最终都走 importAudioPaths：
 *   - 主进程事件：file association / second-instance / macOS open-file
 *   - 渲染层拖放：dataTransfer.files → preload webUtils.getPathForFile
 * 主进程只读解析元数据，这里把本地歌追加到播放队列；「打开文件」会直接起播，
 * 拖放则仅在队列空闲时起播，不打断正在听的歌。
 */
import { reactive } from 'vue';
import { call, on, getPathForFile } from '../core/bridge';
import { toast, errText } from '../core/toast';
import { t } from '../core/i18n';
import { appendToQueue, playSong, player } from './player';
import { addImportedSongs } from './library';
import type { LocalSong } from './types';

interface ImportResult {
  songs?: LocalSong[];
  ignored?: number;
}

export const fileDrop = reactive({ active: false });

let started = false;

export async function importAudioPaths(paths: string[], opts: { play?: boolean } = {}): Promise<number> {
  const list = [...new Set((paths || []).filter((p): p is string => typeof p === 'string' && p.length > 0))];
  if (!list.length) return 0;

  let result: ImportResult | null = null;
  try {
    result = await call<ImportResult>('importAudioFiles', list);
  } catch (e) {
    toast.error(errText(e, t('toast.importAudioFailed')));
    return 0;
  }

  const songs = Array.isArray(result?.songs) ? result.songs as LocalSong[] : [];
  const ignored = Math.max(0, Number(result?.ignored) || 0);
  if (!songs.length) {
    toast.warn(t('toast.importNoAudio'));
    return 0;
  }

  addImportedSongs(songs);
  const idle = !player.current;
  const start = player.queue.length;
  const n = appendToQueue(songs);
  if (n > 0 && (opts.play || idle)) {
    const idx = Math.min(start, player.queue.length - 1);
    player.queueIdx = idx;
    void playSong(player.queue[idx], { index: idx, forceHard: true });
  }

  if (ignored > 0) {
    toast.success(t('toast.importedAudioPartial', { n, ignored }));
  } else {
    toast.success(t('toast.importedAudio', { n }));
  }
  return n;
}

function hasFiles(e: DragEvent): boolean {
  const types = e.dataTransfer?.types;
  if (!types) return false;
  return Array.from(types).includes('Files');
}

let dragDepth = 0;

function onDragEnter(e: DragEvent): void {
  if (!hasFiles(e)) return;
  e.preventDefault();
  dragDepth += 1;
  fileDrop.active = true;
}

function onDragOver(e: DragEvent): void {
  if (!hasFiles(e)) return;
  e.preventDefault();
  if (e.dataTransfer) e.dataTransfer.dropEffect = 'copy';
  fileDrop.active = true;
}

function onDragLeave(e: DragEvent): void {
  if (!hasFiles(e)) return;
  dragDepth = Math.max(0, dragDepth - 1);
  if (dragDepth === 0) fileDrop.active = false;
}

function onDrop(e: DragEvent): void {
  if (!hasFiles(e)) return;
  e.preventDefault();
  dragDepth = 0;
  fileDrop.active = false;
  const files = Array.from(e.dataTransfer?.files || []);
  const paths = files.map(getPathForFile).filter((p) => p.length > 0);
  if (!paths.length) {
    toast.warn(t('toast.importNoAudio'));
    return;
  }
  void importAudioPaths(paths);
}

export function initImportFiles(): void {
  if (started) return;
  started = true;

  on('onOpenAudioFiles', (payload: unknown) => {
    const raw = payload && typeof payload === 'object'
      ? (payload as { paths?: unknown }).paths
      : undefined;
    const paths = Array.isArray(raw) ? raw.filter((p): p is string => typeof p === 'string') : [];
    if (paths.length) void importAudioPaths(paths, { play: true });
  });

  // 冷启动 / 渲染层就绪前已经到达的文件路径：认领后直接起播
  void call<{ paths?: string[] }>('drainOpenedFiles')
    .then((r) => {
      const paths = Array.isArray(r?.paths) ? r.paths : [];
      if (paths.length) void importAudioPaths(paths, { play: true });
    })
    .catch(() => { /* 认领失败不影响运行；后续打开事件仍可达 */ });

  window.addEventListener('dragenter', onDragEnter);
  window.addEventListener('dragover', onDragOver);
  window.addEventListener('dragleave', onDragLeave);
  window.addEventListener('drop', onDrop);
}
