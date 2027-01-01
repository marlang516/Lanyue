'use strict';

/**
 * 发布信任链与供应链工作流守卫（FR-C1 / FR-C2）
 *
 * 钉住最容易被后续编辑悄悄改坏的安全不变量：
 *   - release.yml 的 OIDC / attestations 权限只在 build job 声明（不污染顶层与 draft-release）；
 *   - verify-release-assets 在 upload-artifact 之前执行，SHA256SUMS.txt 进上传清单与草稿 Release；
 *   - codeql.yml 所有第三方 action 钉完整 40 位 commit SHA；
 *   - ci.yml / release.yml 保留带豁免区间模型的 audit:deps 审计闸。
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const readWf = (name) => fs.readFileSync(path.join(ROOT, '.github', 'workflows', name), 'utf8');

function topPermissionsEntries(yml) {
  const lines = yml.split(/\r?\n/);
  const start = lines.findIndex((l) => l === 'permissions:');
  assert.ok(start >= 0, '缺少顶层 permissions 块');
  const out = [];
  for (let i = start + 1; i < lines.length; i++) {
    const l = lines[i];
    if (l.trim() === '' || /^\s*#/.test(l)) continue;
    if (!/^\s+/.test(l)) break; // 顶层新键（不缩进）即结束
    out.push(l.trim());
  }
  return out;
}

test('release.yml：来源证明与 latest.yml sha512 硬闸接入正确，OIDC 权限严格收敛在 build job', () => {
  const yml = readWf('release.yml');

  assert.deepEqual(topPermissionsEntries(yml), ['contents: read'], '顶层 permissions 必须只有 contents: read');
  assert.equal((yml.match(/^\s+attestations:\s*write\s*$/gm) || []).length, 1, 'attestations: write 只允许出现一次（build job）');
  assert.equal((yml.match(/^\s+id-token:\s*write\s*$/gm) || []).length, 1, 'id-token: write 只允许出现一次（build job）');

  // 定位 build job 段，确认权限确实在 build 段内而不是误加到了 draft-release
  const buildIdx = yml.indexOf('  build:\n    name: Build Windows artifacts');
  const draftIdx = yml.indexOf('  draft-release:\n');
  assert.ok(buildIdx > 0 && draftIdx > buildIdx, 'build / draft-release job 结构变化，请人工核对权限落点');
  const buildSeg = yml.slice(buildIdx, draftIdx);
  assert.match(buildSeg, /attestations:\s*write/);
  assert.match(buildSeg, /contents:\s*read/);

  const verifyIdx = buildSeg.indexOf('node scripts/verify-release-assets.cjs --dir release');
  const uploadIdx = buildSeg.indexOf('actions/upload-artifact@');
  const attestIdx = buildSeg.indexOf('actions/attest-build-provenance@');
  assert.ok(verifyIdx > 0 && uploadIdx > verifyIdx, 'verify-release-assets 必须在 upload-artifact 之前运行');
  assert.ok(attestIdx > verifyIdx, '来源证明应在 latest.yml sha512 核验通过后执行');
  assert.match(buildSeg, /release\/SHA256SUMS\.txt/, 'SHA256SUMS.txt 必须进 upload-artifact 上传清单');
  assert.match(yml, /files:\s*assets\/\*/, 'draft-release 上传整个 assets 目录（含 SHA256SUMS.txt）');
  assert.ok(yml.includes('gh attestation verify'), 'Release notes 必须给出 gh attestation verify 核验指引');
});

test('release.yml / codeql.yml / nightly.yml 所有 uses 步骤均钉完整 40 位 commit SHA', () => {
  for (const name of ['release.yml', 'codeql.yml', 'nightly.yml']) {
    const yml = readWf(name);
    const usesLines = yml.split(/\r?\n/).filter((l) => /^\s*(?:-\s+)?uses:\s*/.test(l));
    assert.ok(usesLines.length > 0, `${name} 应有至少一个 uses 步骤`);
    for (const line of usesLines) {
      // 同仓 composite action 以相对路径引用，不存在可钉的 commit SHA
      if (/^\s*(?:-\s+)?uses:\s*\.\//.test(line)) continue;
      assert.match(line, /^\s*(?:-\s+)?uses:\s*[^@\s]+@[0-9a-f]{40}(?:\s+#.*)?$/,
        `${name} 存在未钉完整 commit SHA 的 action 引用：${line.trim()}`);
    }
  }
});

test('codeql.yml：解释型免构建扫描，最小权限与周期巡检', () => {
  const yml = readWf('codeql.yml');
  assert.match(yml, /language:\s*\['javascript-typescript'\]/);
  assert.match(yml, /build-mode:\s*none/);
  assert.match(yml, /cron:/, '保留每周定期扫描');
  assert.deepEqual(topPermissionsEntries(yml), ['contents: read'], 'security-events: write 不得放顶层');
});

test('本仓 PR/push 继续走带豁免区间复核的 audit:deps 依赖审计（比不支持豁免的 dependency-review 更贴合本仓策略）', () => {
  const ci = fs.readFileSync(path.join(ROOT, '.github', 'workflows', 'ci.yml'), 'utf8');
  const rel = readWf('release.yml');
  const action = fs.readFileSync(path.join(ROOT, '.github', 'actions', 'quality-checks', 'action.yml'), 'utf8');
  assert.match(ci, /uses:\s*\.\/\.github\/actions\/quality-checks/, 'ci.yml 必须调用共享质量闸门');
  assert.match(rel, /uses:\s*\.\/\.github\/actions\/quality-checks/, 'release.yml 必须调用共享质量闸门');
  assert.match(action, /npm run audit:deps/, 'quality-checks action 必须保留 audit:deps 依赖审计');
  const gate = fs.readFileSync(path.join(ROOT, 'scripts', 'audit-gate.cjs'), 'utf8');
  assert.match(gate, /audit-allowlist\.json/, 'audit-gate 必须读取豁免清单按精确区间复核');
  assert.match(gate, /unreachable|exempt/, 'audit-gate 必须区分豁免与未豁免项');
});
