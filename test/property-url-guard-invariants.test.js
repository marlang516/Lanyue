/**
 * 性质测试：SSRF 闸口（src/utils/urlGuard.js）的主机归一化与内网判定不变量。
 *
 * 对应历史修复：十进制/十六进制/八进制 IP 绕过、IPv6 内嵌私网（::ffff: 与 NAT64/6to4 等）、
 * DNS 重绑定固定 IP（adjacent: resolveHostSafe / assertPublicHttpUrl）。
 * 性质：
 *   P1 normalizeHost 幂等，且对大小写/首尾空白不变（归一化不会因书写形式漂移）；
 *   P2 任何私有 IPv4 的合法书写形式（点分/十进制/十六进制/八进制/IPv6 映射）都被判为内网；
 *   P3 公网字面量不被误判为内网；
 *   P4 resolveHostSafe 对编码后的内网字面量一律拒绝。
 */

const test = require('node:test');
const assert = require('node:assert/strict');

const { property, string, pick, tuple, integer, sample } = require('./helpers/property');
const {
  _internal,
  resolveHostSafe,
  isForbiddenEndpointIP,
} = require('../src/utils/urlGuard');

const { normalizeHost, isPrivateIPv4, isPrivateIPv6 } = _internal;

test('性质：normalizeHost 幂等且对大小写/首尾空白不变', () => {
  const hostish = string({
    minLength: 0,
    maxLength: 24,
    alphabet: '0123456789abcdefABCDEF.:[]xX %-_.abcxyz',
  });
  property('normalizeHost 幂等与形式不变', hostish, (h) => {
    const once = normalizeHost(h);
    assert.equal(normalizeHost(once), once, `归一化不幂等: ${JSON.stringify(h)} → ${JSON.stringify(once)}`);
    const padded = `  ${h.toUpperCase()}  `;
    assert.equal(normalizeHost(padded), normalizeHost(h), `大小写/空白改变了归一化结果: ${JSON.stringify(h)}`);
  }, { seed: 20261250, runs: 400 });
});

test('性质：私有 IPv4 的任意合法编码都判为内网', () => {
  const kind = pick(['dotted', 'decimal', 'hex', 'octal', 'mapped-dotted', 'mapped-hex']);
  property('私有 IPv4 编码不绕过', tuple([pick([10, 127, 169, 172, 192]), integer(0, 255), integer(0, 255), integer(0, 255), kind]), ([block, b, c, d, k]) => {
    let octets;
    if (block === 10) octets = [10, b, c, d];
    else if (block === 127) octets = [127, b, c, d];
    else if (block === 169) octets = [169, 254, c, d];
    else if (block === 172) octets = [172, 16 + (b % 16), c, d];
    else octets = [192, 168, c, d];
    const [o1, o2, o3, o4] = octets;
    const long = (((o1 << 24) | (o2 << 16) | (o3 << 8) | o4) >>> 0);
    let form;
    if (k === 'dotted') form = `${o1}.${o2}.${o3}.${o4}`;
    else if (k === 'decimal') form = String(long);
    else if (k === 'hex') form = `0x${o1.toString(16)}.${o2}.${o3}.${o4}`;
    else if (k === 'octal') form = `0${o1.toString(8)}.${o2}.${o3}.${o4}`;
    else if (k === 'mapped-dotted') form = `::ffff:${o1}.${o2}.${o3}.${o4}`;
    else form = `::ffff:${((o1 << 8) | o2).toString(16)}:${((o3 << 8) | o4).toString(16)}`;
    const h = normalizeHost(form);
    const blocked = isPrivateIPv4(h) || isPrivateIPv6(h) || isForbiddenEndpointIP(form);
    assert.ok(blocked, `内网编码未被识别: ${form} → ${h}`);
  }, { seed: 20261251, runs: 300 });
});

test('性质：公网字面量不被误判为内网', () => {
  const publicIps = ['8.8.8.8', '1.1.1.1', '93.184.216.34', '203.107.1.1', '2606:4700:4700::1111', '2001:4860:4860::8888'];
  property('公网字面量放行', pick(publicIps), (ip) => {
    const h = normalizeHost(ip);
    if (h.includes(':')) assert.equal(isPrivateIPv6(h), false, `公网 IPv6 被误判内网: ${ip}`);
    else assert.equal(isPrivateIPv4(h), false, `公网 IPv4 被误判内网: ${ip}`);
    assert.equal(isForbiddenEndpointIP(ip), false, `公网 IP 被误判为禁用端点: ${ip}`);
  }, { seed: 20261252, runs: 60 });
});

test('性质：resolveHostSafe 对编码后的内网字面量一律 fail-closed', async () => {
  const kind = pick(['dotted', 'decimal', 'hex', 'octal', 'mapped']);
  const cases = sample(tuple([integer(1, 254), integer(0, 255), kind]), 40, 20261253);
  for (const [last, second, k] of cases) {
    const octets = [10, second, 1, last];
    const long = (((octets[0] << 24) | (octets[1] << 16) | (octets[2] << 8) | octets[3]) >>> 0);
    let form;
    if (k === 'dotted') form = octets.join('.');
    else if (k === 'decimal') form = String(long);
    else if (k === 'hex') form = `0x${octets[0].toString(16)}.${octets[1]}.${octets[2]}.${octets[3]}`;
    else if (k === 'octal') form = `0${octets[0].toString(8)}.${octets[1]}.${octets[2]}.${octets[3]}`;
    else form = `::ffff:${octets[0]}.${octets[1]}.${octets[2]}.${octets[3]}`;
    const res = await resolveHostSafe(form);
    assert.equal(res.ok, false, `内网地址被放行: ${form}`);
  }
});
