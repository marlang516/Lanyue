/**
 * core/songMenu.ts —— 歌曲行右键 / 「更多」菜单的共享状态
 *
 * 菜单本体只渲染一份（components/data/SongContextMenu.vue，挂在 AppShell），
 * 各个歌曲列表（搜索、发现、歌单、我的歌、本地曲库）只负责把被点的歌和
 * 位置交进来，外加自己特有的动作（从歌单移除 / 打开文件位置 / 移到回收站）。
 * 通用动作（下一首播放、加入队列、加入歌单、收藏、下载、歌曲信息）统一由
 * 菜单调用 store，避免五处各写一份、行为漂移。
 */
import { reactive } from 'vue';
import type { SongLike } from './song';

export interface SongMenuExtra {
  id: string;
  label: string;
  icon?: string;
  danger?: boolean;
  run: () => void;
}

/** 歌单视图的「移动到歌单」上下文：源歌单 + 本次要移动的歌（单选=1 首，批量选择时=全部选中） */
export interface SongMoveContext {
  sourceId: string;
  songs: SongLike[];
}

export interface SongMenuState {
  open: boolean;
  /** 每次打开递增，菜单据此重置子视图与位置 */
  seq: number;
  x: number;
  y: number;
  song: SongLike | null;
  /** 本地曲库条目：没有在线源 id，不提供收藏/加入歌单/下载 */
  local: boolean;
  onPlay: (() => void) | null;
  extra: SongMenuExtra[];
  /** 歌单视图里非空：菜单多出「移动到歌单」子菜单 */
  moveFrom: SongMoveContext | null;
}

export const songMenu = reactive<SongMenuState>({
  open: false,
  seq: 0,
  x: 0,
  y: 0,
  song: null,
  local: false,
  onPlay: null,
  extra: [],
  moveFrom: null,
});

export interface OpenSongMenuOptions {
  song: SongLike;
  x: number;
  y: number;
  local?: boolean;
  onPlay?: () => void;
  extra?: SongMenuExtra[];
  moveFrom?: SongMoveContext | null;
}

export function openSongMenu(opts: OpenSongMenuOptions): void {
  songMenu.song = opts.song;
  songMenu.x = opts.x;
  songMenu.y = opts.y;
  songMenu.local = !!opts.local;
  songMenu.onPlay = opts.onPlay || null;
  songMenu.extra = Array.isArray(opts.extra) ? opts.extra : [];
  songMenu.moveFrom = opts.moveFrom || null;
  songMenu.seq += 1;
  songMenu.open = true;
}

export function closeSongMenu(): void {
  songMenu.open = false;
}

/**
 * 从事件取弹出位置：右键取光标点，行尾「更多」按钮取按钮右下角。
 * 菜单组件会再把越界的坐标夹回视口内。
 */
export function menuPointFromEvent(e: MouseEvent, fromButton: boolean): { x: number; y: number } {
  if (!fromButton) return { x: e.clientX, y: e.clientY };
  const el = e.currentTarget;
  if (el instanceof HTMLElement) {
    const r = el.getBoundingClientRect();
    return { x: r.right, y: r.bottom + 4 };
  }
  return { x: e.clientX, y: e.clientY };
}
