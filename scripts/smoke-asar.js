/**
 * asar 冒烟测试 —— 断言「打进包里的东西」确实正确
 *
 * 为什么需要它
 * ------------
 * `electron-builder` 打包成功 **不等于** 内容正确。以下都会静默产出旧内容或残缺包：
 *   - scripts/postbuild.js 漏拷某个目录（该脚本靠「目录清单」手工维护）
 *   - 平台模块被 rollup 当成 external（vite.app.config.mjs 的 rollupOptions.external）
 *   - 新增平台文件没被 readdirSync 扫到（打包时机/路径问题）
 *   - 版本号忘了同步（package.json 与 package-lock.json 各存一份）
 * 这些在开发态全看不出来 —— 开发态跑的是 src/ 源码，不是 dist/ 产物。
 * 只有把包解开、逐文件比对，才能确认「用户拿到手的那个 exe」是对的。
 *
 * 用法
 * ----
 *   node scripts/smoke-asar.js [app.asar 路径]
 * 默认路径：<repo>/release/win-unpacked/resources/app.asar
 * 未指定且默认路径不存在时，自动在 .preview/ 下找最近一次打包产物。
 * 退出码：0 = 全通过，1 = 有断言失败，2 = 找不到 asar
 *
 * ⚠ @electron/asar 的两个路径坑（已封装进 read()，勿绕过）
 *   1. listPackage() 返回的路径带**前导反斜杠**（如 \dist\main\index.js）
 *   2. extractFile() 对「前导分隔符 + 正斜杠」的混合形态不认
 *   两者都会把「内容不对」误报成「文件不存在」，白白浪费排查时间。
 *
 * ⚠ 第三个坑：绝不要用 `npx asar extract-file` 读包内文件
 *   该子命令把内容写到「当前工作目录 + 包内路径」——
 *   `asar extract-file app.asar package.json` 会**静默覆盖仓库自己的
 *   package.json**（scripts / devDependencies / keywords 全丢，
 *   而 npm 依旧能跑，直到 `npm run build` 报 Missing script 才暴露；
 *   实测踩过，靠 git 恢复）。读包内文件一律用 asar.extractFile() 取 Buffer。
 */

'use strict';

const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');

// 判据原本住在 scripts/smoke-checks.cjs 一家（本文件顶层就 process.exit()，判据留在原地
// 等于「没有测试能跑它」）。旧层删除后那批内容锚判据（导出面推导、tree-shake 锚）
// 一起失去了输入，于是这里的引入被撤掉：剩下的判据全部内联在本文件里，并继续由
// test/smoke-asar-criteria.test.js 盯着（判据与被测物同文件，才测得到）。
// smoke-checks.cjs 已随之删除：那批判据（导出面推导 / tree-shake 锚 / 陈旧度）
// 的输入全是旧层的文件与旧层产物，判据失去输入就一起下线，留着只是对着
// 不存在的源文件假红。现在判据只有这一家，且由 test/smoke-asar-criteria.test.js
// 按源码形状盯着（判据与被测物同文件，才测得到）。

// ── 断言框架 ────────────────────────────────────────────
const results = [];
function check(name, ok, detail) {
  results.push({ name, ok: !!ok });
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  — ' + detail : ''}`);
}

/** 归一化 asar 内路径：剥前导分隔符 + 统一正斜杠 */
function norm(p) {
  return String(p).replace(/^[\\/]+/, '').replace(/\\/g, '/');
}

/** 定位 asar —— 显式参数 > release/ > .preview 下最新产物 */
function locateAsar() {
  const explicit = process.argv[2];
  if (explicit) return path.resolve(explicit);

  const release = path.join(ROOT, 'release', 'win-unpacked', 'resources', 'app.asar');
  if (fs.existsSync(release)) return release;

  // 退回 .preview/ 下的打包产物。`package-<版本>/`（手工打包）与
  // `release-smoke/`（npm run package:smoke）是同一形态，一律按 app.asar
  // 的 mtime 取最新一份 —— 目录名排序会把 release-smoke 排在版本号前面，不可用。
  const preview = path.join(ROOT, '.preview');
  if (fs.existsSync(preview)) {
    const cands = fs.readdirSync(preview, { withFileTypes: true })
      .filter((e) => e.isDirectory())
      .map((d) => path.join(preview, d.name, 'win-unpacked', 'resources', 'app.asar'))
      .filter((p) => fs.existsSync(p))
      .sort((a, b) => fs.statSync(b).mtimeMs - fs.statSync(a).mtimeMs);
    if (cands.length) return cands[0];
  }
  return release;
}

let asar;
try {
  asar = require('@electron/asar');
} catch (_e) {
  console.error('缺少 @electron/asar —— 该包随 electron-builder 安装，请先 npm install');
  process.exit(2);
}

const ASAR = locateAsar();
if (!fs.existsSync(ASAR)) {
  console.error('找不到 asar:', ASAR);
  console.error('请先 npm run package，或显式传入路径：node scripts/smoke-asar.js <app.asar>');
  process.exit(2);
}

/** 读 asar 内文件（两种路径形态都试，见文件头说明） */
function read(posixRel) {
  const bare = norm(posixRel);
  for (const key of [bare.replace(/\//g, '\\'), bare]) {
    try { return asar.extractFile(ASAR, key).toString('utf8'); } catch (_e) { /* 试下一种 */ }
  }
  return null;
}

/**
 * 读包内二进制文件的原始字节。
 * 必须与 read() 分开：read() 会 toString('utf8')，二进制再转回来已经不是原字节
 * （PNG 里含非法 UTF-8 序列，转一圈会丢信息），做字节比对会永远不相等。
 */
function readBuffer(posixRel) {
  const bare = norm(posixRel);
  for (const key of [bare.replace(/\//g, '\\'), bare]) {
    try { return asar.extractFile(ASAR, key); } catch (_e) { /* 试下一种 */ }
  }
  return null;
}

// ── 开始 ────────────────────────────────────────────────
console.log('asar:', path.relative(ROOT, ASAR), `(${fs.statSync(ASAR).size} B)\n`);

const set = new Set(asar.listPackage(ASAR).map(norm));

// 1) 平台模块齐全 —— 期望清单**从 src 目录读**，不写死。
//    写死清单的话，新增平台时这里永远「通过」，等于没测。
const platformDir = path.join(ROOT, 'src', 'api', 'platforms');
const expectedPlatforms = fs.existsSync(platformDir)
  ? fs.readdirSync(platformDir).filter((f) => f.endsWith('.js') && f !== 'index.js')
  : [];
const missingPlatforms = expectedPlatforms.filter((f) => !set.has(`dist/api/platforms/${f}`));
check(
  `asar 含全部平台模块（src 中共 ${expectedPlatforms.length} 个）`,
  expectedPlatforms.length > 0 && missingPlatforms.length === 0,
  missingPlatforms.length ? '缺: ' + missingPlatforms.join(', ') : `${expectedPlatforms.length} 个`
);

// 主进程 bundle 的 __dirname 是 dist/main。只写 join(__dirname, 'platforms')
// 时，asar 里明明有 dist/api/platforms，启动仍报「无法读取平台目录」。
const bundledMain = read('dist/main/index.js') || '';
const bundledLooksUpApiPlatforms = /["'`]api["'`]\s*,\s*["'`]platforms["'`]/.test(bundledMain);
check(
  '打包后的主进程会到 dist/api/platforms 找音源',
  bundledLooksUpApiPlatforms,
  'dist/main/index.js 里没有 api/platforms 候选路径'
);

// 2) postbuild 的目录清单：这些漏拷会导致运行期 require 失败（且只在打包后复现）
const mustCopy = [
  'dist/api/gateway.js',
  'dist/api/pluginRegistry.js',
  'dist/shared/dto.js',
  'dist/main/downloadQueue.js',
  'dist/main/ipc/search.js',
  'dist/utils/logger.js',
  'dist/utils/rejectionGuard.js',
  'dist/utils/urlGuard.js',
];
const missCopy = mustCopy.filter((p) => !set.has(p));
check('postbuild 拷贝的关键模块齐备', missCopy.length === 0,
  missCopy.length ? '缺: ' + missCopy.join(', ') : `${mustCopy.length} 个`);

// 3) 主进程 bundle 里归口确实被调用（不是只 require 了没接）
const mainJs = read('dist/main/index.js') || '';
check('dist/main/index.js 含 installRejectionGuard 调用',
  /installRejectionGuard/.test(mainJs), `${mainJs.length} B`);

// 4) 渲染层形态：旧层整层删除后只剩新层 dist/renderer（主进程唯一加载的入口）。
//
//    形态判**工作树 dist/**，包成员判 asar —— 两把尺：
//    `npm run verify` 里 npm run build 刚产出 dist/，必然新鲜；而 release/ 里的包
//    可能停在旧版本，用它的 HTML 去判新层形态，报的是「包旧」而不是「层错」。
const NEW_DIR = 'dist/renderer';

/** 读工作树 dist/ 下的文本文件（缺失 → null，失败信息交给调用方） */
function readDist(rel) {
  const p = path.join(ROOT, ...rel.split('/'));
  return fs.existsSync(p) ? fs.readFileSync(p, 'utf8') : null;
}

/** dist/<relDir>/assets 下匹配 re 的文件名（排序后返回） */
function listAssets(relDir, re) {
  const dir = path.join(ROOT, ...relDir.split('/'), 'assets');
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir).filter((f) => re.test(f)).sort();
}

// 4a) 新层：入口挂载点 + 构建出的 JS/CSS 都得在（SFC 编译漏产物时这几条最先红）
const newHtml = readDist(`${NEW_DIR}/index.html`);
check(`${NEW_DIR}/index.html 含挂载点 id="lanyue-app"（新 Vue 层入口）`,
  /id="lanyue-app"/.test(newHtml || ''),
  newHtml === null ? '文件不存在，请先 npm run build（新层构建入口）' : `${newHtml.length} B`);

const newJs = listAssets(NEW_DIR, /^index-.*\.js$/);
const newCss = listAssets(NEW_DIR, /^index-.*\.css$/);
check(`${NEW_DIR}/assets/index-*.js 存在（新层 bundle）`,
  newJs.length > 0, newJs.join(', ') || '未找到，请先 npm run build');
check(`${NEW_DIR}/assets/index-*.css 存在（新层样式）`,
  newCss.length > 0, newCss.join(', ') || '未找到，请先 npm run build');

// 4b) 入口必须打进 asar：新层缺入口 = 主窗口默认加载 404（用户看到白屏）。
//     ⚠ 这里判**包成员**，不因包陈旧而退判 dist —— 它问的是「用户拿到的那份包里有没有」。
const newEntry = `${NEW_DIR}/index.html`;
check(`asar 含渲染层入口 ${newEntry}`,
  set.has(newEntry),
  set.has(newEntry) ? '' : `包内缺 ${NEW_DIR}/** —— 该包早于本次构建/打包配置，请 npm run package 后复跑`);

// 4c) 入口的 JS/CSS bundle 也得在包里：index.html 在而 bundle 不在，页面照样白屏
//     （Vite 产物是 assets/index-<hash>.js / .css）。这两条判**包成员**，
//     不受「包比源码旧」影响 —— 旧包也有 bundle，只是内容可能是旧的。
const newBundleJs = [...set].filter((p) => p.startsWith(`${NEW_DIR}/assets/index-`) && p.endsWith('.js'));
const newBundleCss = [...set].filter((p) => p.startsWith(`${NEW_DIR}/assets/index-`) && p.endsWith('.css'));
check(`asar 含 ${NEW_DIR}/assets/index-*.js（渲染层 bundle）`, newBundleJs.length > 0,
  newBundleJs.length ? newBundleJs.join(', ') : '包内没有渲染层 bundle —— 请 npm run package 后复跑');
check(`asar 含 ${NEW_DIR}/assets/index-*.css（渲染层样式）`, newBundleCss.length > 0,
  newBundleCss.length ? newBundleCss.join(', ') : '包内没有渲染层样式 —— 请 npm run package 后复跑');
// 5) 独立窗口样式：不在 Vite 入口内，靠 postbuild 单拷，最容易漏
check('asar 含 dist/renderer/styles/base.css（独立窗口样式依赖）',
  set.has('dist/renderer/styles/base.css'));

// 6) 版本号 —— package.json 必查；package-lock.json 缺失时**跳过而非失败**。
//
//    为什么 lock 缺失不算错：app-builder-lib 在 fileMatcher 的默认忽略清单里
//    硬编码排除了 package-lock.json（连同 yarn.lock / pnpm-lock.yaml /
//    bun.lock），优先级高于 build/config.cjs 的 files 数组 —— 想打也打不进去。
//    所以「包内版本一致」只能退化为「包内 package.json 版本 = 期望版本」，
//    由 scripts/version-bump.js 在源头保证它与 lock 同步。
//    若将来 builder 允许打入了（或换了打包器），下面自动升级为强断言。
const pkgJson = JSON.parse(read('package.json') || '{}');
const lockRaw = read('package-lock.json');
check('asar 内 package.json 版本非空', !!pkgJson.version, `pkg=${pkgJson.version}`);
if (lockRaw) {
  const lockJson = JSON.parse(lockRaw);
  check('asar 内 package.json / package-lock.json 版本一致',
    pkgJson.version === lockJson.version, `pkg=${pkgJson.version} lock=${lockJson.version}`);
} else {
  console.log('SKIP  asar 内 package-lock.json —— 被 app-builder-lib 强制排除，非缺陷');
}

// 7) 渲染层 bundle 的**内容锚**随旧层一起删掉了 —— 这里把原因写清楚，
//    免得后来人以为「内容校验漏了」。
//
//    以前这一段拿旧层产物（dist 下的回退目录）的 bundle 做内容锚（refreshPlayerState /
//    EQ 桥接 / player-sync 频道），锚的源码在 src/renderer/js/。旧层整层删除后：
//      · 锚串的源码已不存在，内容锚无从推导（导出面推导器没有输入了）；
//      · 新层是 Vue 应用，锚串属于它自己的测试面 —— 由新层单测钉住更合适，
//        在这里硬编码只会随新层改写天天假红。
//    所以这一段只保留「成员存在性」判定（4a/4b/4c 已覆盖入口与 bundle/css 在不在），
//    内容正确性交回新层自己的单测。
// 8) 打进去的图标必须是「当前 assets/ 里的那一份」。
//
//    ⚠️ 为什么不能只检查「asar 里有 icon.png」：
//    图标是 scripts/gen-icon.js 程序化生成的，改了脚本要**重新打包**才会生效。
//    release/ 里的 asar 完全可能还是几天前的旧产物（历史上真发生过），
//    里面躺着的正是带「图片由AI生成」水印的旧图标 —— 而所有测试都照样绿。
//    所以这里比对字节，确保包内图标与工作区图标一致。
const iconSrc = path.join(ROOT, 'assets', 'icon.png');
const iconInAsar = readBuffer('assets/icon.png');
if (fs.existsSync(iconSrc) && iconInAsar) {
  const same = Buffer.compare(fs.readFileSync(iconSrc), iconInAsar) === 0;
  check('asar 内 assets/icon.png 与工作区当前图标一致（防打进去旧图标）',
    same,
    same ? `${iconInAsar.length} B` : `包内 ${iconInAsar.length} B ≠ 工作区 ${fs.statSync(iconSrc).size} B —— 请重新打包`);
} else {
  check('asar 内 assets/icon.png 存在', false, '未找到');
}

// 8b) 包内图标不得含「AI 生成」水印元数据。
//     这是产品缺陷级检查：水印会随安装包发给最终用户。
if (iconInAsar) {
  let watermark = false;
  try {
    // 只扫 tEXt/iTXt/zTXt 文本块，按 UTF-8 解码
    let off = 8;
    while (off < iconInAsar.length - 8) {
      const len = iconInAsar.readUInt32BE(off);
      const type = iconInAsar.slice(off + 4, off + 8).toString('ascii');
      if (type === 'IEND') break;
      if (type === 'tEXt' || type === 'iTXt' || type === 'zTXt') {
        if (/AI\s*生成|AI-generated|图片由/i.test(iconInAsar.slice(off + 8, off + 8 + len).toString('utf8'))) {
          watermark = true;
        }
      }
      off += 12 + len;
    }
  } catch { /* 解析失败交给 check:icons 报 */ }
  check('asar 内图标不含「AI 生成」水印文案', !watermark,
    watermark ? '发现水印，会随安装包发给用户' : '无水印');
}

// 9) 生产依赖树完整性 —— 防「打包机 lockfile 过期 → 传递依赖静默缺失」。
//     真实事故：某台构建机的 asar 里 NeteaseCloudMusicApi 在、它的依赖 axios 不在，
//     安装后主进程启动即 Cannot find module 'axios'，而构建全程无警告。
//     遍历必须按 **package-lock v3 的路径规则**做版本感知解析：
//     同名包可能根装+嵌套各一版（readable-stream v2/v4 就是两回事），
//     只按名字去 node_modules 查图会把 v2 的依赖算到 v4 头上，制造假缺失。
const buildCfg = require(path.join(ROOT, 'build', 'config.cjs'));
const excludedPkgs = new Set((buildCfg.files || [])
  .map((f) => /^!node_modules\/([^/]+)\/\*\*$/.exec(f))
  .filter(Boolean)
  .map((m) => m[1]));

const lockPath = path.join(ROOT, 'package-lock.json');
let lockPkgs = null;
try {
  const lock = JSON.parse(fs.readFileSync(lockPath, 'utf8'));
  if (lock.lockfileVersion >= 2) lockPkgs = lock.packages;
} catch (_e) { /* 无 lock 退化为跳过本项 */ }

if (lockPkgs) {
  /** npm 解析规则：从声明方路径逐级向上找 <ancestor>/node_modules/<name> */
  const resolveDepPath = (fromPkgPath, name) => {
    let prefix = fromPkgPath;
    for (;;) {
      const cand = prefix + '/node_modules/' + name;
      if (lockPkgs[cand]) return cand;
      const cut = prefix.lastIndexOf('/node_modules/');
      if (cut <= 0) break;
      prefix = prefix.slice(0, cut);
    }
    const rootCand = 'node_modules/' + name;
    return lockPkgs[rootCand] ? rootCand : null;
  };
  const pkgNameOf = (p) => {
    const m = /node_modules\/((?:@[^/]+\/)?[^/]+)$/.exec(p);
    return m ? m[1] : p;
  };

  // builder 的 node_modules 收集器会**提升扁平化**（嵌套副本可能落在根），
  // 所以不能按 lock 路径比对，只能按「同名同版本在包内任意层级存在」判定。
  const asarNameVersions = new Map(); // name → Set<version>
  for (const p of set) {
    const m = /(?:^|\/)node_modules\/((?:@[^/]+\/)?[^/]+)\/package\.json$/.exec(p);
    if (!m) continue;
    let ver = '';
    try { ver = JSON.parse(read(p) || '{}').version || ''; } catch (_e) { /* 坏 JSON 视作缺席 */ }
    if (!asarNameVersions.has(m[1])) asarNameVersions.set(m[1], new Set());
    asarNameVersions.get(m[1]).add(ver);
  }

  const walkedPaths = new Set(['']);
  const missingPaths = [];
  const queue = [''];
  while (queue.length) {
    const p = queue.shift();
    const entry = lockPkgs[p];
    if (!p) {
      // 根：只走生产 dependencies（devDependencies 不进包，也不遍历）
      for (const name of Object.keys(entry.dependencies || {})) {
        if (entry.optionalDependencies && entry.optionalDependencies[name]) continue;
        const child = resolveDepPath('', name);
        if (child) queue.push(child);
        else missingPaths.push(`node_modules/${name}(未安装/lock缺失)`);
      }
      continue;
    }
    const name = pkgNameOf(p);
    if (excludedPkgs.has(name)) continue; // 有意剔除，不检查也不下钻
    const versions = asarNameVersions.get(name);
    if (!versions || !versions.has(entry.version)) {
      missingPaths.push(`${name}@${entry.version}（lock: ${p}）`);
    }
    for (const dep of Object.keys(entry.dependencies || {})) {
      if (entry.optionalDependencies && entry.optionalDependencies[dep]) continue; // 平台相关可选依赖，缺失属正常
      const child = resolveDepPath(p, dep);
      if (child && !walkedPaths.has(child)) {
        walkedPaths.add(child);
        queue.push(child);
      } else if (!child && !excludedPkgs.has(dep)) {
        missingPaths.push(`${p} → ${dep}(lock 中无此解析)`);
      }
    }
  }
  check(`生产依赖树 ${walkedPaths.size} 个包按 lock 解析全部在 asar 中（排除项 ${excludedPkgs.size} 个除外）`,
    missingPaths.length === 0,
    missingPaths.length
      ? '缺: ' + [...new Set(missingPaths)].slice(0, 8).join(', ') + (missingPaths.length > 8 ? ` …共${missingPaths.length}项` : '') + ' —— 构建机 lockfile 可能过期，先 npm install 再打包'
      : '无缺失');
} else {
  console.log('SKIP  生产依赖树完整性 —— package-lock.json 不可用');
}

// 10) LGPL-3.0-only 合规：声明随包分发，组件解包出 asar 以便用户替换，许可证文本随包分发。
//     这三个事实任何一个被改没，安装包就会变成不合规的分发（或让用户无法替换）。
//     声明文件由 extraResources 落在 resources/ 下（electron-builder 默认忽略根级 .md 不进 asar），
//     若将来它也进了 asar 就一并认。
const noticeInAsar = read('THIRD-PARTY-NOTICES.md');
const noticeBesideAsarPath = path.join(path.dirname(ASAR), 'THIRD-PARTY-NOTICES.md');
const noticeBesideAsar = fs.existsSync(noticeBesideAsarPath)
  ? fs.readFileSync(noticeBesideAsarPath, 'utf8')
  : null;
const noticeText = noticeInAsar || noticeBesideAsar;
check('打包产物含 THIRD-PARTY-NOTICES.md 且点名 LGPL 组件',
  !!noticeText && /@unblockneteasemusic\/server/.test(noticeText) && /LGPL-3\.0-only/.test(noticeText),
  noticeText ? (noticeInAsar ? 'asar 内' : 'resources/ 下') : '缺少 THIRD-PARTY-NOTICES.md');
const lgplUnpackedDir = path.join(`${ASAR}.unpacked`, 'node_modules', '@unblockneteasemusic', 'server');
check('LGPL 包 @unblockneteasemusic/server 已解包到 app.asar.unpacked（用户可替换）',
  fs.existsSync(path.join(lgplUnpackedDir, 'package.json')),
  lgplUnpackedDir);
check('LGPL 许可证文本（COPYING / COPYING.LESSER）随包分发',
  ['COPYING', 'COPYING.LESSER'].every((f) => fs.existsSync(path.join(lgplUnpackedDir, f))));

// ── 汇总 ────────────────────────────────────────────────
const failed = results.filter((r) => !r.ok);
console.log(`\n${results.length - failed.length}/${results.length} 通过`);
if (failed.length) {
  console.log('\n失败项：');
  for (const f of failed) console.log('  - ' + f.name);
}
process.exit(failed.length ? 1 : 0);
