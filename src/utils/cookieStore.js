/**
 * Cookie 持久化存储
 * 用 electron app.getPath('userData') 存 JSON 文件，不依赖 electron-store 额外依赖
 *
 * 设计要点（P2-A 2026-06-11 修复）：
 * - 内存缓存：首次 loadAll 后缓存 JSON 对象，后续 get() 不再读盘
 * - set() 同时更新缓存和磁盘（避免下次 get 拿到旧值）
 * - clear() 语义不变；saveAll() 兼容外部直接调用
 *
 * 关于同步 IO（有意保留的例外，勿当作遗漏）：
 *   - get() 必须同步：api 层各平台拼请求头时都要同步取 cookie，改成异步
 *     会把整条取流链路变成 Promise；首次加载由 app.whenReady 早期的
 *     setCookieStore(cookieStore)→store.get('qq') 触发，属启动期例外，
 *     之后 get() 全程命中内存缓存，不再触盘；
 *   - 运行期写入（set/clear）走 atomicWriteJsonAsync 串行写链，不再同步写盘。
 *   因此唯一保留的同步 fs 是启动期首次读取 cookies.json。
 */

const fs = require('fs');
const path = require('path');
const logger = require('./logger');
const secret = require('./secretStore');
const { atomicWriteJsonAsync } = require('./atomicFile');

let _userDataPath = null;
// 内存缓存：null = 未加载；Object = 已加载
let _cache = null;
/** 运行期异步写串行链（避免连续 set 并写同一个 .tmp）
 * @type {Promise<boolean>} */
let _writeChain = Promise.resolve(true);

function init(userDataPath) {
  _userDataPath = userDataPath;
  // userData 路径变更（理论上不会发生，但保证健壮性）→ 失效缓存
  _cache = null;
}

function getFilePath() {
  if (!_userDataPath) return null;
  return path.join(_userDataPath, 'cookies.json');
}

/**
 * 从磁盘加载一次（仅在 _cache === null 时执行）
 * 失败/缺失/解析错误一律返回空对象
 */
function _ensureLoaded() {
  if (_cache !== null) return;
  try {
    const fp = getFilePath();
    if (!fp) {
      _cache = {};
      return;
    }
    // 启动期首次读取（见文件头）：ENOENT 走空对象，不告警
    const raw = fs.readFileSync(fp, 'utf8');
    if (!raw.trim()) {
      _cache = {};
      return;
    }
    const parsed = JSON.parse(raw);
    // 防御：必须是普通对象（攻击者/旧版本写入数组等异常结构）
    _cache = (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) ? parsed : {};
    // M4: 历史明文 cookie 首次加载即升级为加密形态并回写
    if (secret.canEncrypt()) {
      let upgraded = false;
      for (const k of Object.keys(_cache)) {
        const v = _cache[k];
        if (typeof v === 'string' && v && !v.startsWith(secret.PREFIX)) {
          // 单键失败只跳过该键的迁移：整段抛出去会被外层 catch 把 _cache
          // 清成空对象，等于一次加密抖动丢掉全部登录态
          try {
            _cache[k] = secret.encrypt(v);
            upgraded = true;
          } catch (e) {
            logger.warn(`[cookieStore] ${k} 迁移加密失败（保留原值）:`, e.message);
          }
        }
      }
      if (upgraded) void _persist();
    }
  } catch (e) {
    if (e && e.code !== 'ENOENT') logger.warn('[cookieStore] 加载失败，使用空对象:', e.message);
    _cache = {};
  }
}

/** 异步原子写盘（内容已是加密形态）：串行写链 + atomicWriteJsonAsync，崩溃不留半截 JSON */
function _persist() {
  // 在入队时固定目标路径与快照：后续 set 或 init 改路径不会污染这次写入
  const fp = getFilePath();
  const snapshot = { ...(_cache || {}) };
  _writeChain = _writeChain
    .then(async () => {
      if (!fp) return false;
      await atomicWriteJsonAsync(fp, snapshot);
      return true;
    })
    .catch((e) => {
      logger.warn('[cookieStore] 写入失败:', e.message);
      return false;
    });
  return _writeChain;
}

/**
 * 获取全量 Cookie 对象（O(1)，命中内存缓存）
 */
function loadAll() {
  _ensureLoaded();
  // 返回浅拷贝防止外部 mutate 内部缓存；密文在此解回明文给调用方
  const out = {};
  for (const k of Object.keys(_cache)) out[k] = secret.decrypt(_cache[k]) || '';
  return out;
}

/**
 * 获取单个平台的 Cookie（O(1) 内存查找）
 */
function get(platform) {
  _ensureLoaded();
  return secret.decrypt(_cache[platform] || '') || '';
}

/**
 * 保存单个平台的 Cookie
 * 空字符串视为删除（避免保存空 Cookie 占位）
 *
 * @returns {Promise<boolean>} 是否真的落盘成功。**false 表示拒绝保存** ——
 *   安全存储不可用时（secretStore 抛 SecretStorageError）宁可不存，
 *   也不把登录态明文写进 cookies.json。调用方必须 await 并检查返回值并告知用户。
 */
async function set(platform, cookie) {
  _ensureLoaded();
  if (cookie) {
    let encrypted;
    try {
      encrypted = secret.encrypt(cookie);
    } catch (e) {
      logger.warn('[cookieStore] 拒绝保存 Cookie：', e.message);
      return false;
    }
    _cache[platform] = encrypted;
  } else {
    delete _cache[platform];
  }
  // 异步原子写盘（M4：落盘形态为 safeStorage 密文）；串行链保证先后不互相覆盖
  return _persist();
}

function getAll() {
  return loadAll();
}

function clear(platform) {
  return set(platform, '');
}

/**
 * 强制从磁盘重载（用于测试/外部修改文件场景）
 */
function reload() {
  _cache = null;
}

module.exports = { init, get, set, getAll, clear, reload };