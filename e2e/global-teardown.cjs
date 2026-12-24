'use strict';

const fs = require('node:fs');
const path = require('node:path');

module.exports = async function globalTeardown() {
  const tmpMain = path.join(__dirname, '..', '.lanyue-e2e-main.cjs');
  try { fs.unlinkSync(tmpMain); } catch (_e) { /* 不存在或已清理 */ }
};
