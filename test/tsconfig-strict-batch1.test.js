/**
 * 防回归守卫：tsconfig.strict-batch1.json 里的文件清单只增不减。
 * 清单里的文件必须在 `npm run typecheck:strict-batch1` 下 0 error，
 * 否则新增文件必须由主理人批准后同步更新本清单与 tsconfig。
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');

const EXPECTED = [
  'src/main/webdavGrants.js',
  'src/shared/**/*.js',
  'src/shared/**/*.mjs',
  'src/utils/dataMigration.js',
  'src/utils/urlGuard.js',
];

test('tsconfig.strict-batch1.json 清单只增不减', () => {
  const raw = JSON.parse(fs.readFileSync('tsconfig.strict-batch1.json', 'utf8'));
  const got = (raw.include || []).slice().sort();
  const want = EXPECTED.slice().sort();
  assert.deepStrictEqual(got, want, '严格批 1 清单意外变动：请同步更新 tsconfig.strict-batch1.json 与本测试');
});

test('tsconfig.strict-batch1.json 开启 strict: true', () => {
  const raw = JSON.parse(fs.readFileSync('tsconfig.strict-batch1.json', 'utf8'));
  assert.strictEqual(raw.compilerOptions.strict, true);
});
