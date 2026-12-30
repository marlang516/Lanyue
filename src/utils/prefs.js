/**
 * 用户偏好持久化
 *
 * 存储内容（JSON 文件 userData/prefs.json）：
 *   - saveDir:       下载目录（用户在设置里改过的）
 *   - localDirPath:  本地音乐库目录
 *
 * 与 cookieStore 的区别：
 *   - cookieStore 存的是"登录态"，敏感，不应备份
 *   - prefs 存的是"用户偏好"，可备份，丢失不影响功能
 *
 * 另有一个本机内部键 prefsVersion（schema 版本，见 utils/dataMigration.js）：
 * 它只描述这份文件被升到哪一版，不是用户设置，故不进任何白名单。
 *
 * 关于同步 IO（有意保留的例外，勿当作遗漏）：
 *   prefs 极小且全程内存缓存，同步 IO 只剩两类允许场景：
 *   - 首次加载与 schema 迁移发生在 app.whenReady 启动早期（main/index.js
 *     读取目录偏好即触发），属「启动早期」例外；
 *   - flush() 只在退出路径立即同步写完（main/index.js flushBeforeExit），
 *     此时事件循环可能已不再推进，await 等不到回调；
 *   运行期写盘（set 防抖、flushAsync）一律走 atomicWriteJsonAsync 串行写链。
 */

const fs = require('fs');
const path = require('path');
const logger = require('./logger');
const secret = require('./secretStore');
const { atomicWriteJson, atomicWriteJsonAsync, safeReadJson, cleanupOrphanTemps, prunePreUpgradeBackups } = require('./atomicFile');
const { migratePrefs } = require('./dataMigration');

// M4: 这些键是凭证级数据，落盘必须走 safeStorage 加密；
// get 时透明解回明文，解密不可用（换机导入的备份）按未配置处理。
// AI 音乐与大模型厂商被删后已无凭证键（凭证改由 cookieStore / cloudSync / MCP
// 各自的 secretStore 通道保管），故此表为空 —— 机制留着，将来新增凭证键时直接登记。
// 空 Set 会被推成 Set<never>，`has(String(key))` 在 strict 下报 TS2345；
// @type 让类型即文档，新增凭证键时也拦不住非 string 键。
/** @type {Set<string>} */
const SECRET_KEYS = new Set([]);

/**
 * 某个键是不是凭证键。
 *
 * 读侧（IPC）拿这个判据决定「给不给值」：凭证键永不复原明文，只回布尔。
 *
 * @param {string} key
 * @returns {boolean}
 */
function isSecretKey(key) {
  return SECRET_KEYS.has(String(key));
}

/**
 * 凭证值算不算「配过了」。两种形态都认（裸串 / {槽位: 值} 的 JSON 映射）：
 *   1. 一根裸串（旧格式：一把 Key）
 *   2. 一个 {槽位: 值} 的 JSON 映射（现在：一把 Key 分给各厂商）
 * 空串 / 空映射 / 坏 JSON 一律算**未配置** —— 宁可说"没配"，
 * 也不把一整串坏数据当成"配过了"。
 *
 * @param {string} plain 解密后的明文
 * @returns {boolean}
 */
function _secretHasValue(plain) {
  const s = typeof plain === 'string' ? plain.trim() : '';
  if (!s) return false;
  if (s.startsWith('{')) {
    let obj;
    try { obj = JSON.parse(s); } catch (_e) { return false; }
    if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return false;
    return Object.values(obj).some((v) => typeof v === 'string' && v.trim());
  }
  return true;
}

/**
 * 凭证键是否已配置 —— **只回布尔，永不回明文**。
 *
 * 为什么需要它：prefs.get 对 SECRET_KEYS 是透明解密回明文的（主进程出网要那根 Key），
 * 但界面侧只需要知道"配过没有"——Key 本体不过界，界面拿不到那根 Key。
 * 解不开（换机导入的密文）按未配置处理。
 *
 * @param {string} key
 * @returns {boolean}
 */
function hasSecret(key) {
  if (!isSecretKey(key)) return false;
  const data = _load();
  const stored = data[key];
  if (typeof stored !== 'string') return false;
  let plain;
  try {
    plain = secret.decrypt(stored);
  } catch (e) {
    logger.warn('prefs: 凭证键解密失败:', _errMsg(e));
    return false;
  }
  return _secretHasValue(plain);
}

/** @type {string|null} */
let _userDataPath = null;
/** @type {Record<string, any>|null} 内存缓存，避免每次都读盘 */
let _cache = null;
/** @type {NodeJS.Timeout|null} 防抖写入 */
let _writeTimer = null;
/** 运行期异步写串行链（避免 set 防抖与 flushAsync 并发写同一个 .tmp） */
let _writeChain = Promise.resolve();

/** @param {unknown} e @returns {string} */
function _errMsg(e) {
  return e && typeof e === 'object' && 'message' in e ? String(/** @type {{message: unknown}} */ (e).message) : String(e);
}

/** 运行期异步落盘：串行执行，真正写时再取 _cache，后完成的写永远反映最新偏好 */
function _writeAsync() {
  _writeChain = _writeChain
    .then(() => {
      const fp = _getFilePath();
      if (!fp) return;
      return atomicWriteJsonAsync(fp, _cache || {});
    })
    .catch((e) => {
      logger.warn('prefs: 写入失败:', _errMsg(e));
    });
  return _writeChain;
}

/** @param {string} userDataPath */
function init(userDataPath) {
  _userDataPath = userDataPath;
  _cache = null;
  _writeTimer = null;
}

function _getFilePath() {
  if (!_userDataPath) return null;
  return path.join(_userDataPath, 'prefs.json');
}

function _readFromDisk() {
  try {
    const fp = _getFilePath();
    if (!fp || !fs.existsSync(fp)) return {};
    const res = safeReadJson(fp);
    if (!res.ok) {
      // 损坏文件已备份为 prefs.json.bak，此处走空对象等下次写入覆盖
      logger.warn('prefs: 文件损坏，已备份为 .bak，使用空对象');
      return {};
    }
    if (res.empty) return {};
    const parsed = res.data;
    return (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) ? parsed : {};
  } catch (e) {
    logger.warn('prefs: 加载失败，使用空对象:', _errMsg(e));
    return {};
  }
}

/**
 * 磁盘态 → 内存态：读文件，并顺手把 schema 升到当前版本。
 *
 * 迁移放在这里而不是各个读取方：prefs.json 长什么样只由本模块定义，要求每个
 * 调用方自己判断版本，就等着有人漏判。升级结果必须**立即落盘**（不走 set 的
 * 300ms 防抖）：只升内存的话，用户重启读到的还是老文件，迁移等于白做；而下次
 * 启动又会再迁一次，永远迁不完。落盘失败只告警 —— 读路径不能因为写不进去而挂。
 * @returns {Record<string, any>}
 */
function _load() {
  if (_cache !== null) return _cache;
  const fresh = _readFromDisk();
  _cache = fresh;
  const migrated = migratePrefs(fresh);
  // 高版本快照：不降级、不清空、不写盘覆盖原文件（FR-D1 第 4 条）
  if (migrated.applied.length === 0) {
    if (migrated.skipped) logger.warn('prefs: 检测到高于当前版本的 prefs.json，已安全忽略且未改写原文件');
    return fresh;
  }
  _cache = migrated.data;
  const fp = _getFilePath();
  // 未 init（fp 为 null）时只升内存：此时没有可信的落盘位置
  if (!fp) return _cache;
  // 启动清理：回收上次「写 tmp 后 rename 前被强杀」留下的孤儿临时文件
  cleanupOrphanTemps(path.dirname(fp));
  // FR-D2：迁移前做一次升级前备份（最多保留最近 2 代，原子替换不覆盖最后一份完好备份）
  if (fs.existsSync(fp)) {
    try {
      const backup = `${fp}.pre-migrate-${Date.now()}`;
      fs.copyFileSync(fp, backup);
      prunePreUpgradeBackups(fp, { keep: 2 });
      logger.log('[prefs] 迁移前备份:', path.basename(backup));
    } catch (_e) {
      // 备份失败不阻断迁移
    }
  }
  try {
    atomicWriteJson(fp, _cache);
  } catch (e) {
    logger.warn('prefs: 迁移结果落盘失败（本次运行仍按新 schema）:', _errMsg(e));
  }
  return _cache;
}

/**
 * @param {string} key
 * @param {any} [defaultValue]
 */
function get(key, defaultValue) {
  const data = _load();
  const v = data[key] !== undefined ? data[key] : defaultValue;
  if (SECRET_KEYS.has(key) && typeof v === 'string') return secret.decrypt(v) || '';
  return v;
}

/**
 * 写入偏好。
 *
 * @returns {boolean} 是否真的写入（凭证键在安全存储不可用时会被拒绝并返回 false，
 *   调用方据此给用户可操作提示；普通键恒为 true）。
 */
/**
 * @param {string} key
 * @param {any} value
 * @returns {boolean}
 */
function set(key, value) {
  _load();  // 确保 _cache 已初始化
  /** @type {Record<string, any>} */
  const cache = /** @type {Record<string, any>} */ (_cache);
  if (value === undefined || value === null) {
    delete cache[key];
  } else if (SECRET_KEYS.has(key) && typeof value === 'string') {
    // 审计 P1：加密不可用/失败时**拒绝写入**，绝不把计费密钥明文落进 prefs.json。
    // 旧实现在这里直接透传明文，用户既看不到告警、文件里也是明文。
    let encrypted;
    try {
      encrypted = secret.encrypt(value);
    } catch (e) {
      logger.warn(`prefs: 拒绝保存凭证键 ${key}：`, _errMsg(e));
      return false;
    }
    cache[key] = encrypted;
  } else {
    cache[key] = value;
  }
  // 防抖 300ms 写盘（避免短时间内多次改）
  if (_writeTimer) clearTimeout(_writeTimer);
  _writeTimer = setTimeout(() => {
    _writeTimer = null;
    void _writeAsync();
  }, 300);
  return true;
}

/** 退出路径专用同步写（见文件头）：运行期调用方请改用并 await flushAsync() */
function flush() {
  if (_writeTimer) {
    clearTimeout(_writeTimer);
    _writeTimer = null;
  }
  try {
    const fp = _getFilePath();
    if (!fp) return;
    atomicWriteJson(fp, _cache || {});
  } catch (e) {
    logger.warn('prefs: flush 失败:', _errMsg(e));
  }
}

/** 运行期立即落盘（异步）：取消防抖，经串行写链写入最新缓存 */
async function flushAsync() {
  if (_writeTimer) {
    clearTimeout(_writeTimer);
    _writeTimer = null;
  }
  await _writeAsync();
}

/**
 * 释放资源（测试清理用）
 * 取消挂起的防抖写盘，避免在目录删除后还触发
 */
function destroy() {
  if (_writeTimer) {
    clearTimeout(_writeTimer);
    _writeTimer = null;
  }
  _cache = null;
  _userDataPath = null;
}

module.exports = { init, get, set, getAll: _load, flush, flushAsync, destroy, SECRET_KEYS, isSecretKey, hasSecret };
