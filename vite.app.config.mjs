import { defineConfig } from 'vite';
import electron from 'vite-plugin-electron';
import vue from '@vitejs/plugin-vue';
import path from 'node:path';
import { execSync } from 'node:child_process';
import { readFileSync } from 'node:fs';

// 全仓唯一的构建入口配置（2026-12-04 起；旧渲染层整层删除后收敛到一处）：
//   · 渲染层：src/renderer/app      → dist/renderer（主进程默认加载的唯一入口）
//   · 主进程：src/main/index.js      → dist/main
//   · preload：src/main/preload*.js  → dist/preload
//
// 为什么主进程/preload 的构建也搬到这里：它们原先寄生在旧层配置 vite.config.mjs 里
// （那文件 root 是 src/renderer，用 vite-plugin-electron 顺带把 electron 入口也编了）。
// 旧层删除后若不把 electron 入口一起搬过来，`vite build --config vite.app.config.mjs`
// 只剩渲染层产物，dist/main/index.js 会缺失 —— 而 package.json 的 main 正是它，
// 打出来的包启动即失败。postbuild 也补不上：index.js/preload.js 由 Vite 产出，
// postbuild 刻意不拿源码覆盖它们（见 scripts/postbuild.js 的 VITE_OWNED_MAIN_FILES）。
//
// 渲染层不碰 Node（只消费 preload 注入的 window.musicAPI），
// 所以这里不需要 vite-plugin-electron-renderer（旧层用它把 Node 内置模块按 CJS 外部化）。
// 该依赖暂留在 package.json 未删（删它要同步 package-lock.json，另行处理）。
const projectRoot = process.cwd();

// npm_lifecycle_event 由 npm 注入「当前跑的是哪个脚本」，用来区分两条开发命令：
//   npm run dev     → 完整开发模式：起 dev server + 拉起 Electron（CONTRIBUTING 口径）
//   npm run dev:app → 只在浏览器里预览新层，**不编主进程、不拉起 Electron**
//                     （见 docs/superpowers/plans/2026-11-07-frontend-rebuild.md 的
//                      「开发预览（浏览器，无 Electron）」）
// 两条命令现在都指向本文件，只能靠这个变量区分 —— 否则 dev:app 会多弹一个 Electron 窗口，
// 而它的用途恰恰是「不装 Electron 也能调新层」。
const isBrowserPreview = process.env.npm_lifecycle_event === 'dev:app';

// FR-E2：sourcemap 只在显式请求时产出（发版流水线置 LANYUE_SOURCEMAP=1）。
// 默认关闭：日常构建/PR 产物不含源码映射，避免误打进 asar 或公开分发。
// 产出的 .map 由 scripts/collect-sourcemaps.cjs 从 dist 移到 .artifacts/sourcemaps，
// 只作为 CI 私有 artifact 保留 30 天，不随 Release 资产发布。
const buildSourcemap = process.env.LANYUE_SOURCEMAP === '1';

// 读取版本号 + git commit hash（不依赖外部 node/git 命令，避免环境差异）。
// 注入成渲染层全局，供「关于」类界面显示版本与提交号。
const pkg = JSON.parse(readFileSync(path.join(projectRoot, 'package.json'), 'utf-8'));
const pkgVersion = pkg.version || '1.0.0';
let gitCommit = '';
try {
  gitCommit = execSync('git rev-parse --short HEAD', { cwd: projectRoot, encoding: 'utf8' }).trim();
} catch (_e) {
  gitCommit = '';
}

/**
 * 开发模式下的 Electron 启动回调。
 *
 * cwd 必须是仓库根：electron . 会在 cwd 下找 package.json。插件默认用
 * server.config.root（= src/renderer/app），那里没有 package.json ——
 * 用默认 cwd 的话 Electron 起不来（旧层配置的 dev 就是这么坏的）。
 */
function startElectron(args) {
  // 已经跑起来了 → 这次是入口的 watch 重建，交给 reload 热更新窗口，
  // 不能再拉起第二个实例（两个实例会抢 userData 锁）。
  if (process.electronApp) {
    args.reload();
    return;
  }
  args.startup(['.', '--no-sandbox'], { cwd: projectRoot });
}

// 主进程与两个 preload 入口。
// ⚠️ music-metadata 自 11.x 起为 ESM-only：保持 external、运行时由
// Electron 的 Node（≥22.12 的 require(esm)）按 module-sync 条件加载，
// 而不是让 rollup 把整棵 ESM 依赖树（file-type/strtok3/token-types）
// 塞进 CJS 主进程 bundle —— 后者既膨胀产物又容易在 import.meta 上翻车。
const ELECTRON_ENTRIES = [
  {
    entry: path.resolve(projectRoot, 'src/main/index.js'),
    onstart: startElectron,
    vite: {
      build: {
        sourcemap: buildSourcemap,
        outDir: path.resolve(projectRoot, 'dist/main'),
        rollupOptions: {
          external: ['electron', '@neteasecloudmusicapienhanced/api', 'qq-music-api', 'music-metadata'],
        },
      },
    },
  },
  {
    entry: path.resolve(projectRoot, 'src/main/preload.js'),
    onstart: startElectron,
    vite: {
      build: {
        sourcemap: buildSourcemap,
        outDir: path.resolve(projectRoot, 'dist/preload'),
        rollupOptions: {
          external: ['electron'],
        },
      },
    },
  },
  {
    entry: path.resolve(projectRoot, 'src/main/preload-secondary.js'),
    onstart: startElectron,
    vite: {
      build: {
        sourcemap: buildSourcemap,
        outDir: path.resolve(projectRoot, 'dist/preload'),
        rollupOptions: {
          external: ['electron'],
        },
      },
    },
  },
];

export default defineConfig({
  define: {
    'window.__APP_VERSION__': JSON.stringify(pkgVersion),
    'window.__APP_COMMIT__': JSON.stringify(gitCommit),
  },
  // dev:app 走浏览器预览，不挂 electron 插件 —— 挂了就会触发它的启动逻辑。
  plugins: [
    ...(isBrowserPreview ? [] : electron(ELECTRON_ENTRIES)),
    vue(),
  ],
  root: path.resolve(projectRoot, 'src/renderer/app'),
  base: './',
  build: {
    outDir: path.resolve(projectRoot, 'dist/renderer'),
    emptyOutDir: true,
    sourcemap: buildSourcemap,
  },
  resolve: {
    alias: {
      '#app': path.resolve(projectRoot, 'src/renderer/app'),
      '@': path.resolve(projectRoot, 'src'),
    },
  },
  server: { port: 5181, strictPort: true },
});
