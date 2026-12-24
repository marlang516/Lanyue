'use strict';

/**
 * 发版产物哈希核验与 SHA256SUMS 生成（FR-C1）
 *
 * 解决两件事：
 *   1. electron-updater 依赖 latest.yml 里的 sha512（base64）——此前只印在发布提示里让人肉核对，
 *      本脚本把它变成流水线硬闸：latest.yml 声明的 path / sha512 / size 与实际安装包逐字节核对；
 *   2. 生成标准 sha256sum 兼容的 SHA256SUMS.txt（`<hex>  <文件名>`，两空格分隔），
 *      供下载页与 Linux/macOS/Git Bash `sha256sum -c SHA256SUMS.txt` 直接核验。
 *
 * 设计铁律：
 *   - 零第三方依赖（仅 node:crypto / fs / path），纯函数导出供 node:test 离线单测；
 *   - latest.yml 的 path 拒绝越界（防目录穿越把外部文件算进清单）；
 *   - 核验不通过时**绝不写出 SHA256SUMS.txt**（fail-closed，不留半截清单误导发布人）。
 */

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

function stripYamlScalar(raw) {
  // 先去行尾注释（sha512 base64 不含 #，path/size 亦同），再去成对引号
  const s = String(raw || '').replace(/\s+#.*$/, '').trim();
  if ((s.startsWith("'") && s.endsWith("'")) || (s.startsWith('"') && s.endsWith('"'))) {
    return s.slice(1, -1);
  }
  return s;
}

/**
 * 解析 electron-builder 生成的 latest.yml 顶层字段（version / path / sha512 / size）。
 * 只看行首无缩进的键，避免误取 files: 列表项里的同名键。
 * @param {string} text
 */
function parseLatestYml(text) {
  const out = {};
  for (const line of String(text || '').split(/\r?\n/)) {
    const m = /^(version|path|sha512|size):\s*(.+)$/.exec(line);
    if (m) out[m[1]] = stripYamlScalar(m[2]);
  }
  return out;
}

function sha512Base64(buf) {
  return crypto.createHash('sha512').update(buf).digest('base64');
}

function sha256Hex(buf) {
  return crypto.createHash('sha256').update(buf).digest('hex');
}

/**
 * 核验目录内安装包与 latest.yml 的一致性，并计算 SHA256SUMS 文本。
 * 纯函数（只读盘，不写盘），便于测试与复核。
 *
 * @param {string} dir 产物目录
 * @param {string} [ymlName] 更新元数据文件名（默认 latest.yml）
 * @returns {{ok: boolean, errors: string[], targetFile?: string, sha256Sums: string, hashedFiles: string[]}}
 */
function verifyReleaseDir(dir, ymlName = 'latest.yml') {
  const errors = [];
  const rootAbs = path.resolve(dir);
  const ymlPath = path.join(rootAbs, ymlName);

  if (!fs.existsSync(ymlPath)) {
    return { ok: false, errors: [`缺少 ${ymlName}`], sha256Sums: '', hashedFiles: [] };
  }
  const meta = parseLatestYml(fs.readFileSync(ymlPath, 'utf8'));
  if (!meta.path) errors.push(`${ymlName} 缺少顶层 path 字段`);
  if (!meta.sha512) errors.push(`${ymlName} 缺少顶层 sha512 字段`);

  let targetAbs = '';
  if (meta.path && meta.sha512) {
    targetAbs = path.resolve(rootAbs, meta.path);
    const rel = path.relative(rootAbs, targetAbs);
    if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) {
      errors.push(`${ymlName} 的 path 越出产物目录（疑似目录穿越）：${meta.path}`);
    } else if (!fs.existsSync(targetAbs)) {
      errors.push(`${ymlName} 指向的安装包不存在：${meta.path}`);
    } else {
      const buf = fs.readFileSync(targetAbs);
      const actualSha512 = sha512Base64(buf);
      if (actualSha512 !== meta.sha512) {
        errors.push(`${meta.path} 的 sha512 与 ${ymlName} 不一致（构建产物可能被污染或被改过）`);
      }
      if (meta.size !== undefined && meta.size !== '') {
        const declared = Number(meta.size);
        if (!Number.isInteger(declared) || declared < 0 || declared !== buf.length) {
          errors.push(`${meta.path} 大小 ${buf.length} 字节与 ${ymlName} 声明的 size=${meta.size} 不一致`);
        }
      }
    }
  }

  // 只挑当前目录下的安装包 / 元数据 / blockmap，按文件名排序保证输出可复现
  const names = fs.readdirSync(rootAbs, { withFileTypes: true })
    .filter((e) => e.isFile())
    .map((e) => e.name)
    .filter((n) => /\.(exe|blockmap)$/i.test(n) || n === ymlName)
    .sort();
  const lines = names.map((n) => `${sha256Hex(fs.readFileSync(path.join(rootAbs, n)))}  ${n}`);
  const sha256Sums = lines.length ? lines.join('\n') + '\n' : '';

  return { ok: errors.length === 0, errors, targetFile: targetAbs, sha256Sums, hashedFiles: names };
}

/**
 * CLI 主逻辑（导出供单测断言退出码与文件副作用）。
 * @param {string[]} argv 形如 ['--dir', 'release']
 */
function runCli(argv = process.argv.slice(2)) {
  const idx = argv.indexOf('--dir');
  const dir = idx >= 0 && argv[idx + 1] ? argv[idx + 1] : 'release';
  const r = verifyReleaseDir(dir);
  if (!r.ok) {
    console.error('✗ 发版产物核验失败，未写出 SHA256SUMS.txt：');
    for (const e of r.errors) console.error('  - ' + e);
    return 1;
  }
  const outFile = path.join(path.resolve(dir), 'SHA256SUMS.txt');
  fs.writeFileSync(outFile, r.sha256Sums, 'utf8');
  console.log(`✓ latest.yml sha512/size 与实际安装包一致；SHA256SUMS.txt 已生成（${r.hashedFiles.length} 个文件）：${outFile}`);
  return 0;
}

module.exports = { parseLatestYml, sha512Base64, sha256Hex, verifyReleaseDir, runCli };

if (require.main === module) process.exit(runCli());
