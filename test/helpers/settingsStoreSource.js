/**
 * 设置 store 源码读取助手
 *
 * 背景：设置 store（原 src/renderer/app/stores/settings.ts，约 1340 行）已按领域
 * 拆成 settings/ 目录下的若干子模块，原文件退化为兼容层（只做 export *）。
 *
 * 一批「源码守卫测试」保护的是**整个设置 store**这个语义，而不是某一个物理文件。
 * 拆文件后若每个测试各自去拼目录，改一次结构要改一打测试；统一从这里取全量源码，
 * 既让守卫继续有效，也不把测试焊死在文件布局上。
 *
 * 聚合顺序：兼容层在前、子模块按文件名排序在后。各守卫的计数钉（如 setPref 处数）
 * 依赖这段聚合文本；只要每个片段的内容只出现一次，顺序不影响计数。
 */

const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..', '..');
const STORE_DIR = path.join(ROOT, 'src', 'renderer', 'app', 'stores');
const COMPAT_FILE = path.join(STORE_DIR, 'settings.ts');
const SETTINGS_DIR = path.join(STORE_DIR, 'settings');

/** 设置 store 的全部物理文件绝对路径（兼容层在前，子模块按名排序在后） */
function settingsStoreFiles() {
  const mods = fs.existsSync(SETTINGS_DIR)
    ? fs.readdirSync(SETTINGS_DIR)
      .filter((f) => f.endsWith('.ts'))
      .sort()
      .map((f) => path.join(SETTINGS_DIR, f))
    : [];
  const compat = fs.existsSync(COMPAT_FILE) ? [COMPAT_FILE] : [];
  return [...compat, ...mods];
}

/** 相对仓库根的设置 store 文件清单（POSIX 分隔符） */
function settingsStoreRelFiles() {
  return settingsStoreFiles().map((p) => path.relative(ROOT, p).replace(/\\/g, '/'));
}

/** 拼接设置 store 全量源码（LF 归一化） */
function readSettingsStore() {
  return settingsStoreFiles()
    .map((p) => fs.readFileSync(p, 'utf8').replace(/\r\n/g, '\n'))
    .join('\n');
}

module.exports = {
  settingsStoreFiles,
  settingsStoreRelFiles,
  readSettingsStore,
};
