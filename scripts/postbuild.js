const fs = require('fs');
const path = require('path');

// Vite 已把这两个入口打进 dist（index → dist/main，preload → dist/preload）。
// 用源码覆盖 index.js 会丢掉压缩后的入口。
const VITE_OWNED_MAIN_FILES = new Set(['index.js', 'preload.js']);

/**
 * 主进程里要原样进 dist 的条目。
 *
 * 顶层 .js（除 Vite 入口）一向是扫目录得到的。子目录曾经是手工名单
 * （ipc/、后来补上的 mcp/）：模块再拆成目录时名单不会自己跟上，
 * 打包后 `require` 才失败。这里改为与顶层文件同一条规则——src/main
 * 下的每个子目录都拷。
 *
 * @param {string} mainDir src/main 的绝对路径
 * @returns {{name: string, kind: 'dir'|'file'}[]}
 */
function planMainRuntimeCopies(mainDir) {
  let entries = [];
  try {
    entries = fs.readdirSync(mainDir, { withFileTypes: true });
  } catch (_e) {
    return [];
  }
  const planned = [];
  for (const entry of entries) {
    if (entry.isDirectory()) {
      planned.push({ name: entry.name, kind: 'dir' });
    } else if (
      entry.isFile() &&
      entry.name.endsWith('.js') &&
      !VITE_OWNED_MAIN_FILES.has(entry.name)
    ) {
      planned.push({ name: entry.name, kind: 'file' });
    }
  }
  return planned;
}

function copyDir(srcDir, destDir) {
  fs.mkdirSync(destDir, { recursive: true });
  for (const entry of fs.readdirSync(srcDir, { withFileTypes: true })) {
    const srcPath = path.join(srcDir, entry.name);
    const destPath = path.join(destDir, entry.name);
    if (entry.isDirectory()) {
      copyDir(srcPath, destPath);
    } else if (
      entry.name.endsWith('.js') ||
      entry.name.endsWith('.mjs') ||
      entry.name.endsWith('.json')
    ) {
      fs.copyFileSync(srcPath, destPath);
    }
  }
}

/**
 * 把运行时仍要 `require` 的源码拷进 dist。
 * Vite 只产出主进程/preload 入口和渲染层 bundle，其余模块靠这里。
 *
 * @param {{root?: string, dist?: string}} [options]
 *   root 默认仓库根；dist 默认 `<root>/dist`。测试传入临时 dist，避免写工作树。
 */
function runPostbuild(options = {}) {
  const root = options.root || path.resolve(__dirname, '..');
  const src = path.join(root, 'src');
  const dist = options.dist || path.join(root, 'dist');

  const jobs = [
    { from: path.join(src, 'api'), to: path.join(dist, 'api') },
    { from: path.join(src, 'utils'), to: path.join(dist, 'utils') },
    { from: path.join(src, 'shared'), to: path.join(dist, 'shared') },
  ];

  for (const item of planMainRuntimeCopies(path.join(src, 'main'))) {
    jobs.push({
      from: path.join(src, 'main', item.name),
      to: path.join(dist, 'main', item.name),
    });
  }

  for (const { from, to } of jobs) {
    if (fs.existsSync(from)) {
      if (fs.statSync(from).isDirectory()) {
        copyDir(from, to);
      } else {
        fs.mkdirSync(path.dirname(to), { recursive: true });
        fs.copyFileSync(from, to);
      }
      console.log(`  copied: ${path.relative(root, from)} -> ${path.relative(root, to)}`);
    }
  }

  // Copy mini-player.html / desktop-lyric.html (Vite 不处理主进程动态 loadFile 的页面)
  const standalonePages = ['mini-player.html', 'desktop-lyric.html'];
  for (const page of standalonePages) {
    const from = path.join(src, 'renderer', page);
    const to = path.join(dist, 'renderer', page);
    if (fs.existsSync(from)) {
      fs.mkdirSync(path.dirname(to), { recursive: true });
      fs.writeFileSync(to, fs.readFileSync(from, 'utf8'));
      console.log(`  copied: ${path.relative(root, from)} -> ${path.relative(root, to)}`);
    }
  }

  // 二级窗外置脚本（FR-C2）：mini-player.html / desktop-lyric.html 的脚本已从内联
  // 外移到同目录 .js，CSP 收为 script-src 'self'。Vite 同样不处理这两个页面脚本，
  // 由这里原样拷贝；桌面歌词页的微尘/频谱运行时仍在本文件注入（注入点从 html
  // 挪到了 desktop-lyric.js 里，标记位置不变）。
  const standaloneScripts = ['mini-player.js', 'desktop-lyric.js'];
  for (const script of standaloneScripts) {
    const from = path.join(src, 'renderer', script);
    const to = path.join(dist, 'renderer', script);
    if (fs.existsSync(from)) {
      fs.mkdirSync(path.dirname(to), { recursive: true });
      let code = fs.readFileSync(from, 'utf8');
      if (script === 'desktop-lyric.js') {
        code = injectCoverDustRuntime(code, src);
        code = injectSpectrumAtmosphereRuntime(code, src);
      }
      fs.writeFileSync(to, code);
      console.log(`  copied: ${path.relative(root, from)} -> ${path.relative(root, to)}`);
    }
  }

  // 独立窗口（mini-player / desktop-lyric）不在 Vite 入口内，其 <link href="./styles/base.css">
  // 必须让 dist 下真有该文件：主 index.html 的样式会被 Vite 合并成 assets/index-<hash>.css，
  // 独立窗口无法引用那个 hash 名。只复制 base.css（令牌 + 重置 + 通用组件）以保持令牌单源。
  //
  // 为什么源在 src/renderer/windows/styles/：旧渲染层整层删除后，主渲染层不再需要这份
  // 令牌（它有自己的 src/renderer/app/styles/），只有这两个独立窗口页还在用 —— 把它与
  // 主渲染层分开住，语义才准：这份就是「独立窗口页的样式」。
  //
  // ⚠️ **目标路径固定为 dist/renderer/styles/base.css**，不能跟着源路径一起搬：
  // 独立窗口页在 dist 里是 dist/renderer/mini-player.html（主进程按 dist/renderer/... 加载），
  // 页面里的相对引用 ./styles/base.css 指的就是 dist/renderer/styles/base.css；
  // 改了目标路径，独立窗口页就会裸奔（无样式）。
  const sharedCss = path.join(src, 'renderer', 'windows', 'styles', 'base.css');
  const sharedCssDest = path.join(dist, 'renderer', 'styles', 'base.css');
  if (fs.existsSync(sharedCss)) {
    fs.mkdirSync(path.dirname(sharedCssDest), { recursive: true });
    fs.copyFileSync(sharedCss, sharedCssDest);
    console.log(
      `  copied: ${path.relative(root, sharedCss)} -> ${path.relative(root, sharedCssDest)}`
    );
  }

  console.log('[postbuild] done');
}

/**
 * 把入口模块连同它 import 的相对模块摊平成一段普通脚本：
 * 去掉 export 关键字与 import 语句，被 import 的模块排在前面。
 * 桌面页里微尘与频谱共用 frameLoop / num / canvas2d，摊平后各自装进自己的
 * IIFE，互不串味，也不让 file:// 去加载模块。
 * @param {string} entry 入口模块绝对路径
 * @param {Set<string>} [seen] 已摊平过的模块，避免同一份塞两遍
 * @returns {string}
 */
function flattenModule(entry, seen) {
  const visited = seen || new Set();
  if (visited.has(entry)) return '';
  visited.add(entry);
  const raw = fs.readFileSync(entry, 'utf8');
  const importRe = /^import\s+[^;]*?from\s+['"](\.[^'"]+)['"];?\s*$/gm;
  /** @type {string[]} */
  const deps = [];
  let m;
  while ((m = importRe.exec(raw))) {
    deps.push(path.resolve(path.dirname(entry), m[1]));
  }
  const body = raw
    .replace(importRe, '')
    .replace(/^export\s+\{[^}]*\}\s+from\s+['"][^'"]+['"];?\s*$/gm, '')
    .replace(/^export\s+/gm, '');
  const parts = deps.map((dep) => flattenModule(dep, visited));
  parts.push(body);
  return parts.filter(Boolean).join('\n');
}

/**
 * 桌面歌词页不走 Vite。把封面微尘收成一段普通脚本塞进同一页，
 * 不另开窗口，也不让 file:// 去加载模块。
 * @param {string} html
 * @param {string} srcRoot src 目录
 * @returns {string}
 */
function injectCoverDustRuntime(html, srcRoot) {
  const marker = '/*__COVER_DUST_RUNTIME__*/';
  if (!html.includes(marker)) return html;
  const dustFrom = path.join(srcRoot, 'renderer', 'app', 'core', 'coverParticles.js');
  if (!fs.existsSync(dustFrom)) return html;
  const body = flattenModule(dustFrom);
  const runtime = [
    '(function () {',
    body,
    '  window.__coverDustApi = {',
    '    mountDesktopCoverDust: mountDesktopCoverDust,',
    '    coverDustPlan: coverDustPlan,',
    '    readDesktopCoverDust: readDesktopCoverDust',
    '  };',
    '})();',
  ].join('\n');
  return html.replace(marker, () => runtime);
}

/**
 * 舞台频谱跟微尘一样收进桌面歌词页，不另开窗口。
 * @param {string} html
 * @param {string} srcRoot src 目录
 * @returns {string}
 */
function injectSpectrumAtmosphereRuntime(html, srcRoot) {
  const marker = '/*__SPECTRUM_ATMOSPHERE_RUNTIME__*/';
  if (!html.includes(marker)) return html;
  const from = path.join(srcRoot, 'renderer', 'app', 'core', 'spectrumAtmosphere.js');
  if (!fs.existsSync(from)) return html;
  const body = flattenModule(from);
  const runtime = [
    '(function () {',
    body,
    '  window.__spectrumAtmosphereApi = {',
    '    mountDesktopSpectrum: mountDesktopSpectrum,',
    '    spectrumAtmospherePlan: spectrumAtmospherePlan,',
    '    foldSpectrumFrame: foldSpectrumFrame',
    '  };',
    '})();',
  ].join('\n');
  return html.replace(marker, () => runtime);
}

module.exports = {
  flattenModule,
  planMainRuntimeCopies,
  runPostbuild,
  injectCoverDustRuntime,
  injectSpectrumAtmosphereRuntime,
};

// 被测试 require 时不写 dist；只有 `node scripts/postbuild.js` 才执行。
if (require.main === module) runPostbuild();
