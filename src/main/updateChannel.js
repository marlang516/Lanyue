/**
 * Beta 更新通道（FR-C3）
 *
 * 把「参与测试版（beta）更新」这一个用户偏好，翻译成 electron-updater 的两个开关：
 *
 *   allowPrerelease —— 是否把 GitHub 上的预发布（pre-release）纳入检查范围。
 *                      稳定通道用户保持 false（默认），只看正式发布的 latest.yml；
 *                      开关打开后为 true，才能解析到 X.Y.Z-beta.N 这类预发布版本。
 *   allowDowngrade  —— **恒为 false**：切回稳定通道时，若当前安装的是更高的预发布版
 *                      （如 1.3.0-beta.1 而稳定通道最新是 1.2.2），electron-updater
 *                      若允许降级会把 1.2.2 当成「更新」推回来。产品要求是「不会自动
 *                      降级安装」——由用户自行到 Releases 安装上一稳定版，所以这里显式
 *                      关掉，不依赖库的默认值。
 *
 * 为什么 allowDowngrade 必须每次检查前重新落定：
 *   electron-updater 的 channel setter（AppUpdater.js）会把 allowDowngrade 改成 true，
 *   镜像兜底路径（updateMirror.js 的 useMirrorFeed）就会设置 channel。只在启动/切换
 *   开关时设置一次，首轮失败走镜像后降级保护就静默失效了。
 *
 * 为什么不用 autoUpdater.channel 显式切到 'beta'：
 *   一设 channel 就触发上面那个 setter 把 allowDowngrade 置 true；而且 GitHub 提供者
 *   在 allowPrerelease=true 时会自行从 releases atom feed 第一条解析 tag 并回退读
 *   latest.yml（发版流水线确实只产出 latest.yml），不需要我们指定 channel。
 */
'use strict';

/** prefs.json 里的键：参与 beta 预发布更新（默认关）。备份可携，见 cloudSync 白名单核对。 */
const BETA_PREF_KEY = 'betaUpdatesEnabled';

/**
 * 版本号是否带预发布段（X.Y.Z-beta.N / X.Y.Z-rc.N / 任意 semver prerelease）。
 * 只做形态判定，不比较大小；不引入 semver 直接依赖（它只是 electron-updater 的传递依赖）。
 * @param {string|null|undefined} version
 * @returns {boolean}
 */
function isPrereleaseVersion(version) {
  const raw = String(version == null ? '' : version).trim().replace(/^v/i, '');
  const m = /^\d+\.\d+\.\d+-([0-9A-Za-z.-]+)(?:\+[0-9A-Za-z.-]+)?$/.exec(raw);
  return !!(m && m[1]);
}

/**
 * 由偏好与当前版本推导出应落到 autoUpdater 上的开关状态（纯函数）。
 *
 * @param {{ betaOptIn?: boolean, currentVersion?: string }} [opts]
 * @returns {{ beta: boolean, allowPrerelease: boolean, allowDowngrade: boolean, currentIsPrerelease: boolean }}
 */
function resolveUpdateChannel(opts) {
  const o = opts && typeof opts === 'object' ? opts : {};
  const beta = o.betaOptIn === true;
  return {
    beta,
    allowPrerelease: beta,
    // 降级保护：无论开关开/关都不自动降级安装
    allowDowngrade: false,
    currentIsPrerelease: isPrereleaseVersion(o.currentVersion),
  };
}

/**
 * 把通道状态落到 autoUpdater 实例上（同步属性赋值，无网络动作）。
 *
 * @param {{ allowPrerelease?: boolean, allowDowngrade?: boolean }} autoUpdater electron-updater 的 autoUpdater（测试可传记录型假对象）
 * @param {{ betaOptIn?: boolean, currentVersion?: string }} [opts]
 */
function applyUpdateChannel(autoUpdater, opts) {
  const state = resolveUpdateChannel(opts);
  if (autoUpdater && typeof autoUpdater === 'object') {
    autoUpdater.allowPrerelease = state.allowPrerelease;
    autoUpdater.allowDowngrade = state.allowDowngrade;
  }
  return state;
}

module.exports = {
  BETA_PREF_KEY,
  isPrereleaseVersion,
  resolveUpdateChannel,
  applyUpdateChannel,
};
