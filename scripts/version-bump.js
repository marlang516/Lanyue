#!/usr/bin/env node
/**
 * 版本号工具（同时同步 package.json 与 package-lock.json）
 *
 * ⚠️ 现状说明：**没有任何 git hook 在调用本脚本**，版本号历史上一向靠手改。
 *    本脚本仅作为手动工具保留：`node scripts/version-bump.js`
 *
 * 用法：
 * - `node scripts/version-bump.js`
 *     稳定版 X.Y.Z      → X.Y.(Z+1)（patch）
 *     预发布 X.Y.Z-beta.N / -rc.N → X.Y.Z（晋升为同版本正式版，见 docs/RELEASING.md）
 * - `node scripts/version-bump.js --beta`（或 `--rc`）
 *     预发布 → 同通道序号 +1（1.2.3-beta.1 → 1.2.3-beta.2）
 *     稳定版 → X.Y.(Z+1)-beta.1（为下一个补丁线开灰度）
 * - `node scripts/version-bump.js --set 1.3.0-beta.1`
 *     显式指定版本（例如为下一个 minor 开 beta）
 *
 * 行为：
 * - 读取 package.json 当前 version，计算新版本
 * - 写回 package.json
 * - 同步 package-lock.json 的 version（历史上 lock 曾长期落后于 package.json）
 * - 不写 CHANGELOG（由发版人按 docs/RELEASING.md 维护）、不做 git add
 *
 * 环境变量 SKIP_VERSION_BUMP=1 可跳过（供 hook 做递归保护）
 */
const fs = require('fs');
const path = require('path');

const SEMVER = /^(\d+)\.(\d+)\.(\d+)(?:-(beta|rc)\.(\d+))?$/;

/**
 * 计算下一个版本号（纯函数，便于测试）。
 * @param {string} current 当前版本（X.Y.Z 或 X.Y.Z-beta.N / X.Y.Z-rc.N）
 * @param {{ channel?: string }} [options] channel 为空表示「稳定线」：预发布晋升为正式版、正式版 bump patch
 */
function nextVersion(current, options = {}) {
  const m = SEMVER.exec(String(current));
  if (!m) throw new Error(`版本格式不合法: ${current}`);
  const major = Number(m[1]);
  const minor = Number(m[2]);
  const patch = Number(m[3]);
  const pre = m[4];
  const count = m[5] ? Number(m[5]) : 0;

  const channel = options.channel || '';
  if (channel) {
    if (channel !== 'beta' && channel !== 'rc') {
      throw new Error(`未知预发布通道: ${channel}`);
    }
    if (pre === channel) return `${major}.${minor}.${patch}-${channel}.${count + 1}`;
    return `${major}.${minor}.${patch + 1}-${channel}.1`;
  }
  if (pre) return `${major}.${minor}.${patch}`;
  return `${major}.${minor}.${patch + 1}`;
}

/**
 * 在指定仓库目录执行版本写入（同时同步 package-lock.json）。
 * @param {string} rootDir 含 package.json / package-lock.json 的目录
 * @param {{ channel?: string, set?: string }} [options]
 */
function bumpRepository(rootDir, options = {}) {
  const pkgPath = path.join(rootDir, 'package.json');
  const lockPath = path.join(rootDir, 'package-lock.json');

  const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8'));
  const oldVersion = pkg.version;
  const newVersion = options.set || nextVersion(oldVersion, { channel: options.channel });
  if (!SEMVER.test(newVersion)) {
    throw new Error(`目标版本格式不合法: ${newVersion}`);
  }
  if (newVersion === oldVersion) {
    return { oldVersion, newVersion, lockSynced: false, changed: false };
  }

  pkg.version = newVersion;
  fs.writeFileSync(pkgPath, JSON.stringify(pkg, null, 2) + '\n');

  let lockSynced = false;
  try {
    if (fs.existsSync(lockPath)) {
      const lock = JSON.parse(fs.readFileSync(lockPath, 'utf8'));
      lock.version = newVersion;
      if (lock.packages && lock.packages['']) lock.packages[''].version = newVersion;
      fs.writeFileSync(lockPath, JSON.stringify(lock, null, 2) + '\n');
      lockSynced = true;
    }
  } catch (e) {
    console.warn('[version-bump] package-lock.json 同步失败（不影响版本号更新）:', e.message);
  }
  return { oldVersion, newVersion, lockSynced, changed: true };
}

function parseArgs(argv) {
  const options = {};
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--beta' || arg === '--rc') {
      options.channel = arg.slice(2);
    } else if (arg === '--set') {
      const value = argv[++i];
      if (!value) throw new Error('--set 需要一个版本号参数');
      options.set = value;
    } else {
      throw new Error(`未知参数: ${arg}`);
    }
  }
  return options;
}

function main(argv = process.argv.slice(2)) {
  if (process.env.SKIP_VERSION_BUMP === '1') return 0;
  const options = parseArgs(argv);
  const result = bumpRepository(path.join(__dirname, '..'), options);
  if (!result.changed) {
    console.log('[version-bump] 版本未变化:', result.oldVersion);
    return 0;
  }
  console.log(
    `[version-bump] ${result.oldVersion} → ${result.newVersion}`
    + `${result.lockSynced ? '（package-lock.json 已同步）' : ''}`,
  );
  return 0;
}

if (require.main === module) {
  try {
    process.exitCode = main();
  } catch (e) {
    console.error('[version-bump]', e.message);
    process.exitCode = 1;
  }
}

module.exports = { SEMVER, nextVersion, bumpRepository, parseArgs, main };
