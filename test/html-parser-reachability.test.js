'use strict';

/**
 * HTML 解析链豁免的**离线机器判据**（配套 audit-allowlist.json 的 upstream_locked_parser_unused 组）
 *
 * 为什么必须机器化：这 8 个包（cheerio 系 + jsdom/parse5）模块级 require 随 SDK 启动执行，
 * 另有增强包根包 @neteasecloudmusicapienhanced/api（其 high 为纯继承条目，via 只有 jsdom），
 * 豁免它们的唯一理由是「解析函数从未在运行路径上被调用」。若以后有人新增一行
 * `safeQQApi('singer/desc')` 或 `ncm.register_checktoken_v2(...)`，豁免理由就破了 ——
 * 这条测试必须在 CI 第一时间变红，逼着他重新评估升级或豁免，而不是让旧豁免默默放行。
 *
 * 判据（全部离线、不发起任何网络请求、不调用 JSDOM 构造函数）：
 *   1. src/ 中所有 safeQQApi / qqMusic.api 调用必须传**字符串字面量**路由（禁止动态路由）；
 *   2. 按 qq-music-api 真实分发规则解析到 `routes[baseFunc]['/' + func]`，
 *      用 `fn.toString()` 直接断言该 handler 函数体内不含 `cheerio.load`；
 *   3. src/ 中所有 `ncm.<方法>` 调用集合严格钉死为已核查的 10 个纯数据方法，且全仓无 `checktoken` 调用；
 *   4. 上游 `register_checktoken_v2.js` 中 `new JSDOM(HTML` 的输入仍是硬编码常量字符串 `HTML`；
 *   5. allowlist 中本组包清单与上方判据覆盖集合**漂移即红**（防加了豁免忘了改守卫）；
 *   6. lock 里增强包根包对 jsdom 的声明仍是 ^24（= 本组已核查的 parse5 7.x 链），否则它的继承豁免不再被本判据覆盖。
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const regChecktokenSrc = () => fs.readFileSync(
  path.join(ROOT, 'node_modules/@neteasecloudmusicapienhanced/api/module/register_checktoken_v2.js'), 'utf8');
const SRC_DIR = path.join(ROOT, 'src');
const qqRoutes = require('qq-music-api/node/routes');

const EXPECTED_PARSER_EXEMPT = [
  '@neteasecloudmusicapienhanced/api',
  'cheerio', 'cheerio-select', 'css-select', 'domutils',
  'htmlparser2', 'jsdom', 'parse5', 'parse5-htmlparser2-tree-adapter',
].sort();

const EXPECTED_NCM_METHODS = [
  'album', 'artist_album', 'artists', 'login_status', 'lyric',
  'personalized', 'playlist_detail', 'search', 'song_detail', 'song_url',
].sort();

function walk(dir, out = []) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) walk(p, out);
    else if (/\.(js|ts|vue|mjs)$/.test(e.name)) out.push(p);
  }
  return out;
}

/** 剥掉注释，防注释里的示例路由被当成真实调用点 */
function stripComments(src) {
  return src
    .replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, ' '))
    .replace(/(^|[^:])\/\/[^\n]*/g, (m, p1) => p1 + ' '.repeat(m.length - p1.length));
}

function allAppSources() {
  return walk(SRC_DIR)
    .map((f) => ({ file: path.relative(ROOT, f).replace(/\\/g, '/'), src: stripComments(fs.readFileSync(f, 'utf8')) }));
}

test('QQ 侧无动态路由调用，所有调用的路由 handler 函数体内均不含 cheerio.load', () => {
  const sources = allAppSources();
  const calledRoutes = new Set();
  const dynamicCalls = [];

  for (const { file, src } of sources) {
    // safeQQApi 调用（负向后行排除 function safeQQApi 定义本身）
    const re = /(?<!function\s)\bsafeQQApi\(\s*([^,)]+)/g;
    for (const m of src.matchAll(re)) {
      const firstArg = m[1].trim();
      const lit = firstArg.match(/^(['"])([a-zA-Z0-9_/-]+)\1$/);
      if (!lit) dynamicCalls.push(`${file}: safeQQApi(${firstArg}`);
      else calledRoutes.add(lit[2]);
    }
    // 直调 qqMusic.api 的唯一合法位置是 safeQQApi 封装体内部的 `qqMusic.api(path, query)`
    for (const m of src.matchAll(/\bqqMusic\.api\(\s*([^,)]+)/g)) {
      if (!(file === 'src/api/platforms/qq.js' && m[1].trim() === 'path')) {
        dynamicCalls.push(`${file}: qqMusic.api(${m[1].trim()} 绕过 safeQQApi 直调)`);
      }
    }
  }

  assert.deepEqual(dynamicCalls, [], '出现动态 QQ 路由参数，必须人工核查目标路由是否解析 HTML：' + dynamicCalls.join('; '));
  assert.ok(calledRoutes.size >= 10, '扫描到的 QQ 路由调用数异常偏少，正则可能漏配调用形态');

  const hits = [];
  for (const route of [...calledRoutes].sort()) {
    const truePath = route.replace(/^\/|\/$/g, '').split('/');
    const baseFunc = truePath.shift();
    const func = truePath.join('/') || '';
    const table = qqRoutes[baseFunc];
    const fn = table && table[`/${func}`];
    assert.equal(typeof fn, 'function', `QQ 路由 ${route} 在上游不存在对应 handler，无法证明其不解析 HTML`);
    const body = Function.prototype.toString.call(fn);
    if (/\bcheerio\.load\s*\(/.test(body)) {
      hits.push(route);
    }
  }
  assert.deepEqual(hits, [],
    `以下已调用 QQ 路由会调用 cheerio.load 解析远端 HTML，HTML 解析链豁免失效：${hits.join(', ')}`);
});

test('网易云 SDK 消费方法集钉死为 10 个纯数据方法，不含 checktoken 且上游 JSDOM 输入仍为常量 HTML', () => {
  const sources = allAppSources();
  const methods = new Set();
  for (const { src } of sources) {
    for (const m of src.matchAll(/\bncm\.([a-zA-Z0-9_]+)\s*\(/g)) methods.add(m[1]);
    assert.doesNotMatch(src, /checktoken/i, 'src/ 出现 checktoken 调用，jsdom/parse5 链豁免失效');
  }
  assert.deepEqual([...methods].sort(), EXPECTED_NCM_METHODS,
    'ncm.* 消费方法集合变化，新增方法必须重新核查是否触达 jsdom / parse5 解析链');

  const regFile = path.join(ROOT, 'node_modules/@neteasecloudmusicapienhanced/api/module/register_checktoken_v2.js');
  const regSrc = fs.readFileSync(regFile, 'utf8');
  assert.match(regSrc, /new JSDOM\(HTML\b/, '上游 JSDOM 构造输入不再是常量 HTML，需重新核查');
  assert.match(regSrc, /const HTML =\s*'<!doctype html>/i, 'JSDOM 常量 HTML 定义形态变化');
});

test('增强包根包的豁免纯属继承：lock 里它声明的 jsdom 仍是 ^24（parse5 7.x 链），唯一入口仍是 register_checktoken_v2', () => {
  const lock = JSON.parse(fs.readFileSync(path.join(ROOT, 'package-lock.json'), 'utf8'));
  const node = lock.packages['node_modules/@neteasecloudmusicapienhanced/api'];
  assert.ok(node, 'lock 缺增强包节点');
  assert.match(node.dependencies.jsdom || '', /^\^24\./, '增强包对 jsdom 的声明变了，继承豁免需按新 parse5 链重评');
  assert.match(regChecktokenSrc(), /new JSDOM\(HTML\b/, '增强包触达 jsdom 的入口不再是常量 HTML 的 register_checktoken_v2');
});

test('allowlist 的 upstream_locked_parser_unused 包清单与本守卫判据精确一致（漂移即红）', () => {
  const raw = JSON.parse(fs.readFileSync(path.join(ROOT, 'scripts/audit-allowlist.json'), 'utf8'));
  const group = raw.upstream_locked_parser_unused;
  assert.ok(group, '缺少 upstream_locked_parser_unused 豁免组');
  assert.deepEqual([...group.packages].sort(), EXPECTED_PARSER_EXEMPT);
  assert.match(group._why, /html-parser-reachability\.test\.js/, '_why 必须声明本机器判据挂钩');
});
