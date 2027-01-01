/**
 * 进度条的键盘寻址 —— 底部播放条与全屏播放页原先各写了一份逐字相同的 switch。
 *
 * 左右/上下 ±5 秒；PageUp/PageDown ±10% 时长（至少 1 秒）；Home / End 到两端。
 * 语义带方向：PageUp 往前、PageDown 往后，与播放器里的进度方向一致。
 *
 * @param key 键盘事件的 key
 * @param progress 当前进度（秒）
 * @param duration 总时长（秒，已按 >= 0 归一）
 * @returns 目标秒数（已夹在 [0, duration]）；不认识的键返回 null，调用方不 preventDefault
 */
export function scrubKeyTarget(key: string, progress: number, duration: number): number | null {
  const total = Math.max(0, duration);
  let target: number;
  switch (key) {
    case 'ArrowLeft':
    case 'ArrowDown':
      target = progress - 5;
      break;
    case 'ArrowRight':
    case 'ArrowUp':
      target = progress + 5;
      break;
    case 'PageDown':
      target = progress - Math.max(1, total * 0.1);
      break;
    case 'PageUp':
      target = progress + Math.max(1, total * 0.1);
      break;
    case 'Home':
      target = 0;
      break;
    case 'End':
      target = total;
      break;
    default:
      return null;
  }
  return Math.max(0, Math.min(total, target));
}
