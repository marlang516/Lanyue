/**
 * 用户偏好 IPC
 *
 * 注册：get-pref / set-pref
 *
 * 持久化到 userData/prefs.json（用 utils/prefs.js）
 */

const prefs = require('../../utils/prefs');
const { handle } = require('./register');
const logger = require('../../utils/logger');
const approvedDirs = require('../approvedDirs');
const {
  WRITABLE_PREF_KEYS,
  READABLE_PREF_KEYS,
  validatePrefValue,
} = require('../../shared/prefSchema.mjs');

// C1: 目录型偏好只有「用户经原生选器选过的」（select-dir 登记 + 启动 seed）
// 才允许写入，否则被 XSS 的渲染层可直接 set-pref('saveDir','C:\Windows\...')
// 绕过下载落盘沙箱。空值视为清除，放行。
const { DIR_PREF_KEYS } = approvedDirs;

// H9: 写侧白名单（get-pref 读侧白名单同理）由 src/shared/prefSchema.mjs 唯一派生：
// 键名 / 类型 / 默认值 / 归属层 / 是否可备份全在一张表里，新增键只改那一处。
// 渲染层消费方与白名单的双向对账仍由 test/prefs-whitelist.test.js 与
// test/prefs-key-reconciliation.test.js 钉住。
const ALLOWED_PREF_KEYS = WRITABLE_PREF_KEYS;

function register() {
  handle('get-pref', (_, key) => {
    if (!READABLE_PREF_KEYS.has(key)) {
      logger.warn('[prefs] 拒绝读取未白名单的键:', key);
      return undefined;
    }
    // 凭证键只回「配过没有」的布尔：prefs.get 对 SECRET_KEYS 是透明解密回明文的，
    // 界面不需要那根 Key，只问「配过没有」。
    // 这一支必须排在 prefs.get 之前 —— 顺序反了就是明文跨界。
    if (prefs.isSecretKey(key)) return prefs.hasSecret(key);
    return prefs.get(key);
  });
  handle('set-pref', (_, key, value) => {
    if (!ALLOWED_PREF_KEYS.has(key)) {
      logger.warn('[prefs] 拒绝写入未白名单的键:', key);
      return false;
    }
    if (!validatePrefValue(key, value)) {
      logger.warn('[prefs] 拒绝写入类型不符的值:', key);
      return false;
    }
    if (DIR_PREF_KEYS.has(key) && value && !approvedDirs.isApprovedDir(value)) {
      logger.warn('[prefs] 拒绝未批准的目录:', key);
      return false;
    }
    // 凭证键在安全存储不可用时会返回 false（拒绝明文落盘）——
    // 如实回 false，别对调用方谎报「已保存」（渲染层据此提示用户）
    return prefs.set(key, value) !== false;
  });
  // 修复 B8：搜索历史通过 IPC 持久化到主进程 prefs.json（而非渲染端 localStorage）
  handle('get-search-history', () => prefs.get('searchHistory') || []);
  handle('set-search-history', (_, history) => {
    if (!Array.isArray(history)) return false;
    prefs.set('searchHistory', history.slice(0, 20)); // 上限 20 条
    return true;
  });
}

module.exports = { register, ALLOWED_PREF_KEYS, READABLE_PREF_KEYS };
