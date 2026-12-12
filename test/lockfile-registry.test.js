import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

/**
 * lockfile 的完整性信任根（M-4）。
 *
 * `integrity` 是对 registry 返回的 tarball 算的哈希：如果 lock 里一半条目的
 * `resolved` 指向第三方镜像，镜像在生成 lock 时返回被投毒的包，恶意内容会连同
 * 它自己的 sha512 一起被冻结 —— 此后每次 `npm ci` 都「校验通过」地安装它。
 * 因此仓库必须把来源钉在官方 registry：.npmrc 一处声明，lock 全量对齐。
 */
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const lock = JSON.parse(fs.readFileSync(path.join(ROOT, 'package-lock.json'), 'utf8'));

test('.npmrc 把 registry 钉在官方源', () => {
  const npmrc = fs.readFileSync(path.join(ROOT, '.npmrc'), 'utf8');
  assert.match(npmrc, /^registry=https:\/\/registry\.npmjs\.org\/$/m,
    '.npmrc 必须显式声明官方 registry（否则开发者机器默认镜像会把 lock 写成镜像地址）');
});

test('package-lock 里所有 resolved 都指向官方 registry', () => {
  const hosts = new Map();
  for (const [entryPath, entry] of Object.entries(lock.packages || {})) {
    if (!entry || !entry.resolved) continue;
    let host = '';
    try { host = new URL(entry.resolved).host; } catch (_e) { host = '(非 URL)'; }
    hosts.set(host, (hosts.get(host) || 0) + 1);
    assert.equal(host, 'registry.npmjs.org',
      `${entryPath || '(root)'} 的 resolved 指向 ${host}：integrity 的信任根不能落在第三方镜像`);
  }
  assert.ok((hosts.get('registry.npmjs.org') || 0) > 0, 'lock 里应当存在带 resolved 的依赖');
});

test('lock 仍是 lockfileVersion 3（与 CI 的 npm 版本口径一致）', () => {
  assert.equal(lock.lockfileVersion, 3);
});