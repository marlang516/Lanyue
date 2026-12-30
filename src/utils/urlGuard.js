/**
 * SSRF 防护工具
 *
 * 用于主进程所有「渲染层提供 URL → 主进程发起请求」的通道（proxy-play、
 * downloadFile 等）。原实现（download.js 里 hostname 正则黑名单）只匹配
 * 字面量，可被十进制 IP（2130706433）、十六进制（0x7f.0.0.1）、八进制
 * （0177.0.0.1）、IPv4-mapped IPv6（[::ffff:127.0.0.1]）及 DNS rebinding
 * 绕过。
 *
 * 本模块策略：
 *   1. 只允许 http/https 协议，拒绝携带 userinfo 的 URL
 *   2. DNS 解析 hostname 的全部 A/AAAA 记录，逐个判定是否内网 IP
 *   3. 解析得到的 IP 列表回传给调用方，用 https.request 的
 *      { lookup } 定制项把连接固定到已校验的 IP（防 rebinding：
 *      校验的和连接的必须是同一批 IP）
 *
 * Node 内置 net.isIP / dns 均不依赖 electron，可直接单测。
 */

const dns = require('dns');
const net = require('net');
const { URL } = require('url');

/**
 * DNS 查询上限。request 的 socket 空闲超时默认 8000ms，这里不能更短，
 * 否则一次正常解析会被误判成「域名不存在」而把公网链接拒掉。
 * 调用方可以用 opts.dnsTimeoutMs 覆盖（仍应 ≥ 该次请求的空闲超时）。
 */
const DNS_LOOKUP_TIMEOUT_MS = 8000;

/**
 * @param {string} host
 * @param {number} [timeoutMs]
 * @returns {Promise<dns.LookupAddress[]>}
 */
function lookupAll(host, timeoutMs) {
  const ms = Number(timeoutMs) > 0 ? Number(timeoutMs) : DNS_LOOKUP_TIMEOUT_MS;
  /** @type {ReturnType<typeof setTimeout>|null} */
  let timer = null;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => {
      reject(Object.assign(new Error(`DNS 查询超时: ${host}`), { code: 'ETIMEOUT' }));
    }, ms);
  });
  return Promise.race([
    dns.promises.lookup(host, { all: true }),
    timeout,
  ]).finally(() => {
    if (timer) clearTimeout(timer);
  });
}

/** IPv4 私有/保留网段（CIDR）+ 回环/链路本地/组播等 */
const BLOCKED_V4_CIDRS = [
  '0.0.0.0/8',        // "本网络"
  '10.0.0.0/8',       // RFC1918
  '100.64.0.0/10',    // CGNAT
  '127.0.0.0/8',      // loopback
  '169.254.0.0/16',   // link-local
  '172.16.0.0/12',    // RFC1918
  '192.0.0.0/24',     // IETF protocol assignments
  '192.0.2.0/24',     // TEST-NET-1
  '192.88.99.0/24',   // 6to4 relay anycast (deprecated)
  '192.168.0.0/16',   // RFC1918
  '198.18.0.0/15',    // benchmark
  '198.51.100.0/24',  // TEST-NET-2
  '203.0.113.0/24',   // TEST-NET-3
  '224.0.0.0/4',      // multicast
  '240.0.0.0/4',      // reserved (含 255.255.255.255 broadcast)
];

const IP_LONG_CACHE_MAX = 2048;
const _ipLongCache = new Map();

/**
 * @param {string} ip
 * @returns {number|null}
 */
function ipToLong(ip) {
  const s = String(ip);
  const cached = _ipLongCache.get(s);
  if (cached !== undefined) return cached;
  let value = 0;
  let part = 0;
  let dots = 0;
  let digits = 0;
  let valid = true;
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    if (c >= 48 && c <= 57) {
      part = part * 10 + (c - 48);
      if (part > 255) { valid = false; break; }
      digits++;
    } else if (c === 46 && digits > 0) {
      value = (value << 8) | part;
      part = 0;
      digits = 0;
      dots++;
      if (dots > 3) { valid = false; break; }
    } else {
      valid = false;
      break;
    }
  }
  let out = null;
  if (valid && dots === 3 && digits > 0) out = ((value << 8) | part) >>> 0;
  if (_ipLongCache.size >= IP_LONG_CACHE_MAX) _ipLongCache.clear();
  _ipLongCache.set(s, out);
  return out;
}

/**
 * @param {string} cidr
 * @returns {{start:number,end:number}|null}
 */
function cidrToRange(cidr) {
  const [base, bitsStr] = cidr.split('/');
  const bits = Number(bitsStr);
  const baseLong = ipToLong(base);
  if (baseLong === null) return null;
  const mask = bits === 0 ? 0 : (~0 << (32 - bits)) >>> 0;
  return { start: (baseLong & mask) >>> 0, end: ((baseLong & mask) >>> 0) + (2 ** (32 - bits)) - 1 };
}

const BLOCKED_V4_RANGES = /** @type {Array<{start:number,end:number}>} */ (
  BLOCKED_V4_CIDRS.map(cidrToRange).filter(Boolean)
);


/**
 * @param {string} ip
 * @returns {boolean}
 */
function isPrivateIPv4(ip) {
  const long = ipToLong(ip);
  if (long === null) return true; // 解析不了的一律按内网处理
  for (let i = 0; i < BLOCKED_V4_RANGES.length; i++) {
    const r = BLOCKED_V4_RANGES[i];
    if (long >= r.start && long <= r.end) return true;
  }
  return false;
}

const _privateV6Cache = new Map();

/**
 * @param {string} ip
 * @returns {boolean}
 */
function isPrivateIPv6(ip) {
  const raw = String(ip);
  const cached = _privateV6Cache.get(raw);
  if (cached !== undefined) return cached;
  const out = isPrivateIPv6Uncached(raw);
  if (_privateV6Cache.size >= IP_LONG_CACHE_MAX) _privateV6Cache.clear();
  _privateV6Cache.set(raw, out);
  return out;
}

/**
 * @param {string} ip
 * @returns {boolean}
 */
function isPrivateIPv6Uncached(ip) {
  const norm = ip.toLowerCase();
  // 展开形式：::1 loopback / :: unspecified / fe80::/10 link-local / fc00::/7 ULA
  if (norm === '::' || norm === '::1') return true;
  // fe80::/10 覆盖 fe80-febf，逐前缀 startsWith 会漏掉 fe81-fe8f
  if (/^fe[89ab]/.test(norm)) return true;
  if (/^f[cd][0-9a-f]{2}:/.test(norm)) return true; // ULA fc00::/7
  if (norm.startsWith('ff')) return true;           // multicast
  // IPv4-mapped，两种写法：
  //   点分形式 ::ffff:127.0.0.1
  //   十六进制段形式 ::ffff:7f00:1（Node URL 会把点分规范化成这种）
  const v4mapped = norm.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/);
  if (v4mapped) return isPrivateIPv4(v4mapped[1]);
  if (/^::ffff:[0-9a-f]{1,4}:[0-9a-f]{1,4}$/.test(norm)) {
    const segs = norm.match(/^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/);
    if (!segs) return true;
    const high = parseInt(segs[1], 16);
    const low = parseInt(segs[2], 16);
    const v4 = `${high >> 8}.${high & 0xFF}.${low >> 8}.${low & 0xFF}`;
    return isPrivateIPv4(v4);
  }
  // ::/96（IPv4 兼容，非 ::ffff: 映射）、NAT64 64:ff9b::/96、6to4 2002::/16
  // 把内嵌 IPv4 还原后再走 isPrivateIPv4。整段 64:ff9b: 前缀不能一刀切：
  // 公网 v4（64:ff9b::8.8.8.8）不是内网，::7f00:1 这种兼容地址才是。
  return embeddedPrivateV4(norm);
}

/**
 * 把 IPv6 展开成 8 个 16 位段；失败返回 null（调用方按「不是内嵌私网」处理）
 * @param {string} ip
 * @returns {number[]|null}
 */
function expandIPv6(ip) {
  let s = String(ip || '').toLowerCase().split('%')[0];
  const dotted = s.match(/^(.*:)(\d{1,3}(?:\.\d{1,3}){3})$/);
  if (dotted) {
    const p = dotted[2].split('.').map(Number);
    if (p.length !== 4 || p.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) return null;
    const hi = ((p[0] << 8) | p[1]).toString(16);
    const lo = ((p[2] << 8) | p[3]).toString(16);
    s = `${dotted[1]}${hi}:${lo}`;
  }
  const halves = s.split('::');
  if (halves.length > 2) return null;
  const head = halves[0] ? halves[0].split(':') : [];
  const tail = halves.length === 2 ? (halves[1] ? halves[1].split(':') : []) : [];
  if (halves.length === 1 && head.length !== 8) return null;
  const missing = 8 - head.length - tail.length;
  if (missing < 0) return null;
  const full = halves.length === 2 ? [...head, ...Array(missing).fill('0'), ...tail] : head;
  if (full.length !== 8) return null;
  const nums = full.map((h) => (/^[0-9a-f]{1,4}$/.test(h) ? parseInt(h, 16) : NaN));
  if (nums.some((n) => !Number.isInteger(n))) return null;
  return nums;
}

/**
 * @param {number} hi
 * @param {number} lo
 * @returns {string}
 */
function ipv4FromPair(hi, lo) {
  return `${(hi >> 8) & 0xff}.${hi & 0xff}.${(lo >> 8) & 0xff}.${lo & 0xff}`;
}

/** 过渡地址里的内嵌 IPv4 是否落在私网。无法展开则不在这里拦截。
 * @param {string} ip
 * @returns {boolean}
 */
function embeddedPrivateV4(ip) {
  const nums = expandIPv6(ip);
  if (!nums) return false;
  // ::/96 IPv4 兼容（前 96 位为 0）。::ffff:0:0/96 的第 6 段是 0xffff，不走这里。
  if (nums.slice(0, 6).every((n) => n === 0)) {
    return isPrivateIPv4(ipv4FromPair(nums[6], nums[7]));
  }
  // NAT64 well-known 64:ff9b::/96，只看内嵌的那 32 位
  if (nums[0] === 0x64 && nums[1] === 0xff9b
      && nums[2] === 0 && nums[3] === 0 && nums[4] === 0 && nums[5] === 0) {
    return isPrivateIPv4(ipv4FromPair(nums[6], nums[7]));
  }
  // 6to4 2002::/16，IPv4 在紧接着的 32 位
  if (nums[0] === 0x2002) {
    return isPrivateIPv4(ipv4FromPair(nums[1], nums[2]));
  }
  return false;
}

const HOST_CACHE_MAX = 2048;
const _normalizeHostCache = new Map();

/**
 * 归一化主机名为可判定的形式（处理十进制/十六进制/八进制 IP 编码）。
 * Node 的 URL 已把 2130706433 / 0x7f.0.0.1 / 0177.0.0.1 保留在 hostname 里，
 * dns.lookup 反而会解析它们——所以必须在这里先归一化。
 * 注意：URL.hostname 对 IPv6 字面量返回时已去掉方括号（如
 * [::ffff:127.0.0.1] → "::ffff:127.0.0.1"），因此不能只靠方括号识别
 * IPv6，含冒号的裸主机名也是 IPv6。
 * @param {string} hostname
 * @returns {string}
 */
function normalizeHost(hostname) {
  const raw = String(hostname);
  const cached = _normalizeHostCache.get(raw);
  if (cached !== undefined) return cached;
  const out = normalizeHostUncached(raw);
  if (_normalizeHostCache.size >= HOST_CACHE_MAX) _normalizeHostCache.clear();
  _normalizeHostCache.set(raw, out);
  return out;
}

/**
 * @param {string} hostname
 * @returns {string}
 */
function normalizeHostUncached(hostname) {
  const h = hostname.trim().toLowerCase();
  if (h.startsWith('[') && h.endsWith(']')) return h.slice(1, -1); // 显式 IPv6 字面量
  if (h.includes(':')) return h;                                   // 裸 IPv6（URL 已去括号）
  // 纯十进制整数 → IPv4
  if (h.length > 0 && h.length <= 10) {
    let allDigits = true;
    for (let i = 0; i < h.length; i++) {
      const c = h.charCodeAt(i);
      if (c < 48 || c > 57) { allDigits = false; break; }
    }
    if (allDigits) {
      const long = Number(h);
      if (long <= 0xFFFFFFFF) {
        return `${(long >>> 24) & 0xFF}.${(long >>> 16) & 0xFF}.${(long >>> 8) & 0xFF}.${long & 0xFF}`;
      }
    }
  }
  // 点分四段，每段可能是 十进制/十六进制(0x)/八进制(0开头) → 逐段归一化
  if (h.includes('.')) {
    const parts = h.split('.');
    if (parts.length === 4 && parts.every((p) => /^(0x[0-9a-f]+|0[0-7]*|\d{1,3})$/.test(p))) {
      const nums = parts.map((p) => {
        if (p.startsWith('0x')) return parseInt(p, 16);
        if (p.startsWith('0') && p.length > 1) return parseInt(p, 8);
        return parseInt(p, 10);
      });
      if (nums.every((n) => Number.isInteger(n) && n >= 0 && n <= 255)) return nums.join('.');
    }
  }
  return h;
}

/**
 * 校验单个主机名（已归一化）：字面量 IP 直接判定；域名走 DNS。
 * 返回 { ok, ips, reason }。ips 为解析到的全部 IP（供连接时固定）。
 * @param {string} hostname
 * @param {{dnsTimeoutMs?: number}} [opts]
 * @returns {Promise<{ok:boolean, reason?:string, ips?:string[]}>}
 */
async function resolveHostSafe(hostname, opts) {
  const host = normalizeHost(hostname);
  const dnsTimeoutMs = opts && Number(opts.dnsTimeoutMs) > 0
    ? Number(opts.dnsTimeoutMs)
    : DNS_LOOKUP_TIMEOUT_MS;

  const ver = net.isIP(host);
  if (ver === 4) {
    if (isPrivateIPv4(host)) return { ok: false, reason: `内网 IPv4 被拒绝: ${host}` };
    return { ok: true, ips: [host] };
  }
  if (ver === 6) {
    if (isPrivateIPv6(host)) return { ok: false, reason: `内网 IPv6 被拒绝: ${host}` };
    return { ok: true, ips: [host] };
  }

  // 域名：解析全部 A/AAAA 再逐个判定
  /** @type {string[]} */
  let ips = [];
  try {
    const records = await lookupAll(host, dnsTimeoutMs);
    ips = records.map((r) => r.address);
  } catch (e) {
    const err = /** @type {any} */ (e);
    return { ok: false, reason: `DNS 解析失败: ${host} (${err && (err.code || err.message)})` };
  }
  if (!ips.length) return { ok: false, reason: `域名无解析记录: ${host}` };

  for (const ip of ips) {
    const v = net.isIP(ip);
    const bad = v === 6 ? isPrivateIPv6(ip) : isPrivateIPv4(ip);
    if (bad) return { ok: false, reason: `域名 ${host} 解析到内网地址 ${ip}，已拒绝` };
  }
  return { ok: true, ips };
}

/**
 * 校验完整 URL 字符串。
 * 返回 { ok, url: URL 对象, ips, reason }。
 * @param {unknown} rawUrl
 * @param {{allowlist?: Set<string>|string[], skipPrivateCheck?: boolean, dnsTimeoutMs?: number}} [opts]
 * @returns {Promise<{ok:boolean, reason?:string, url?:URL, ips?:string[]}>}
 */
async function assertPublicHttpUrl(rawUrl, opts) {
  /** @type {URL} */
  let u;
  try {
    u = new URL(String(rawUrl));
  } catch (_e) {
    return { ok: false, reason: 'URL 格式无效' };
  }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') {
    return { ok: false, reason: `不允许的协议: ${u.protocol}` };
  }
  if (u.username || u.password) {
    return { ok: false, reason: '不允许携带 userinfo 的 URL' };
  }
  const hostCheck = await resolveHostSafe(u.hostname, opts);
  if (!hostCheck.ok) return { ok: false, reason: hostCheck.reason };
  return { ok: true, url: u, ips: hostCheck.ips };
}

/**
 * 是否为回环主机（127/8、::1、localhost）。注意与「内网」区分：RFC1918 局域网
 * NAS 不算回环 —— 回环上的 http 凭据不出本机，局域网明文 http 仍需用户授权。
 * 入参可为 URL.hostname（IPv6 带方括号亦可）或裸主机名。
 * @param {unknown} rawHost
 * @returns {boolean}
 */
function isLoopbackHost(rawHost) {
  const host = normalizeHost(String(rawHost || ''));
  if (!host) return false;
  if (host === 'localhost') return true;
  const ver = net.isIP(host);
  if (ver === 4) {
    const parts = host.split('.').map((/** @type {string} */ n) => Number(n));
    return parts.length === 4 && parts[0] === 127
      && parts.every((n) => Number.isInteger(n) && n >= 0 && n <= 255);
  }
  if (ver === 6) return host === '::1';
  return false;
}

// ── 用户自配端点策略（WebDAV 等）──────────────────────────────
// 与 assertPublicHttpUrl 的「必须公网」不同：WebDAV 同步服务器常常是用户自己的
// NAS / 局域网 / Tailscale / 本机回环，不能把 RFC1918、ULA、CGNAT、127/8 一刀切。
// 但云元数据地址、链路本地、未指定 / 组播 / 保留段永远不会是合法的用户存储服务器，
// 也是 SSRF 打内网与云凭据的最高价值目标 —— 这些即使在「允许私网」的端点策略下仍拒绝。
const FORBIDDEN_ENDPOINT_V4_CIDRS = [
  '0.0.0.0/8',        // 未指定 / 「本网络」，作为目的地址在部分系统上会连到本机
  '169.254.0.0/16',   // 链路本地 + 多数云厂商元数据 169.254.169.254
  '224.0.0.0/4',      // 组播
  '240.0.0.0/4',      // 保留（含有限广播 255.255.255.255）
];
// 落在「允许的私网大段」里、但本身是云元数据服务的精确地址：
const FORBIDDEN_ENDPOINT_V4_HOSTS = new Set([
  '100.100.100.200',  // 阿里云元数据（位于 CGNAT 100.64/10；Tailscale/CGNAS 也用该段，故只拦精确 IP）
]);
const FORBIDDEN_ENDPOINT_V6_HOSTS = new Set([
  'fd00:ec2::254',    // AWS 实例元数据 IPv6（位于 ULA fc00::/7；局域网 v6 NAS 也用该段，故只拦精确地址）
]);
const FORBIDDEN_ENDPOINT_V4_RANGES = /** @type {Array<{start:number,end:number}>} */ (
  FORBIDDEN_ENDPOINT_V4_CIDRS.map(cidrToRange).filter(Boolean)
);

/**
 * @param {string} ip
 * @returns {boolean}
 */
function isForbiddenEndpointIPv4(ip) {
  if (FORBIDDEN_ENDPOINT_V4_HOSTS.has(ip)) return true;
  const long = ipToLong(ip);
  if (long === null) return true; // 解析不了 fail-closed
  return FORBIDDEN_ENDPOINT_V4_RANGES.some((/** @type {{start:number,end:number}} */ r) => long >= r.start && long <= r.end);
}

/**
 * @param {string} ip
 * @returns {boolean}
 */
function isForbiddenEndpointIPv6(ip) {
  const norm = String(ip || '').toLowerCase().split('%')[0];
  if (!norm) return true;
  if (norm === '::1') return false;                // 回环放行（本机 WebDAV 代理）
  if (FORBIDDEN_ENDPOINT_V6_HOSTS.has(norm)) return true;
  if (norm === '::') return true;                  // 未指定地址（注意 ::1 回环已在上面放行）
  if (/^fe[89ab]/.test(norm)) return true;         // 链路本地 fe80::/10
  if (norm.startsWith('ff')) return true;          // 组播
  // IPv4-mapped：点分 ::ffff:a.b.c.d 与十六进制 ::ffff:hi:lo
  const mapped = norm.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/);
  if (mapped) return isForbiddenEndpointIPv4(mapped[1]);
  const mappedHex = norm.match(/^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/);
  if (mappedHex) {
    const hi = parseInt(mappedHex[1], 16);
    const lo = parseInt(mappedHex[2], 16);
    return isForbiddenEndpointIPv4(ipv4FromPair(hi, lo));
  }
  // 过渡地址内嵌的 v4（IPv4 兼容 ::a.b.c.d / NAT64 64:ff9b::/96 / 6to4 2002::/16）
  const nums = expandIPv6(norm);
  if (nums) {
    let v4 = null;
    if (nums.slice(0, 6).every((n) => n === 0)) {
      v4 = ipv4FromPair(nums[6], nums[7]);
    } else if (nums[0] === 0x64 && nums[1] === 0xff9b
      && nums[2] === 0 && nums[3] === 0 && nums[4] === 0 && nums[5] === 0) {
      v4 = ipv4FromPair(nums[6], nums[7]);
    } else if (nums[0] === 0x2002) {
      v4 = ipv4FromPair(nums[1], nums[2]);
    }
    if (v4) return isForbiddenEndpointIPv4(v4);
  }
  return false;
}

/**
 * 同步判定一个（可能是字面量 IP 的）主机名是否为端点策略禁止地址；纯域名返回 false（需 DNS）
 * @param {unknown} rawHost
 * @returns {boolean}
 */
function isForbiddenEndpointIP(rawHost) {
  const host = normalizeHost(String(rawHost || ''));
  const ver = net.isIP(host);
  if (ver === 4) return isForbiddenEndpointIPv4(host);
  if (ver === 6) return isForbiddenEndpointIPv6(host);
  return false;
}

/**
 * 用户自配端点（WebDAV）专用校验：协议 / userinfo 闸与公网策略一致，但解析后
 * 允许回环、RFC1918、ULA、CGNAT 与公网，只拒绝元数据 / 链路本地 / 保留段；
 * 返回的 ips 供调用方 makePinnedLookup 固定连接（闭合 DNS rebinding）。
 * @param {unknown} rawUrl
 * @param {{dnsTimeoutMs?: number}} [opts]
 * @returns {Promise<{ok:boolean, reason?:string, url?:URL, ips?:string[]}>}
 */
async function resolveUserEndpointSafe(rawUrl, opts) {
  /** @type {URL} */
  let u;
  try { u = new URL(String(rawUrl)); } catch (_e) { return { ok: false, reason: 'URL 格式无效' }; }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') {
    return { ok: false, reason: `不允许的协议: ${u.protocol}` };
  }
  if (u.username || u.password) {
    return { ok: false, reason: '同步地址不能包含 user:pass@ 用户信息，请把账号密码填到专用字段' };
  }
  const host = normalizeHost(u.hostname);
  const dnsTimeoutMs = opts && Number(opts.dnsTimeoutMs) > 0 ? Number(opts.dnsTimeoutMs) : DNS_LOOKUP_TIMEOUT_MS;
  const ver = net.isIP(host);
  /** @type {string[]} */
  let ips = [];
  if (ver === 4) {
    if (isForbiddenEndpointIPv4(host)) {
      return { ok: false, reason: `目标属于元数据/链路本地/保留地址，不允许作为同步服务器: ${host}` };
    }
    ips = [host];
  } else if (ver === 6) {
    if (isForbiddenEndpointIPv6(host)) {
      return { ok: false, reason: `目标属于元数据/链路本地/保留地址，不允许作为同步服务器: ${host}` };
    }
    ips = [host];
  } else {
    let records;
    try {
      records = await lookupAll(host, dnsTimeoutMs);
      ips = records.map((r) => r.address);
    } catch (e) {
      const err = /** @type {any} */ (e);
    return { ok: false, reason: `DNS 解析失败: ${host} (${err && (err.code || err.message)})` };
    }
    if (!ips.length) return { ok: false, reason: `域名无解析记录: ${host}` };
    for (const ip of ips) {
      const v = net.isIP(ip);
      const forbidden = v === 6 ? isForbiddenEndpointIPv6(ip) : isForbiddenEndpointIPv4(ip);
      if (forbidden) {
        return { ok: false, reason: `域名 ${host} 解析到元数据/链路本地/保留地址 ${ip}，已拒绝` };
      }
    }
  }
  return { ok: true, url: u, ips };
}

/**
 * 生成 https/http.request 可用的 lookup 定制项：
 * 连接阶段把 hostname 固定为已校验的 IP（选校验过的第一个），
 * SNI/Host 头仍用原域名。若连接时 DNS 又变卦（rebinding），
 * 因为 lookup 直接返回校验过的 IP，攻击面已闭合。
 * 注意：仅用于「以 IP 直连、Host 头带域名」的场景。调用方需同时
 * 设置 headers.Host 并把 servername 设为原域名（TLS SNI）。
 * @param {string[]} ips
 * @returns {(hostname:string, options:any, callback?:Function)=>void}
 */
function makePinnedLookup(ips) {
  // 只保留合法 IP，并让 IPv4 排在前面：Single 形态下优先连接 IPv4（部分网络
  // IPv6 不可达，首连会白白超时）；all 形态（Happy Eyeballs）下顺序即优先级。
  const entries = (ips || [])
    .map((ip) => ({ address: ip, family: net.isIP(ip) }))
    .filter((e) => e.family === 4 || e.family === 6)
    .sort((a, b) => (a.family === b.family ? 0 : a.family === 4 ? -1 : 1));

  /**
   * 按 family 过滤；过滤后为空则退回全部（宁可多试也不能一个都不给）
   * @param {Array<{address:string,family:number}>} list
   * @param {number} family
   * @returns {Array<{address:string,family:number}>}
   */
  function pickByFamily(list, family) {
    if (family !== 4 && family !== 6) return list;
    const filtered = list.filter((e) => e.family === family);
    return filtered.length ? filtered : list;
  }

  return function pinnedLookup(_hostname, options, callback) {
    if (typeof options === 'function') { callback = options; options = {}; }
    const opts = options || {};
    const cb = /** @type {any} */ (callback);

    if (!entries.length) {
      // 理论上不可达（assertPublicHttpUrl 已保证 ips 非空）；保守退回系统解析，
      // 由 dns.lookup 依据 opts.all 自行决定回调形态
      return /** @type {any} */ (dns).lookup(_hostname, opts, cb);
    }

    // Node 20+ 的 net 在 autoSelectFamily（Happy Eyeballs，默认开启）路径下会用
    // { all: true } 调用 lookup，并期望回调形如 (err, [{ address, family }])；
    // 而旧路径（含 Node 18）期望 (err, address, family)。两种形态都必须支持——
    // 只支持单值会让 Node 24 把字符串当数组解析，抛 ERR_INVALID_IP_ADDRESS。
    if (opts.all) {
      return cb(null, pickByFamily(entries, opts.family).slice());
    }
    const picked = pickByFamily(entries, opts.family)[0];
    if (!picked) return cb(new Error('no candidates'));
    return cb(null, picked.address, picked.family);
  };
}

module.exports = {
  resolveHostSafe,
  assertPublicHttpUrl,
  resolveUserEndpointSafe,
  isForbiddenEndpointIP,
  isLoopbackHost,
  makePinnedLookup,
  // 供单测使用
  _internal: {
    normalizeHost, isPrivateIPv4, isPrivateIPv6, ipToLong, DNS_LOOKUP_TIMEOUT_MS, expandIPv6,
    isForbiddenEndpointIPv4, isForbiddenEndpointIPv6,
  },
};
