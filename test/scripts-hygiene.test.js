/**
 * scripts-hygiene.test.js — scripts/ 不许留一次性重放脚本，判据模块必须可测
 *
 * 背景：scripts/ 长期是「什么都往里扔」的地带，而它同时是**没人看**的地带 ——
 * `npm run lint` 只扫 `src/ test/`，.github/workflows 里也没有任何一条针对 scripts/
 * 的检查（唯一被单独拉进 lint 的是 scripts/ci-doctor.cjs，理由见 test/ciDoctor.test.js
 * 末尾那条守卫 —— 它在绿跑里根本执行不到）。于是一次性脚本留在里面有两个后果，且都不会报警：
 *   ① 任何人误跑一次就可能**二次改写已经迁完的产物**（实测过的例子：
 *      _migrate-playlist-i18n.js 会就地重写 views/playlist.js + 两份语言包 +
 *      test/toast-i18n.test.js；文件头自己写着 "Run once"）；
 *   ② 里面的逻辑既不过 lint 也不过门禁，改坏了没人知道。
 * 本批随缺陷 6 删掉两个（_dump-feedback.js / _migrate-playlist-i18n.js，迁移
 * 早已完成、git 历史里有；前者还带一份与 test/toast-i18n.test.js 几乎逐字重复的
 * stripComments/skipString/firstArg/hardcodedLiterals，删掉即消解）。
 *
 * 本测试把「删掉」升级成「删了不许再回来」，三条：
 *   ① scripts/ 下不许有 `_` 前缀的文件（一次性脚本的老命名法）；
 *   ② 任何 scripts/*.js|cjs 的头注释自述「跑一次 / 调试用 / 用完即删」即红；
 *   ③ 凡是自己 `module.exports` 出来的判据模块，必须至少被一个 test/ 下的文件
 *      require —— 否则它等于「有判据但没人能测」，正是 191 立的那条律。
 */
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const ROOT = path.join(__dirname, '..');
const SCRIPTS = path.join(ROOT, 'scripts');
const read = (...p) => fs.readFileSync(path.join(ROOT, ...p), 'utf8');

const listScripts = () => fs.readdirSync(SCRIPTS, { withFileTypes: true })
  .filter((e) => e.isFile())
  .map((e) => e.name);

test('scripts/ 下没有 `_` 前缀的一次性脚本（跑一次的脚本不留在仓库里）', () => {
  const once = listScripts().filter((n) => n.startsWith('_'));
  assert.deepEqual(once, [],
    `这些是留着重放的一次性脚本：${once.join(', ')}。迁移已完成、git 历史里有，直接删掉`);
});

test('scripts/*.js|cjs 头注释不许自述「跑一次 / 调试用 / 用完即删」', () => {
  // 自述即证据：这类脚本留在仓库里，唯一的用途就是被人误跑。
  // 真需要长期存在的调试工具，请挂进 package.json 的 scripts 或写成 .cjs + 配套测试。
  const SELF_TOLD = /Run\s+once|一次性脚本|调试脚本|用完即删|跑一次就删|临时脚本/i;
  const offenders = [];
  for (const n of listScripts()) {
    if (!/\.(js|cjs)$/.test(n)) continue;
    const head = fs.readFileSync(path.join(SCRIPTS, n), 'utf8').slice(0, 1200);
    if (SELF_TOLD.test(head)) offenders.push(n);
  }
  assert.deepEqual(offenders, [],
    `这些脚本自述是一次性的，留着就等着被误跑：${offenders.join(', ')}`);
});

test('门禁判据模块必须被某个测试 require（否则「有判据但没人能测」）', () => {
  // 判据住在顶层就 process.exit() 的脚本里 = 永远没有自测。这条已在本批栽过两次：
  // smoke-asar.js（抽出 smoke-checks.cjs）与 check-dead-deps.cjs（加
  // require.main 守卫 + 导出）。名单写死是刻意的：判据模块就这两个，全仓扫描式地
  // 猜「哪个算判据」只会把 gen-icon.js 这类纯入口脚本也拖进来（它导出的是被主流程
  // 直接调的绘图函数，不经任何断言），而它们不在本批的管辖范围内。
  const testsDir = path.join(ROOT, 'test');
  const testSrc = fs.readdirSync(testsDir)
    .filter((n) => n.endsWith('.js'))
    .map((n) => fs.readFileSync(path.join(testsDir, n), 'utf8'))
    .join('\n');
  for (const n of ['check-dead-deps.cjs']) {
    assert.ok(fs.existsSync(path.join(SCRIPTS, n)), `${n} 不在了，请同步改这条名单`);
    assert.ok(testSrc.includes(n), `${n} 是门禁判据却没有任何测试 require 它 —— 判据自己坏掉时没人知道`);
  }
});

test('判据模块导出的每个名字都得在本文件里真有定义（打错字 = 导出 undefined）', () => {
  // module.exports = { staticRefsIn } 里写错一个字母，消费者拿到 undefined，
  // 症状是「测试莫名其妙挂在别的地方」，而导出面看起来永远是绿的。
  for (const n of ['check-dead-deps.cjs']) {
    const src = read('scripts', n);
    const block = /module\.exports\s*=\s*\{([\s\S]*?)\}/.exec(src);
    assert.ok(block, `${n} 没有 module.exports（判据没法被测）`);
    const names = block[1].split(',')
      .map((s) => s.trim().split(':')[0].trim())
      .filter((s) => /^[A-Za-z_$][\w$]*$/.test(s));
    assert.ok(names.length >= 3, `${n} 的导出面只认出 ${names.length} 个名字，取法可能坏了`);
    const missing = names.filter((name) => !new RegExp(
      `(?:function\\s+${name}\\b|(?:const|let|var)\\s+${name}\\b)`, 'm').test(src));
    assert.deepEqual(missing, [], `${n} 导出了未定义的名字：${missing.join(', ')}`);
  }
});

// ── 单测 glob 口径：子目录必须进得来，隔离区必须进不来 ──────────────────

/**
 * 为什么要有这条：`node --test "test/*.test.js"` 只匹配 test/ **顶层**，
 * 于是 `test/platforms/` 下的三个文件（contract / kugou / stub）从来没执行过 ——
 * 门禁一直报「全绿」，实际上一批用例从没跑过。这种盲区不报错，只会让人误以为
 * 平台契约有守卫。所以口径必须钉死：**四处**（package.json 的 test / test:coverage、
 * ci.yml、release.yml 的 `node --test` 行）用同一对 glob。
 *
 * 隔离区（test/quarantine/）的反面同样要钉：glob 用 `**` 覆盖子目录之后，
 * 隔离区里的用例也会被扫进来 —— 那些用例依赖真实网络/账号/硬件，
 * 跑起来是噪声与伪失败。显式排除是唯一靠得住的做法。
 */
const GLOB_PAIR = '"test/*.test.js" "test/!(quarantine)/**/*.test.js"';
/** 覆盖子目录的那一半（只匹配顶层的那一半覆盖不了 test/platforms/） */
const GLOB_SUBDIR = '"test/!(quarantine)/**/*.test.js"';

test('单测 glob 覆盖子目录、排除 test/quarantine/，且四处口径一致', () => {
  const pkg = JSON.parse(read('package.json'));
  const ci = read('.github', 'workflows', 'ci.yml');
  const rel = read('.github', 'workflows', 'release.yml');
  const qualityAction = read('.github', 'actions', 'quality-checks', 'action.yml');

  // ① package.json 两条脚本
  for (const name of ['test', 'test:coverage']) {
    const cmd = pkg.scripts[name];
    assert.ok(cmd && cmd.includes(GLOB_PAIR),
      `package.json 的 scripts.${name} 没带覆盖子目录且排除隔离区的 glob：${cmd}`);
    assert.ok(cmd.includes(GLOB_SUBDIR),
      `scripts.${name} 的 glob 少了覆盖子目录的那一半 —— test/platforms/ 会继续被漏掉`);
  }

  // ② 两条 workflow 共用同一个 quality action，action 里的 `node --test` 命令行
  for (const [file, text] of [['ci.yml', ci], ['release.yml', rel]]) {
    assert.match(text, /uses:\s*\.\/\.github\/actions\/quality-checks/,
      `${file} 没有调用共享的 quality-checks action`);
  }
  const testLine = qualityAction.split(/\r?\n/).find((l) => /node --test/.test(l));
  assert.ok(testLine, 'quality-checks action 里找不到 `node --test` 命令行');
  assert.ok(testLine.includes(GLOB_PAIR),
    `action 的 node --test 行与 package.json 的 glob 不一致：${testLine.trim()}`);

  // ③ 跑批脚本必须同一口径（它是手写实现，glob 改了它必须一起改）
  const stable = read('scripts', 'test-stable.cjs');
  assert.ok(stable.includes('QUARANTINE_DIR'),
    'scripts/test-stable.cjs 不再排除隔离区 —— 跑批口径与 npm 脚本口径分叉了');
  assert.ok(stable.includes('quarantine'),
    'scripts/test-stable.cjs 里找不到隔离区目录名');
  // 语法自检：跑批脚本一旦语法坏掉，npm run test:stable 会直接起不来，
  // 而「跑批脚本」既不在 lint 范围（本仓 lint 只扫 src/ test/ scripts/ci-doctor.cjs）
  // 也不在单测覆盖范围 —— 坏掉时没有任何东西会报警。
  assert.doesNotThrow(() => execFileSync(process.execPath, ['--check', 'scripts/test-stable.cjs'],
    { cwd: ROOT, stdio: 'pipe' }),
    'scripts/test-stable.cjs 有语法错误 —— 跑批入口起不来');

  // ④ 排除目标必须真的存在：排除一个不存在的目录 = 排除了一句空话
  assert.ok(fs.existsSync(path.join(ROOT, 'test', 'quarantine', 'README.md')),
    'test/quarantine/README.md 不在了 —— 隔离区约定没了，glob 里的排除也就没有对象');

  // ⑤ 被覆盖的子目录必须真的还有可执行的用例：glob 覆盖「子目录」这件事要有对象。
  //    注意断言的对象不是某个具体文件名 —— 具体文件可能因为真触网被移进隔离区，
  //    但「test/platforms/ 下仍有进默认门禁的用例」这条必须成立，否则子目录覆盖形同虚设。
  const platformDir = path.join(ROOT, 'test', 'platforms');
  assert.ok(fs.existsSync(platformDir)
    && fs.readdirSync(platformDir).some((n) => n.endsWith('.test.js')),
    'test/platforms/ 下没有任何 *.test.js —— 子目录覆盖这条守卫失去对象');

  // ⑥ 移进隔离区的用例必须登记：登记表是「谁移的、为什么、何时能放回」的唯一去处。
  //    没登记 = 视为未隔离（下一个人既不知道它为什么在这儿，也不知道它什么时候能回来）。
  const qr = read('test', 'quarantine', 'README.md');
  // 断言对象是「当前隔离区里实际存在的每个用例」，而不是某个固定文件名 ——
  // 用例修好搬回门禁后不用改这条守卫，但新挪进来的必须登记（m-19，2026-12-12）。
  const qdir = path.join(ROOT, 'test', 'quarantine');
  const qfiles = fs.readdirSync(qdir).filter((n) => n.endsWith('.test.js'));
  for (const isolated of qfiles) {
    assert.ok(qr.includes(isolated),
      `test/quarantine/README.md 没登记 ${isolated} —— 隔离用例必须登记，否则等于偷偷跳过`);
  }
});
