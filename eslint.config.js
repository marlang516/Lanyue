const js = require('@eslint/js');
const globals = require('globals');
const tseslint = require('typescript-eslint');
const pluginVue = require('eslint-plugin-vue');

// 分层：
//   · 核心规则（js recommended）：全仓 .js
//   · TS 规则（typescript-eslint recommended）：.ts / .tsx（含 .vue 的 <script lang="ts">）
//   · Vue 规则（flat/essential）：.vue
// 渲染层 .js 内核（coverParticles / lyricMotion / spectrumAtmosphere）与 .vue 同属浏览器环境。
module.exports = [
  {
    // 构建 / 打包产物不是源码，别让 `eslint .` 扫进去
    ignores: ['dist/**', 'release/**', '.preview/**', 'node_modules/**'],
  },
  js.configs.recommended,
  // typescript-eslint 的规则只该落在 TS 文件上：主进程 / 平台 / 工具层是 CommonJS 的 .js，
  // 若把 TS 规则全局铺开会把 `require()` 判成 no-require-imports（实测 2000+ 误报）。
  ...tseslint.configs.recommended.map((c) => ({
    ...c,
    files: ['**/*.ts', '**/*.tsx', '**/*.mts', '**/*.cts'],
  })),
  ...pluginVue.configs['flat/essential'],
  {
    languageOptions: {
      ecmaVersion: 2022,
      sourceType: 'module',
      globals: {
        ...globals.node,
      },
    },
    rules: {
      'no-unused-vars': ['warn', { argsIgnorePattern: '^_', caughtErrors: 'none' }],
      'no-var': 'error',
      'prefer-const': 'warn',
      'no-console': 'off',
      'no-prototype-builtins': 'off',
    },
  },
  {
    // 主进程即 UI 线程：业务日志一律走 src/utils/logger.js（分级 / 脱敏 / 落盘）。
    // 裸 console.log 绕过脱敏与落盘 —— 这条规则把 CONTRIBUTING 里的一句话约定变成 lint。
    files: ['src/main/**/*.js', 'src/utils/**/*.js', 'src/api/**/*.js'],
    ignores: ['src/utils/logger.js'],
    rules: {
      'no-console': ['error', { allow: ['warn', 'error'] }],
    },
  },
  {
    files: ['test/**/*.js'],
    languageOptions: {
      globals: {
        ...globals.node,
      },
    },
  },
  {
    // TS 版 no-unused-vars 与全局块同口径：下划线前缀 = 有意不用（`catch (_e)` / 占位参数）。
    // 必须落在注册了 @typescript-eslint 插件的同一配置对象里，故单独成块。
    files: ['**/*.ts', '**/*.tsx', '**/*.mts', '**/*.cts'],
    rules: {
      '@typescript-eslint/no-unused-vars': ['warn', {
        argsIgnorePattern: '^_',
        varsIgnorePattern: '^_',
        caughtErrorsIgnorePattern: '^_',
      }],
    },
  },
  {
    // 渲染层（浏览器环境）：现存 .js 内核 + 全部 .vue
    files: ['src/renderer/**/*.js', 'src/renderer/**/*.vue'],
    languageOptions: {
      globals: {
        ...globals.browser,
      },
    },
  },
  {
    // Vue SFC：模板由 vue-eslint-parser 解析，<script lang="ts"> 交给 TS parser
    files: ['**/*.vue'],
    languageOptions: {
      parserOptions: {
        parser: tseslint.parser,
        extraFileExtensions: ['.vue'],
      },
    },
    rules: {
      // 组件按用途命名（Icon / TopBar / DialogHost），不强制多词
      'vue/multi-word-component-names': 'off',
    },
  },
];
