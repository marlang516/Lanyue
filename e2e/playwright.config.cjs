'use strict';

const path = require('node:path');

/**
 * Playwright Electron E2E 配置（全程本地 Mock / 本地文件，不依赖公网音源）
 *
 * 纪律：
 * - 串行单 worker：避免多实例争用全局快捷键 / 单实例锁造成伪失败；
 * - 隔离 userData：每个用例独立临时 --user-data-dir，绝不读写开发者真实配置；
 * - 失败保留 trace / 截图（Playwright 输出至 .preview/e2e-artifacts，已 gitignore）。
 */
module.exports = {
  testDir: __dirname,
  testMatch: '**/*.spec.cjs',
  timeout: 90_000,
  expect: { timeout: 15_000 },
  workers: 1,
  fullyParallel: false,
  retries: 0,
  forbidOnly: !!process.env.CI,
  reporter: [['list']],
  outputDir: path.join(__dirname, '..', '.preview', 'e2e-artifacts'),
  globalTeardown: path.join(__dirname, 'global-teardown.cjs'),
};
