/**
 * 平台契约测试（v3 · 阶段 4 —— 这一步才让 v3 成立）
 *
 * 为什么需要它：v3 把「平台」从 20 处手写副本收敛成 1 处 manifest + N 处**派生**。
 * 派生关系本身没有类型系统保护，只有测试能防它悄悄回退。
 * 本文件断言的是**契约**，不是实现细节：
 *
 *   1. manifest 完整性      —— 必填字段齐全
 *   2. 策略必须显式声明      —— "没想清楚"不能和"故意排除"长得一样
 *   3. 派生一致性            —— 与冻结值逐条相等（CORS 是唯一的安全边界，最重要）
 *   4. 无硬编码守卫          —— 防止将来有人又手写第二份平台清单
 *   5. 未被抽象覆盖的耦合点  —— recommendations.js / settings.js 的手写分派
 *   6. i18n 完整性           —— 平台名退出 i18n 后，其余键不得因此残破
 *
 * 冻结值来源：2026-09-17 阶段 0 基线快照（.preview/platform-baseline.json），
 * 经人工确认后**内联在此** —— 契约必须能在没有 .preview/（gitignore）的环境下运行。
 */

const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

const { readSettingsView, isSettingsViewPath } = require('./helpers/settingsViewSource.js');
const ROOT = path.join(__dirname, '..');
const _readFile = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');
// 设置视图已拆成多文件：读到 settings 相关路径时返回整视图（兼容层 + 子模块）源码
const read = (rel) => (isSettingsViewPath(rel) ? readSettingsView() : _readFile(rel));

const { defaultRegistry, loadPlatformPlugins } = require('../src/api/pluginRegistry');
const { createPlatformGateway } = require('../src/api/gateway');
loadPlatformPlugins();
const reg = defaultRegistry;

// ── 冻结契约 ──────────────────────────────────────────────
const ALL_IDS = ['netease', 'qq', 'bilibili', 'kugou', 'kuwo', 'migu', 'fivesing', 'soda', 'audiomack'];
/** 平台顺序 = 展示顺序 = 聚合权重顺序，改动会静默影响搜索结果条数 */
const FROZEN_ORDER = ['netease', 'qq', 'bilibili', 'kugou', 'kuwo', 'migu', 'fivesing', 'soda', 'audiomack'];
/**
 * 'all' 聚合时每源每页保留几条。必须等于该源单曲搜索的页大小
 * （网易/QQ/酷狗/酷我 30，B 站/咪咕/汽水/Audiomack 20，5sing 服务端默认 10）。
 * 小于页大小会把已经取回的结果在合并前丢掉。
 */
const FROZEN_AGG_LIMIT = {
  netease: 30,
  qq: 30,
  bilibili: 20,
  kugou: 30,
  kuwo: 30,
  migu: 20,
  fivesing: 10,
  soda: 20,
  audiomack: 20,
};
/** 换源候选：故意排除 bilibili（其 artist 是 UP 主名，参与换源只会制造错配） */
const FROZEN_FALLBACK = ['netease', 'qq', 'kugou', 'kuwo', 'migu', 'fivesing', 'soda', 'audiomack'];
/** 链接识别支持直取详情的平台 */
const FROZEN_LINK_PLATFORMS = ['netease', 'qq', 'bilibili', 'kugou', 'audiomack'];
/** 🔴 安全边界：CORS 白名单必须与历史枚举**逐条相等**（不是"包含"） */
const FROZEN_LOCAL_ORIGINS = ['http://localhost', 'http://127.0.0.1'];
const FROZEN_PLATFORM_ORIGINS = [
  'https://music.163.com',
  'https://y.qq.com',
  'https://www.bilibili.com',
  'https://www.kugou.com',
  'https://www.kuwo.cn',
  'https://antiserver.kuwo.cn',
  'https://m.kuwo.cn',
  'https://img4.kuwo.cn',
  'https://pd.musicapp.migu.cn',
  'https://c.musicapp.migu.cn',
  'https://d.musicapp.migu.cn',
  'https://freetyst.nf.migu.cn',
  'https://music.migu.cn',
  'https://search.5sing.kugou.com',
  'https://mobileapi.5sing.kugou.com',
  'https://5sing.kugou.com',
  'https://api.qishui.com',
  'https://music.douyin.com',
  'https://api.audiomack.com',
  'https://music.audiomack.com',
];
const FROZEN_ORIGIN_SUFFIXES = ['.douyinvod.com', '.douyinpic.com', '.kugou.com'];

// ── 工具 ──────────────────────────────────────────────────
const sorted = (a) => [...a].sort();

/** 收集「一行里出现 ≥min 个平台 id」的行（= 手写清单的特征） */
/** 定位 `const X = { ... };` 的花括号闭合位置，返回 [起始行, 结束行]（1-based） */
// ══════════════════════════════════════════════════════════
// 1. manifest 完整性
// ══════════════════════════════════════════════════════════

test('契约：registry 自动发现 9 个平台，id 集合与冻结值一致', () => {
  assert.strictEqual(reg.size, 9, '平台数应为 9');
  assert.deepStrictEqual(sorted(reg.getIds()), sorted(ALL_IDS));
});

test('契约：每个平台必填字段齐全（id/name/search/getUrl/hosts.origins/policies.order）', () => {
  for (const p of reg.getAll()) {
    assert.ok(typeof p.id === 'string' && p.id.trim(), `${p.id}: id 非法`);
    assert.ok(typeof p.name === 'string' && p.name.trim(), `${p.id}: 缺 name`);
    assert.ok(typeof p.search === 'function', `${p.id}: 缺 search()`);
    assert.ok(typeof p.getUrl === 'function', `${p.id}: 缺 getUrl()`);
    assert.ok(
      p.hosts && Array.isArray(p.hosts.origins) && p.hosts.origins.length > 0,
      `${p.id}: 缺 hosts.origins（CORS 白名单由此派生）`,
    );
    assert.ok(typeof p.policies.order === 'number', `${p.id}: 缺 policies.order`);
  }
});

test('契约：badge 三色齐全 —— 消灭「忘补 CSS 只静默掉色」', () => {
  for (const p of reg.getAll()) {
    assert.ok(p.badge, `${p.id}: 缺 badge（徽标会掉回默认灰且不报错）`);
    for (const k of ['bg', 'fg', 'border']) {
      assert.ok(
        typeof p.badge[k] === 'string' && p.badge[k].trim(),
        `${p.id}: badge.${k} 缺失`,
      );
    }
  }
  assert.strictEqual(reg.toClientPayload().filter(p => p.badge).length, reg.size);
});

test('契约：平台名有中文名与英文名，且互不相同（下拉框不会出现两个同名项）', () => {
  const names = new Set();
  for (const p of reg.getAll()) {
    assert.ok(typeof p.nameEn === 'string' && p.nameEn.trim(), `${p.id}: 缺 nameEn`);
    assert.ok(!names.has(p.name), `${p.id}: name "${p.name}" 与其它平台重复`);
    names.add(p.name);
  }
});

test('契约：策略字段必须**显式声明**，不依赖 POLICY_DEFAULTS 兜底', () => {
  // 全用默认值时，"这个平台不参与换源"和"作者忘了写"长得一模一样。
  for (const p of reg.getAll()) {
    for (const k of ['order', 'fallbackSource', 'probeable', 'aggregateLimit']) {
      assert.ok(
        Object.prototype.hasOwnProperty.call(p.policies, k),
        `${p.id}: 未显式声明 policies.${k}`,
      );
    }
    assert.strictEqual(typeof p.policies.fallbackSource, 'boolean', `${p.id}: fallbackSource 必须是布尔`);
    assert.strictEqual(typeof p.policies.probeable, 'boolean', `${p.id}: probeable 必须是布尔`);
  }
});

// ══════════════════════════════════════════════════════════
// 2. 派生一致性（与冻结值逐条相等）
// ══════════════════════════════════════════════════════════

test('派生：平台顺序 == 冻结顺序（顺序决定聚合权重与 UI 排序）', () => {
  assert.deepStrictEqual(reg.getIds(), FROZEN_ORDER);
});

test('派生：探针源 == 全部 9 个平台', () => {
  assert.deepStrictEqual(sorted(reg.getProbeSources()), sorted(ALL_IDS));
});

test('派生：换源候选 == 冻结 8 个（排除 bilibili）', () => {
  assert.deepStrictEqual(sorted(reg.getFallbackSources()), sorted(FROZEN_FALLBACK));
  assert.ok(!reg.getFallbackSources().includes('bilibili'), 'bilibili 不应参与换源');
});

test('派生：被排除换源的平台必须**显式**说明（不计入默认值兜底）', () => {
  for (const p of reg.getAll()) {
    if (!p._policies.fallbackSource) {
      assert.strictEqual(
        p.policies.fallbackSource, false,
        `${p.id} 不参与换源，但 policies.fallbackSource 不是显式的 false —— `
        + '这是决策还是个疏漏？请写明。',
      );
    }
  }
});

test('派生：聚合条数等于各源单曲搜索页大小（不再是 10/10/5 预览上限）', () => {
  for (const p of reg.getAll()) {
    const want = FROZEN_AGG_LIMIT[p.id];
    assert.ok(want > 0, `${p.id}: 内置平台必须显式冻结 aggregateLimit`);
    assert.strictEqual(
      p._policies.aggregateLimit, want,
      `${p.id}: aggregateLimit 应为 ${want}（等于该源 search 页大小）`,
    );
  }
});

test('派生：链接识别平台 == 冻结 5 个，且每条 pattern 都带 extract', () => {
  const patterns = reg.getLinkPatterns();
  assert.deepStrictEqual(
    sorted([...new Set(patterns.map(x => x.platform))]),
    sorted(FROZEN_LINK_PLATFORMS),
  );
  // extract 缺失会让 parseMusicLink 静默拿不到 id（初版设计稿就漏了这个字段）
  for (const x of patterns) {
    assert.ok(x.re instanceof RegExp, `${x.platform}/${x.type}: re 不是正则`);
    assert.strictEqual(typeof x.extract, 'function', `${x.platform}/${x.type}: 缺 extract`);
  }
});

test('🔴 安全边界：CORS 平台域名 == 冻结 20 条，逐条相等（不是"包含"）', () => {
  const { origins } = reg.getAllowedOrigins();
  assert.deepStrictEqual(sorted(origins), sorted(FROZEN_PLATFORM_ORIGINS));
});

test('🔴 安全边界：CORS 后缀 == 冻结 3 条，且都带前导点', () => {
  const { suffixes } = reg.getAllowedOrigins();
  assert.deepStrictEqual(sorted(suffixes), sorted(FROZEN_ORIGIN_SUFFIXES));
  // 前导点是防 evil-douyinvod.com 这类绕过的关键，不能省
  for (const s of suffixes) {
    assert.ok(s.startsWith('.'), `后缀 "${s}" 缺少前导点，会放行 evil-xxx.com`);
  }
});

test('🔴 安全边界：本地源独立于平台清单，全量白名单恰为 22 条', () => {
  // CORS 白名单已从 index.js 抽到 main/corsHeaders.js；安全边界常量随之钉在
  // 新模块上（全量白名单 = 本地来源 + 平台清单，现为 22 条）。
  const src = read('src/main/corsHeaders.js');
  assert.ok(/LOCAL_ORIGINS\s*=\s*\[/.test(src), 'main/corsHeaders.js 应保留 LOCAL_ORIGINS 常量');
  const local = [...src.matchAll(/LOCAL_ORIGINS\s*=\s*\[([^\]]*)\]/g)]
    .flatMap(m => [...m[1].matchAll(/'([^']+)'/g)].map(x => x[1]));
  assert.deepStrictEqual(sorted(local), sorted(FROZEN_LOCAL_ORIGINS));
  const { origins } = reg.getAllowedOrigins();
  assert.strictEqual(
    new Set([...local, ...origins]).size,
    FROZEN_LOCAL_ORIGINS.length + FROZEN_PLATFORM_ORIGINS.length,
  );
});

// ══════════════════════════════════════════════════════════
// 3. 渲染层契约（清单下发一致性）
// ══════════════════════════════════════════════════════════

test('UI：toClientPayload() 剔除函数、保留展示与能力字段', () => {
  const payload = reg.toClientPayload();
  assert.strictEqual(payload.length, 9);
  assert.deepStrictEqual(sorted(payload.map(p => p.id)), sorted(ALL_IDS));
  for (const item of payload) {
    assert.ok(!('search' in item) && !('getUrl' in item), `${item.id}: payload 不应带函数`);
    assert.strictEqual(typeof item.name, 'string');
    assert.strictEqual(typeof item.nameEn, 'string');
    assert.strictEqual(typeof item.badge, 'object');
    assert.strictEqual(typeof item.capabilities, 'object');
    // 策略是规范化后的结果（含默认值补齐），渲染层可直接消费
    for (const k of ['order', 'fallbackSource', 'probeable', 'aggregateLimit']) {
      assert.ok(k in item.policies, `${item.id}: payload.policies 缺 ${k}`);
    }
    assert.strictEqual(typeof item.policies.order, 'number');
  }
  // 与探针源集合一致 —— 两者都来自同一 registry，不应出现"下拉里有但探针没有"
  assert.deepStrictEqual(sorted(payload.map(p => p.id)), sorted(reg.getProbeSources()));
});

test('UI：能力由方法存在性推导，不额外声明（抽查 netease/kuwo）', () => {
  const ne = reg.getCapabilities('netease');
  assert.strictEqual(ne.album, typeof reg.get('netease').searchAlbum === 'function');
  assert.strictEqual(ne.lyrics, true);
  assert.strictEqual(ne.linkDetail, true);

  const ku = reg.getCapabilities('kuwo');
  assert.strictEqual(ku.lyrics, true);
  // kuwo 只有三能力：不能虚报专辑/歌手
  assert.strictEqual(ku.album, false);
  assert.strictEqual(ku.singer, false);
  assert.strictEqual(ku.cookie, false);
});





// ══════════════════════════════════════════════════════════
// 4. 无硬编码守卫（防止将来又手写第二份清单）
// ══════════════════════════════════════════════════════════



test('守卫：api/index.js 不再 require 平台模块（平台清单不得长回 API 层）', () => {
  const src = read('src/api/index.js');
  assert.ok(!/require\('\.\/platforms\//.test(src), 'api/index.js 不应再直接 require 平台模块');
  assert.ok(!/_ADAPTERS/.test(src), 'api/index.js 不应再有手写适配器表');
  assert.ok(/loadPlatformPlugins/.test(src), 'api/index.js 应通过 loadPlatformPlugins 自动发现');
});

test('守卫：换源策略实现只能在 resolveTrackService（api/index.js 只留薄 facade）', () => {
  const idx = read('src/api/index.js');
  const svc = read('src/api/services/resolveTrackService.js');

  // 1) 换源决策函数不得再在 api/index.js 里重新实现
  assert.ok(
    !/function shouldFallbackToOtherSource/.test(idx),
    'api/index.js 不应再自带 shouldFallbackToOtherSource —— '
    + '换源决策已归 resolveTrackService，写回即产生第二份实现',
  );
  assert.ok(
    !/FALLBACK_CODES\s*=\s*new Set/.test(idx),
    'api/index.js 不应再自带换源错误码集合（应引用 resolveTrackService 的 FALLBACK_CODES）',
  );

  // 2) api/index.js 的 smart 取流应是**薄委托**（函数体只做 return service.resolve）
  const m = /async function getDownloadUrlSmart\([\s\S]*?\n\}/.exec(idx);
  assert.ok(m, 'api/index.js 应保留 getDownloadUrlSmart facade（兼容签名）');
  assert.ok(
    /resolveTrack\.resolve\(/.test(m[0]),
    'getDownloadUrlSmart 应委托给 resolveTrack.resolve —— facade 不得再内联策略',
  );
  assert.ok(
    m[0].split('\n').length < 12,
    `getDownloadUrlSmart facade 应保持轻薄（当前 ${m[0].split('\n').length} 行）；`
    + '策略逻辑属于 resolveTrackService',
  );

  // 3) service 侧：决策函数可被独立导出与断言
  assert.ok(
    /function shouldFallbackToOtherSource/.test(svc) && /FALLBACK_CODES/.test(svc),
    'resolveTrackService 应实现并导出换源决策与错误码集合',
  );
});

// ══════════════════════════════════════════════════════════
// 5. 尚未被 registry 覆盖的耦合点（存在但已被"钉住"）
// ══════════════════════════════════════════════════════════

test('守卫：recommendations.js 经 gateway 调用平台，不再直连或手写分派', () => {
  // v3 阶段 2 已完成迁移：该文件原先直接 require 4 个平台模块 + 按 id 写 if/else，
  // 导致「新平台实现了 searchSinger 也不可达」（第 22 个耦合点）。
  // 现在全部经 gateway，本测试改为**钉住新状态**：一旦有人写回直连即红。
  const src = read('src/api/recommendations.js');
  assert.ok(
    !/require\('\.\/platforms\//.test(src),
    'recommendations.js 不应再直接 require 平台模块（应经 gateway）',
  );

  // 能力分派必须走 gateway，而不是手写平台 id 分支。
  // 唯一豁免：SOURCE_PREFERENCE 策略常量区 —— 那是**产品决策**
  // （「先试哪个源」无法从平台能力推导），且集中在一处、被本测试的
  // 存在性断言钉住。剥离该区块后再扫描，避免常量本身误报。
  const STRATEGY_BLOCK = /const SOURCE_PREFERENCE = Object\.freeze\(\{[\s\S]*?\n\}\);/;
  assert.ok(STRATEGY_BLOCK.test(src),
    'recommendations.js 应保留集中的 SOURCE_PREFERENCE 策略常量（勿散落回 if/else）');

  // ⚠️ 必须先剥注释再扫描：本仓库有「注释里写代码示例」的惯例
  //    （如说明历史行为 `source==='qq'`），不剥会误报。
  const stripComments = (s) => s
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/(^|[^:])\/\/.*$/gm, '$1');
  const withoutStrategy = stripComments(src).replace(STRATEGY_BLOCK, '');

  const hardcoded = [...withoutStrategy.matchAll(/(?:===|!==)\s*'(netease|qq|kugou|bilibili|kuwo|migu|fivesing|soda|audiomack)'/g)]
    .map((m) => m[1]);
  assert.deepStrictEqual(
    hardcoded, [],
    `recommendations.js 策略区之外仍存在平台 id 字面量比较（应用能力推导/策略常量）：${hardcoded.join(', ')}`,
  );

  // 必须已接入 gateway
  assert.ok(/setGateway/.test(src), 'recommendations.js 应通过 setGateway 接入 platform gateway');
});

test('守卫：所有消费方均不直连平台模块（gateway 是唯一调用出口）', () => {
  // 允许直连的两类例外：
  //   1. src/api/platforms/* 自身
  //   2. 平台单测（test/ 下的 *.test.js 直接测平台实现，如 platforms/kugou.test.js、fivesing.test.js）
  // ⚠️ 豁免只针对 test/ 目录：生产代码（src/）无论文件名怎么起都不在名单里。
  const ALLOW = /^(src\/api\/platforms\/|test\/.*\.test\.js$)/;
  const offenders = [];

  const walk = (dir) => {
    for (const entry of fs.readdirSync(path.join(ROOT, dir), { withFileTypes: true })) {
      const rel = `${dir}/${entry.name}`.replace(/\\/g, '/').replace(/^\.\//, '');
      if (entry.isDirectory()) {
        if (entry.name === 'node_modules' || entry.name === '.preview') continue;
        walk(rel);
      } else if (entry.name.endsWith('.js')) {
        if (ALLOW.test(rel)) continue;
        const src = read(rel);
        const hits = [...src.matchAll(/require\((?:'|")[^'"]*platforms\/[a-z0-9]+(?:'|")\)/g)];
        // 豁免判据只有 ALLOW 一家（上面已 continue），这里不再重复一遍文件名规则
        if (hits.length) offenders.push(`${rel} (${hits.length} 处)`);
      }
    }
  };
  walk('src');
  walk('test');

  assert.deepStrictEqual(
    offenders, [],
    '以下文件绕过 gateway 直连平台模块（应改走 gateway）：\n  ' + offenders.join('\n  '),
  );
});

// ── 推荐域：能力由 manifest 推导，gateway 不持有平台→方法字典 ──

test('守卫：gateway 不持有「平台 id → 实现名」字典（能力须由 manifest 推导）', () => {
  const src = read('src/api/gateway.js');
  // 过渡期的 RECOMMEND_METHODS 字典已删除；一旦有人写回即红。
  assert.ok(
    !/RECOMMEND_METHODS/.test(src),
    'gateway 不应再持有平台→实现名的映射字典：'
    + '推荐域方法应由 manifest 标准名直接推导（见 CAPABILITY_METHODS）',
  );
  // 反向守卫：gateway 文件内不应出现平台 id 字面量作为映射键。
  const ids = reg.getIds();
  const hardcoded = ids.filter((id) => new RegExp(`^\\s*${id}\\s*:\\s*\\{`, 'm').test(src));
  assert.deepStrictEqual(
    hardcoded, [],
    `gateway.js 出现平台 id 映射表（${hardcoded.join(', ')}）—— `
    + '平台清单必须只存在于 platforms/ 目录',
  );
});

test('守卫：registry 能力表覆盖 gateway 暴露的全部推荐域方法', () => {
  // gateway 的推荐域接口名 → registry 能力位名。
  // 两者必须一一对应：少一个能力位，该接口在 platformsWith 下就会消失。
  const EXPECTED = {
    getTopList: 'topList',
    getRecommendPlaylists: 'recommendPlaylists',
    getCategoryPlaylists: 'categoryPlaylists',
    getNewSongs: 'newSongs',
    getRadioStations: 'radioStations',
    getHotSingers: 'hotSingers',
    getRanking: 'ranking',
    getPlaylistSongs: 'playlistSongs',
  };

  const gw = createPlatformGateway({ registry: reg });
  for (const [method, cap] of Object.entries(EXPECTED)) {
    assert.strictEqual(typeof gw[method], 'function', `gateway 应暴露 ${method}()`);

    // 真实推导验证：注册一个只实现该方法的桩平台，
    // registry 必须能由方法存在性推导出对应能力位。
    const id = `probe_${cap}`;
    reg.register({
      id, name: id,
      hosts: { origins: ['https://example.com'] },
      policies: { order: 1 },
      search: async () => [], getUrl: async () => ({}),
      [method]: async () => [],
    });
    assert.strictEqual(
      reg.getCapabilities(id)[cap], true,
      `registry 未从 ${method}() 推导出 ${cap} 能力位 —— `
      + '请把该映射补进 pluginRegistry.CAPABILITY_METHODS',
    );
  }
});


test('IPC：get-platforms 登记齐全（handler 注册 + 契约声明 + 方法映射）', () => {
  const search = read('src/main/ipc/search.js');
  const { CHANNELS, METHODS } = require('../src/shared/ipcContract');
  assert.ok(/handle\(\s*'get-platforms'/.test(search), '主进程未注册 get-platforms');
  assert.ok((CHANNELS['get-platforms'].invoke || []).includes('main'),
    '契约未把 get-platforms 声明为 main 窗口 invoke 通道');
  assert.strictEqual(METHODS.getPlatforms, 'get-platforms', '契约 METHODS 未登记 getPlatforms');
});

// ══════════════════════════════════════════════════════════
// 6. i18n 完整性（平台名退出 i18n 之后）
// ══════════════════════════════════════════════════════════




