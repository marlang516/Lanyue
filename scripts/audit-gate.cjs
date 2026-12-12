#!/usr/bin/env node
/**
 * npm audit 门禁 —— 豁免必须可复核，剩余高危仍然阻断
 *
 * 为什么不直接用 `npm audit --audit-level=high`
 * ------------------------------------------------
 * 那条命令只看「lock 里有没有漏洞」，不问「这份代码会不会真的被执行」。于是两种
 * 情况都算失败，而它们的处理方式完全相反：
 *   · 不可达且已排除出包（jade 依赖链）—— 产物里根本没有这份代码，升级它没有
 *     任何收益，只会把发版永久堵死；
 *   · 上游锁死（qq-music-api / unblockmusic-utils 内置的 express 4.16.4 等）——
 *     漏洞版本只存在于从不加载的 server 分支，跨大版本升级会破坏上游行为，
 *     只能等上游（换装 enhanced fork 后仍如此，见 ADR-20261017-01 方案 C）。
 *
 * 所以这里改成：读 scripts/audit-allowlist.json 的显式豁免（每条带理由与核查
 * 日期），过滤后**剩余的 high/critical 仍然退出码 1**。
 *
 * 三条纪律
 * --------
 * 1. 豁免项必须写理由。理由为空或缺字段 ⇒ 本脚本直接失败，不放行。豁免是判断，
 *    不是黑名单；没有理由的豁免等于悄悄关掉了这道门。
 * 2. `unreachable_*` 两组的依据是 scripts/check-dead-deps.cjs 的可达性判据
 *    （运行时插桩 ∪ 源码静态引用）。任何人把这些包加回运行路径，本脚本不报警，
 *    但 check:dead-deps 会红 —— 两条闸是配套的。
 * 3. `upstream_locked_server_never_launched` 组（express/body-parser/
 *    path-to-regexp）的「HTTP 监听分支从未执行」这一句理由，由
 *    scripts/audit-attack-surface.cjs 的四条判据**每次机器复核**：分组包若
 *    被直接消费、被打包排除、消费面扩散或出现新的 createServer/listen，
 *    那条检查必红 —— 豁免理由不再停留在上次的分析结论上。
 * 4. 本脚本不吞掉 npm audit 的原始输出：豁免了什么、剩了什么，都打印出来。
 * 5. 豁免**绑定到 advisory 区间**（allowlist 的 ranges）：只有当前 audit 报出的
 *    `range` 与登记值逐字相等才放行。只按包名匹配等于把「这个包未来任意版本、
 *    任意新 advisory」预先放行 —— 上游发个新 CVE，门禁照样绿。区间一变就要求
 *    人工重新评估；这是 fail-closed 的方向，宁可多打扰一次。
 * 6. 拿不到 audit 数据 ≠ 没有漏洞：`AUDIT_UNVERIFIED`（退出码 2）与「通过」（0）、
 *    「有未豁免高危」（1）必须区分。CI 可以把 2 降级为告警，发版不允许。
 *
 * 用法：node scripts/audit-gate.cjs
 * 退出码：0 = 通过；1 = 有未豁免的 high/critical，或豁免清单本身不合规；
 *         2 = npm audit 数据不可用（网络/registry 故障或返回残缺 JSON）
 */
'use strict';

const { execSync } = require('child_process');
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const ALLOWLIST = path.join(ROOT, 'scripts', 'audit-allowlist.json');
// Windows 上 npm 是 npm.cmd（批处理文件），不能被 spawnSync 直接 CreateProcess
// （EINVAL），必须经由 shell；命令本身是固定字面量，不含任何外部输入。
const NPM = process.platform === 'win32' ? 'npm.cmd' : 'npm';
const LEVELS = ['critical', 'high'];

/** npm 在部分平台上会给 JSON 输出加 BOM，直接 JSON.parse 会炸 */
function parseAuditJson(text) {
  return JSON.parse(String(text).replace(/^\uFEFF+/, ''));
}

/**
 * 解析并校验豁免清单
 *
 * @param {object} [overrideRaw] 直接给清单内容（测试用）。不给则读磁盘。
 * @returns {{exempt:Map<string,{group:string,range:string}>, problems:string[]}}
 */
function loadAllowlist(overrideRaw) {
  let raw = overrideRaw;
  if (!raw) {
    if (!fs.existsSync(ALLOWLIST)) {
      console.error('缺少 scripts/audit-allowlist.json —— 豁免必须显式登记，不接受「先放过再说」');
      process.exit(1);
    }
    try { raw = JSON.parse(fs.readFileSync(ALLOWLIST, 'utf8')); }
    catch (e) { console.error('audit-allowlist.json 解析失败：', e.message); process.exit(1); }
  }

  const exempt = new Map();      // pkg -> { group, range }
  const problems = [];
  for (const [group, entry] of Object.entries(raw)) {
    if (group.startsWith('_')) continue;
    if (!Array.isArray(entry.packages)) { problems.push(`${group} 缺 packages 数组`); continue; }
    if (typeof entry._why !== 'string' || entry._why.trim().length < 20) {
      problems.push(`${group} 的 _why 缺失或过短 —— 豁免必须写清理由`);
    }
    if (typeof entry._verified !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(entry._verified)) {
      problems.push(`${group} 缺 _verified 日期（YYYY-MM-DD）—— 豁免需要知道何时核查过`);
    }
    // 豁免必须到期复核：只写「何时查过」而不过期，等于永久放行（m-12）。
    if (typeof entry._expires !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(entry._expires)) {
      problems.push(`${group} 缺 _expires 日期（YYYY-MM-DD）—— 豁免必须到期复核`);
    } else if (Date.parse(entry._expires + 'T23:59:59Z') < Date.now()) {
      problems.push(`${group} 的 _expires 已于 ${entry._expires} 过期 —— 请重新评估可达性`);
    }
    if (!entry.ranges || typeof entry.ranges !== 'object' || Array.isArray(entry.ranges)) {
      problems.push(`${group} 缺 ranges —— 每条豁免必须绑定到已复核的 advisory 区间`);
    }
    for (const p of entry.packages) {
      const range = entry.ranges && typeof entry.ranges[p] === 'string' ? entry.ranges[p].trim() : '';
      if (!range) {
        problems.push(`${group} 的 ${p} 缺 ranges["${p}"] —— 只登记包名等于预先放行未来所有 advisory`);
      }
      if (exempt.has(p)) problems.push(`${p} 同时出现在 ${exempt.get(p).group} 与 ${group}`);
      exempt.set(p, { group, range });
    }
  }
  return { exempt, problems };
}

function runAudit() {
  const cmd = `${NPM} audit --omit=dev --json --registry=https://registry.npmjs.org`;
  try {
    // stderr 也要收：npm 把 registry 故障、端点未实现等诊断写在 stderr，
    // 以前设为 ignore，CI 侧按输出特征降级的正则因此永远匹配不到。
    return parseAuditJson(execSync(cmd, { cwd: ROOT, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }));
  } catch (e) {
    // npm audit 发现漏洞时退出码非 0，但仍会把 JSON 写到 stdout
    if (e.stdout) { try { return parseAuditJson(e.stdout); } catch (_x) { /* fallthrough */ } }
    const stderr = String(e.stderr || '').trim().split(/\r?\n/).slice(-6).join(' ');
    // 抛而不是 exit：顶层 process.exit 会把 require 本文件的测试进程一起带走
    throw new Error('npm audit 执行失败：' + (stderr || e.message));
  }
}

/**
 * audit 输出是否真的包含了一次完整扫描。
 *
 * `npm audit --json` 在 registry 故障时仍会输出可解析的 JSON（只有 error/message，
 * 没有 vulnerabilities），不校验就会把「没扫」当成「没问题」。
 *
 * @param {any} audit
 * @returns {boolean}
 */
function hasAuditData(audit) {
  return !!audit
    && typeof audit === 'object'
    && !!audit.metadata
    && typeof audit.metadata.vulnerabilities === 'object'
    && !!audit.vulnerabilities
    && typeof audit.vulnerabilities === 'object';
}

/**
 * 当前 advisory 是否仍落在登记区间内。区间逐字比较：audit 的聚合区间一变，
 * 说明上游 advisory 集合变了，必须人工重新评估（fail-closed）。
 *
 * @param {{range?: string}} vuln
 * @param {{range?: string}} bound
 * @returns {boolean}
 */
function isExempt(vuln, bound) {
  return !!bound && !!bound.range && String(vuln && vuln.range || '') === bound.range;
}

function main() {
  const { exempt, problems } = loadAllowlist();
  if (problems.length) {
    console.error('✗ 豁免清单不合规：');
    problems.forEach((p) => console.error('    ' + p));
    return 1;
  }

  let audit;
  try {
    audit = runAudit();
  } catch (e) {
    console.error('\nAUDIT_UNVERIFIED: 无法取得 npm audit 数据 —— ' + String(e.message || '').trim());
    return 2;
  }
  if (!hasAuditData(audit)) {
    console.error('\nAUDIT_UNVERIFIED: npm audit 返回的数据不完整（缺 vulnerabilities/metadata），本次未完成漏洞扫描');
    return 2;
  }
  const vulns = audit.vulnerabilities;
  const order = { critical: 0, high: 1, moderate: 2, low: 3 };
  const entries = Object.values(vulns).sort((a, b) => (order[a.severity] ?? 9) - (order[b.severity] ?? 9));

  const remaining = [];
  const usedGroups = new Map();
  console.log('依赖漏洞审计（豁免清单：scripts/audit-allowlist.json）\n');
  let exempted = 0;
  for (const v of entries) {
    const bound = exempt.get(v.name);
    if (bound && isExempt(v, bound)) {
      usedGroups.set(bound.group, (usedGroups.get(bound.group) || 0) + 1);
      exempted += 1;
      console.log(`  豁免  ${v.name.padEnd(22)} ${String(v.severity).padEnd(9)} ${bound.group}`);
    } else {
      if (bound) {
        console.log(`  失效  ${v.name.padEnd(22)} ${String(v.severity).padEnd(9)}`
          + `区间已变：登记 ${bound.range || '(无)'} / 当前 ${v.range || '(无)'}`);
      }
      const mark = LEVELS.includes(v.severity) ? '未豁免' : '记录  ';
      console.log(`  ${mark} ${v.name.padEnd(22)} ${String(v.severity).padEnd(9)}${v.isDirect ? '直接依赖' : '传递依赖'}`);
      if (LEVELS.includes(v.severity)) remaining.push(v);
    }
  }
  console.log(`\n豁免 ${exempted} 项`
    + (usedGroups.size ? `（${[...usedGroups].map(([g, n]) => g + ' ' + n).join('，')}）` : '')
    + `，未豁免 ${entries.length - exempted} 项`);

  // 清单里写了但当前 audit 没报 —— 说明上游修好了，应当从清单里移除，
  // 否则「豁免」会变成一个只增不减、掩盖新情况的集合。
  const reported = new Set(entries.map((v) => v.name));
  const stale = [...exempt.keys()].filter((p) => !reported.has(p));

  // 数据源完整性已在上方 hasAuditData 校验：走到这里 entries 为空只可能是
  // 上游真的修完了，此时清单里剩下的豁免就是 stale，必须移除 —— 「拿不到数据」
  // 不再走这条分支，fail-open 的口子已关闭。

  if (remaining.length) {
    console.error(`\n✗ 存在未豁免的 high/critical（${remaining.length} 项），发版被阻断：`);
    remaining.forEach((v) => console.error(`    ${v.name} ${v.severity}`));
    console.error('\n处理方式：能安全升级就加进 package.json 的 overrides；'
      + '确实不可达或上游锁死，写进 audit-allowlist.json 并附理由与核查日期。');
    return 1;
  }
  if (stale.length) {
    console.error(`\n✗ 豁免清单里有 ${stale.length} 项当前已无对应漏洞，请移除：`);
    stale.forEach((p) => console.error('    ' + p));
    console.error('（豁免只应因「仍然有漏洞且已评估」而存在；上游修好后留着它，'
      + '就会掩盖下一次同类问题的复核）');
    return 1;
  }

  console.log('\n✓ 无未豁免的 high/critical，豁免清单与实际一致。');
  return 0;
}

// 判据以纯函数形态导出给 test/audit-gate.test.js；退出码只在「被当脚本跑」时交出去。
//
// 为什么必须这样：主流程若写在顶层，测试 import 本文件就会真的跑一遍 audit 并
// process.exit，把测试进程一起干掉 —— 表现为「测试全绿、实则一个用例都没跑」。
// 本仓已经为 check-dead-deps.cjs 栽过一次（见该文件头注），这里不重复。
module.exports = { loadAllowlist, parseAuditJson, hasAuditData, isExempt, main };

if (require.main === module) process.exit(main());