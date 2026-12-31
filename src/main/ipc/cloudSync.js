/**
 * 云同步 IPC - 导出/导入所有用户数据
 *
 * 注册: export-all-data / import-all-data
 */

const { handle } = require('./register');
const prefs = require('../../utils/prefs');
const { ALLOWED_PREF_KEYS } = require('./prefs');
const history = require('../../utils/history');
const secretStore = require('../../utils/secretStore');
const webdav = require('../../utils/webdav');
const { syncOnce } = require('../../utils/cloudSyncCore');
const { GRANT_PREF_KEY, evaluateHttpAuthz, createGrantRegistry } = require('../webdavGrants');
const { repairIds } = require('../../utils/syncMerge');
const tombstoneStore = require('../tombstoneStore');
const approvedDirs = require('../approvedDirs');
const { DIR_PREF_KEYS } = approvedDirs;
const path = require('path');
const logger = require('../../utils/logger');
// 备份 schema 的唯一权威：导出写它、导入按它升级（见 utils/dataMigration.js）
const { BACKUP_SCHEMA_VERSION, migrateBackup } = require('../../utils/dataMigration');
// 主进程即 UI 线程：文件 IO 必须异步
const fsa = require('../../utils/fsAsync');

/**
 * 端口注入：由组装根（main/ipc/index.js）提供，避免本模块直取 electron。
 * @type {{ showSaveDialog?: Function, showOpenDialog?: Function, getUserDataDir?: () => string, confirmInsecureHttp?: Function }}
 */
let _ports = {
  showSaveDialog: null,
  showOpenDialog: null,
  getUserDataDir: null,
  confirmInsecureHttp: null,
};

// 不随备份走的键：凭证级数据（prefs.SECRET_KEYS，落盘是 safeStorage 密文，跨机
// 根本解不开，留在备份里只是把密钥材料抄进一个用户可能随手分享的文件）
// + 本机同步配置（WebDAV 连接参数、MCP 令牌、主进程原生授权登记）。
// 这份清单同时喂导出与导入两侧 —— 曾经导出侧另抄了一份 5 键字面量，漏掉了
// 当时的计费密钥键，结果每次导出都把密钥密文写进备份，148 之后导入侧还会把
// 别机器的解不开的密文当本地配置装上。derive 之后新增凭证键自动两侧跟上。
const NONPORTABLE_PREF_KEYS = new Set([...prefs.SECRET_KEYS,
  'webdavUrl', 'webdavUser', 'webdavPass', 'webdavLastSyncAt', 'webdavAllowInsecure', 'mcpToken',
  GRANT_PREF_KEY,
  // 听歌记录（Last.fm / ListenBrainz）：凭证与账号状态仅属于本机，不随备份迁移
  ...require('../scrobble/service').NONPORTABLE_KEYS,
  // 同步墓碑只对「同一远端快照」有意义：随备份搬到别的同步关系里只会误删
  'syncTombstones']);

// 导入允许写入的 prefs 键：以 ipc/prefs.js 的 ALLOWED_PREF_KEYS 为唯一来源。
// 曾经这里也手抄过一份字面量清单，结果每加一个设置键就漂移一次——备份里明明
// 存着 换源排除平台/歌词逐曲覆写/倍速/队列完成后动作…，导入时被静默丢弃，
// 换机恢复完用户只看到"设置少了一半"。
const IMPORTABLE_PREF_KEYS = new Set([...ALLOWED_PREF_KEYS,
  // 主进程内部维护的数据键（导出时单独收集，导入时回写）
  'userPlaylists', 'activeDownloadTemplate']);
for (const k of NONPORTABLE_PREF_KEYS) IMPORTABLE_PREF_KEYS.delete(k);

// 导出前挑掉不可携键；返回剔除计数，便于导出侧如实报告
function pickExportablePrefs(raw) {
  const kept = {};
  let dropped = 0;
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return { kept, dropped };
  for (const [key, value] of Object.entries(raw)) {
    if (NONPORTABLE_PREF_KEYS.has(key)) { dropped++; continue; }
    kept[key] = value;
  }
  return { kept, dropped };
}

// 从不可信备份里挑出可回写的 prefs 键。两道闸：白名单 + 目录键的已批准目录守卫
// （导入不等于授予任意目录读写权，被挡下的目录键计数以便如实报告）。
function pickImportablePrefs(raw) {
  const kept = {};
  let droppedDirs = 0;
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return { kept, droppedDirs };
  for (const [key, value] of Object.entries(raw)) {
    if (!IMPORTABLE_PREF_KEYS.has(key)) continue;
    if (DIR_PREF_KEYS.has(key) && value && !approvedDirs.isApprovedDir(value)) {
      droppedDirs++;
      continue;
    }
    kept[key] = value;
  }
  return { kept, droppedDirs };
}

function register(options = {}) {
  const opts = options || {};
  _ports = {
    showSaveDialog: typeof opts.showSaveDialog === 'function' ? opts.showSaveDialog : null,
    showOpenDialog: typeof opts.showOpenDialog === 'function' ? opts.showOpenDialog : null,
    getUserDataDir: typeof opts.getUserDataDir === 'function' ? opts.getUserDataDir : null,
    confirmInsecureHttp: typeof opts.confirmInsecureHttp === 'function' ? opts.confirmInsecureHttp : null,
  };
  // 导出所有数据
  handle('export-all-data', async () => {
    try {
      if (!_ports.showSaveDialog) return { success: false, error: 'DIALOG_UNAVAILABLE' };
      const result = await _ports.showSaveDialog({
        title: '导出揽乐数据',
        defaultPath: `music-downloader-backup-${Date.now()}.json`,
        filters: [{ name: 'JSON', extensions: ['json'] }],
      });

      if (result.canceled || !result.filePath) {
        return { success: false, canceled: true };
      }

      // 收集所有数据（键名与真实存储对齐：历史在 history.json）。
      // EQ 三键（eqPreset/eqGains/eqBypass）不在此逐键手抄：它们都在
      // ALLOWED_PREF_KEYS 白名单里，已随下面的 data.prefs 全量搬运——
      // 手抄一份只会造出第二个家，且逐键手抄必漏键的坑已被验证过两次（148/151）。
      const historyStats = history.stats();
      // WebDAV 凭证、MCP 令牌、AI 计费密钥不进备份：密码/令牌是 safeStorage 密文
      // （跨机不可解），url/user 属本机同步配置，带走只会让另一台设备误连
      const exportedPrefs = pickExportablePrefs(prefs.getAll ? prefs.getAll() : await getAllPrefs());
      const exportData = {
        version: BACKUP_SCHEMA_VERSION,
        exportedAt: new Date().toISOString(),
        app: 'music-downloader',
        data: {
          prefs: exportedPrefs.kept,
          userPlaylists: prefs.get('userPlaylists') || [],
          downloadTemplates: prefs.get('downloadTemplates') || [],
          activeTemplate: prefs.get('activeDownloadTemplate') || null,
          // 真实下载/播放历史（history.json，此前导出的是永无人读的 prefs 废键）
          downloadHistory: history.query({ limit: history.MAX_ENTRIES }).items,
          historyTotal: historyStats.total,
        },
      };

      await fsa.writeText(result.filePath, JSON.stringify(exportData, null, 2));
      return { success: true, path: result.filePath };
    } catch (e) {
      logger.warn('导出失败:', e);
      return { success: false, error: e.message };
    }
  });

  // 导入数据
  handle('import-all-data', async () => {
    try {
      const result = await _ports.showOpenDialog({
        title: '导入揽乐数据',
        filters: [{ name: 'JSON', extensions: ['json'] }],
        properties: ['openFile'],
      });

      if (result.canceled || !result.filePaths?.length) {
        return { success: false, canceled: true };
      }

      const filePath = result.filePaths[0];
      // 备份是外部文件：先看体积再读。没有上限时一个超大 JSON 会先被整份读进
      // 主进程内存（UI 线程），再在 JSON.parse 上翻倍（n-7）。
      const MAX_IMPORT_BYTES = 32 * 1024 * 1024;
      const size = await fsa.sizeOf(filePath);
      if (size != null && size > MAX_IMPORT_BYTES) {
        return {
          success: false,
          error: `备份文件过大（${Math.ceil(size / 1048576)} MB，上限 32 MB）`,
        };
      }
      const content = await fsa.tryReadText(filePath);
      if (content === null) {
        return { success: false, error: '无法读取所选文件' };
      }
      const importData = JSON.parse(content);
      // 备份是外部文件：先把 schema 升到当前版本，之后所有读取（含格式校验）
      // 都只看迁移后的 payload —— 否则每加一版 schema，版本判断就得散落在
      // 各处读取点上，漏一处就是静默丢数据。
      const migrated = migrateBackup(importData);
      if (migrated.skipped) {
        return { success: false, error: '备份文件版本过新，请升级揽乐后再导入' };
      }
      const payload = migrated.payload;

      // 验证格式
      if (!payload.app || !payload.data) {
        return { success: false, error: '文件格式无效，不是有效的备份文件' };
      }

      if (payload.app !== 'music-downloader') {
        return { success: false, error: '该文件来自其他应用，不匹配' };
      }

      const { data } = payload;
      const results = [];
      // 顶层字段已经 repairIds 后入库。data.prefs 里还有同一份未修复的副本
      // （导出走 getAll），再 set 一次会把非法 id 写回去。只跳过已经入库的键；
      // 顶层缺席时 prefs 里那份仍是唯一副本，不能丢。
      const replacedByRepair = new Set();

      // 恢复歌单 / 模板 / 活动模板（真实存储键）
      // 备份文件是外部数据：id 修复后再入库（渲染层拿 id 拼 onclick）
      if (Array.isArray(data.userPlaylists)) {
        const playlists = repairIds(data.userPlaylists, 'pl');
        prefs.set('userPlaylists', playlists);
        replacedByRepair.add('userPlaylists');
        results.push(`歌单: ${playlists.length} 个`);
      }

      if (Array.isArray(data.downloadTemplates)) {
        const templates = repairIds(data.downloadTemplates, 'tpl');
        prefs.set('downloadTemplates', templates);
        replacedByRepair.add('downloadTemplates');
        results.push(`下载模板: ${templates.length} 个`);
      }

      if (data.activeTemplate !== undefined) {
        prefs.set('activeDownloadTemplate', data.activeTemplate);
        replacedByRepair.add('activeDownloadTemplate');
      }

      // 恢复下载历史（真实存储在 history.json；旧版备份里存在 prefs 里的
      // downloadHistory 键是废数据，此处只接受数组）
      if (Array.isArray(data.downloadHistory) && data.downloadHistory.length) {
        const imported = history.importEntries(data.downloadHistory);
        results.push(`下载历史: 导入 ${imported} 条`);
      }

      // 旧备份兼容分支：185 之前的备份把 EQ 抄在顶层（eqPreset/eqGains），
      // 更早的版本还有 eqSettings 对象。新备份的 EQ 只走下面的 data.prefs
      // 通用通道，此分支对 185 之后的备份是空转——但不能拆，拆了旧文件丢 EQ。
      if (data.eqPreset !== undefined || data.eqGains !== undefined) {
        if (data.eqPreset !== undefined) prefs.set('eqPreset', data.eqPreset);
        if (data.eqGains !== undefined) prefs.set('eqGains', data.eqGains);
        results.push('EQ 设置');
      } else if (data.eqSettings && typeof data.eqSettings === 'object') {
        prefs.set('eqPreset', data.eqSettings.preset);
        prefs.set('eqGains', data.eqSettings.gains);
        results.push('EQ 设置');
      }

      // 通用设置：只接受白名单键（导入文件内容不可信，防止注入未知键）
      if (data.prefs && typeof data.prefs === 'object') {
        const { kept, droppedDirs } = pickImportablePrefs(data.prefs);
        let applied = 0;
        for (const [key, value] of Object.entries(kept)) {
          if (replacedByRepair.has(key)) continue;
          prefs.set(key, value);
          applied++;
        }
        if (applied) results.push(`通用设置: ${applied} 项`);
        if (droppedDirs) results.push(`目录设置: ${droppedDirs} 项被忽略（需在设置中重新选择）`);
      }

      // 迁移过才追加这一行：用户排障时需要知道"这份文件被改写过"，
      // 而没升级过的备份（applied 为空）不该多出一条无意义的版本跃迁。
      let message = `导入成功:\n${results.join('\n')}`;
      if (migrated.applied.length) {
        message += `\n数据版本: v${migrated.fromVersion}→v${migrated.toVersion}`;
      }

      // set 是 300ms 防抖。成功返回之后立刻退出会把这次导入留在内存里。
      prefs.flush();
      return {
        success: true,
        message,
      };
    } catch (e) {
      logger.warn('导入失败:', e);
      return { success: false, error: e.message };
    }
  });

  // ── WebDAV 快照同步 ────────────────────────────────
  // 与上面的手动导出/导入不同：同步是可合并三类数据
  // （歌单/下载模板/下载历史）的双向并集，saveDir 等机器相关设置不参与。

  handle('cloud-sync-config-get', () => ({
    url: prefs.get('webdavUrl') || '',
    user: prefs.get('webdavUser') || '',
    hasPass: Boolean(prefs.get('webdavPass')),
    lastSyncAt: prefs.get('webdavLastSyncAt') || null,
    allowInsecure: prefs.get('webdavAllowInsecure') === true,
  }));

  handle('cloud-sync-config-set', (_e, cfg) => {
    if (!cfg || typeof cfg !== 'object') return { success: false, error: '参数无效' };
    const url = typeof cfg.url === 'string' ? cfg.url.trim() : '';
    if (url) {
      let u = null;
      try { u = new URL(url); } catch (_) { /* fallthrough */ }
      if (!u || (u.protocol !== 'http:' && u.protocol !== 'https:')) {
        return { success: false, error: '同步地址必须是合法的 http(s) URL' };
      }
    }
    prefs.set('webdavUrl', url);
    prefs.set('webdavUser', typeof cfg.user === 'string' ? cfg.user.trim() : '');
    // 明文 http 传凭据的显式授权（默认关闭，见 utils/webdav.js 的判据）
    if (typeof cfg.allowInsecure === 'boolean') {
      prefs.set('webdavAllowInsecure', cfg.allowInsecure);
    }
    // pass 为 undefined 时保持原密码不变；空串表示清除
    if (typeof cfg.pass === 'string') {
      if (!cfg.pass) {
        prefs.set('webdavPass', '');
      } else {
        // 审计 P1：安全存储不可用时拒绝保存 —— 别把 WebDAV 密码明文写进 prefs.json
        const stored = secretStore.tryEncrypt(cfg.pass);
        if (!stored) {
          logger.warn('[cloudSync] 拒绝保存 WebDAV 密码：本机安全存储不可用');
          return { success: false, error: 'SECRET_STORAGE_UNAVAILABLE' };
        }
        prefs.set('webdavPass', stored);
      }
    }
    return { success: true };
  });

  handle('cloud-sync-now', async () => {
    const config = {
      url: prefs.get('webdavUrl') || '',
      user: prefs.get('webdavUser') || '',
      pass: secretStore.decrypt(prefs.get('webdavPass') || ''),
      allowInsecure: prefs.get('webdavAllowInsecure') === true,
    };
    // P0-1：非回环明文 http 带凭据时，渲染层 allowInsecure 布尔不能自批 ——
    // 必须命中主进程原生授权登记，或现场弹 OS 确认框（渲染层无法伪造 / 自动接受）。
    const registry = createGrantRegistry(prefs.get(GRANT_PREF_KEY));
    const decision = evaluateHttpAuthz(config, registry.list());
    if (decision.action === 'prompt') {
      if (typeof _ports.confirmInsecureHttp !== 'function') {
        logger.warn('[cloudSync] 非回环 http 明文凭据需要原生授权，但确认端口不可用，fail-closed');
        return { success: false, error: 'INSECURE_HTTP_NEEDS_GRANT' };
      }
      let approved = false;
      try {
        approved = await _ports.confirmInsecureHttp({ url: config.url, origin: decision.origin });
      } catch (e) {
        logger.warn('[cloudSync] 不安全连接确认框失败:', e && e.message);
        approved = false;
      }
      if (!approved) return { success: false, error: 'USER_DENIED_INSECURE_HTTP', denied: true };
      registry.add(decision.origin);
      prefs.set(GRANT_PREF_KEY, registry.list());
      config.allowInsecure = true; // 本次已原生授权，放行 webdav 明文凭据闸
    } else if (decision.action === 'use-grant') {
      config.allowInsecure = true; // 该 origin 已在主进程授权登记内
    }
    const result = await syncOnce({
      config,
      localData: {
        userPlaylists: prefs.get('userPlaylists') || [],
        downloadTemplates: prefs.get('downloadTemplates') || [],
        downloadHistory: history.query({ limit: history.MAX_ENTRIES }).items,
        tombstones: tombstoneStore.getTombstones(),
      },
      fetchSnapshot: webdav.fetchSnapshot,
      pushSnapshot: webdav.pushSnapshot,
      applyMerged: (merged) => {
        prefs.set('userPlaylists', merged.userPlaylists);
        prefs.set('downloadTemplates', merged.downloadTemplates);
        prefs.set(tombstoneStore.PREF_KEY, merged.tombstones);
        // 历史走 importEntries 的 id+source upsert，天然幂等
        history.importEntries(merged.downloadHistory);
        history.flush();
      },
    });
    if (result.success) {
      prefs.set('webdavLastSyncAt', Date.now());
      // lastSyncAt 也走防抖。flush 必须在它之后，否则同步成功的歌单先落盘、
      // 这个时间戳仍可能停在内存里。
      prefs.flush();
    }
    return result;
  });
}

async function getAllPrefs() {
  // prefs.js 可能没有 getAll，尝试直接读取
  try {
    const userDataDir = _ports.getUserDataDir ? _ports.getUserDataDir() : '';
    if (!userDataDir) return {};
    const prefsPath = path.join(userDataDir, 'prefs.json');
    const raw = await fsa.tryReadText(prefsPath);
    if (raw) return JSON.parse(raw);
  } catch (_) {
    // 忽略非 JSON 格式或文件缺失
  }
  return {};
}

module.exports = {
  register, IMPORTABLE_PREF_KEYS, NONPORTABLE_PREF_KEYS, pickImportablePrefs, pickExportablePrefs,
};
