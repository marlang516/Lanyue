/**
 * 文件名清洗（零状态纯函数）。
 *
 * 从 `src/main/downloadQueue.js` 外移（ADR 0003 §5 步骤 1）。本函数不读任何闭包
 * 状态、不依赖注入端口，只做「非法字符替换 + 限长」，因此可以独立单测与复用。
 * 主文件保留同名 re-export（`module.exports.sanitizeFilename`），导出面不变。
 */

const CONTROL_RE = /[^\u0020-\u007E\u0080-\uFFFF]/g;

/**
 * 清洗文件名（去掉路径分隔符与非法字符，限长 200）
 * @param {string} name
 * @returns {string}
 */
function sanitizeFilename(name) {
  const cleaned = String(name ?? '')
    .replace(CONTROL_RE, '_')
    .replace(/[\\/:*?"<>|]/g, '_');
  if (cleaned.length <= 200) return cleaned;
  // 截断必须保住扩展名：renderFileName 先拼好 `.mp3` 再交给本函数，
  // 长标题 / 长模板 / 同名后缀叠加后会越过 200，直接 substring 会把扩展名切掉，
  // 落盘成无扩展名文件，后续按 ext 分支的元数据写入与「打开」都会走错（m-3）。
  const dot = cleaned.lastIndexOf('.');
  const ext = dot > 0 && cleaned.length - dot <= 12 ? cleaned.slice(dot) : '';
  const stem = cleaned.slice(0, Math.max(1, 200 - ext.length));
  return stem + ext;
}

module.exports = {
  sanitizeFilename,
};