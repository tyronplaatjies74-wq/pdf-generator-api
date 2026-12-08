import dns from 'node:dns';
import http from 'node:http';
import https from 'node:https';
import net from 'node:net';

const PRIVATE_V4 = [
  /^0\./, /^10\./, /^127\./, /^169\.254\./, /^172\.(1[6-9]|2\d|3[01])\./,
  /^192\.168\./, /^100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\./, /^192\.0\.0\./,
  /^198\.1[89]\./, /^2(2[4-9]|[3-5]\d)\./,
];

// Expands any valid IPv6 string into 8 numeric 16-bit groups.
function expandV6(ip) {
  let v = ip.toLowerCase().split('%')[0];
  if (v.includes('.')) {
    // embedded dotted IPv4 (e.g. ::ffff:127.0.0.1) -> two hex groups
    const i = v.lastIndexOf(':');
    const p = v.slice(i + 1).split('.').map(Number);
    v = `${v.slice(0, i + 1)}${((p[0] << 8) | p[1]).toString(16)}:${((p[2] << 8) | p[3]).toString(16)}`;
  }
  const [head, tail] = v.split('::');
  const h = head ? head.split(':') : [];
  const t = tail === undefined ? [] : tail ? tail.split(':') : [];
  const fill = tail === undefined ? 0 : 8 - h.length - t.length;
  return [...h, ...Array(fill).fill('0'), ...t].map((x) => parseInt(x, 16));
}

const v4From = (hi, lo) => `${hi >> 8}.${hi & 255}.${lo >> 8}.${lo & 255}`;

export function isPrivateIp(ip) {
  if (net.isIPv4(ip)) return PRIVATE_V4.some((r) => r.test(ip));
  if (!net.isIPv6(ip)) return true; // unknown format: block

  const g = expandV6(ip);
  const firstFiveZero = g.slice(0, 5).every((x) => x === 0);

  // ::, ::1, IPv4-compatible (::a.b.c.d) and IPv4-mapped (::ffff:a.b.c.d, incl. the ::ffff:7f00:1 form)
  if (firstFiveZero && (g[5] === 0 || g[5] === 0xffff)) return isPrivateIp(v4From(g[6], g[7]));
  // NAT64 64:ff9b::/96
  if (g[0] === 0x64 && g[1] === 0xff9b && g.slice(2, 6).every((x) => x === 0)) return isPrivateIp(v4From(g[6], g[7]));
  // 6to4 2002::/16 embeds an IPv4 address
  if (g[0] === 0x2002) return isPrivateIp(v4From(g[1], g[2]));

  if ((g[0] & 0xfe00) === 0xfc00) return true; // unique local fc00::/7
  if ((g[0] & 0xffc0) === 0xfe80) return true; // link-local fe80::/10
  if ((g[0] & 0xffc0) === 0xfec0) return true; // site-local fec0::/10
  if (g[0] >> 8 === 0xff) return true; // multicast ff00::/8
  return false;
}

export class BlockedError extends Error {
  constructor(message) {
    super(message);
    this.name = 'BlockedError';
  }
}

const MAX_REDIRECTS = 5;
const MAX_BYTES = 10 * 1024 * 1024;
const TIMEOUT_MS = 10_000;
const USER_AGENT = 'Mozilla/5.0 (compatible; PDFRenderer/1.0)';

/**
 * A DNS lookup that is used for the actual connection. The address that passes the check is the
 * address that gets connected to, so a hostile DNS server cannot answer safely for the check and
 * with an internal address a moment later (DNS rebinding).
 */
function makeLookup(isPrivate, resolver) {
  return (hostname, options, cb) => {
    if (typeof options === 'function') {
      cb = options;
      options = {};
    }
    resolver(hostname, { all: true }, (err, addrs) => {
      if (err) return cb(err);
      if (!addrs.length || addrs.some((a) => isPrivate(a.address))) {
        return cb(new BlockedError(`blocked address for ${hostname}`));
      }
      if (options.all) return cb(null, addrs);
      cb(null, addrs[0].address, addrs[0].family);
    });
  };
}

function requestOnce(url, { headers, lookup, maxBytes, remaining }) {
  return new Promise((resolve, reject) => {
    let settled = false;
    const finish = (fn, value) => {
      if (settled) return;
      settled = true;
      fn(value);
    };

    const lib = url.protocol === 'https:' ? https : http;
    const req = lib.request(
      url,
      { method: 'GET', headers, lookup, agent: false, signal: AbortSignal.timeout(remaining) },
      (res) => {
        const chunks = [];
        let size = 0;
        res.on('data', (chunk) => {
          size += chunk.length;
          if (size > maxBytes) {
            finish(reject, new Error('response too large'));
            return req.destroy();
          }
          chunks.push(chunk);
        });
        res.on('end', () => finish(resolve, { status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks) }));
        res.on('error', (err) => finish(reject, err));
        res.on('close', () => finish(reject, new Error('connection closed early')));
      },
    );
    req.on('error', (err) => finish(reject, err));
    req.end();
  });
}

/**
 * Fetches a public http(s) URL. Every hop (including redirects) is checked, and the connection is
 * made to the exact address that was checked. Throws BlockedError for private or internal targets.
 */
export async function fetchPinned(rawUrl, options = {}) {
  const {
    headers = {},
    isPrivate = isPrivateIp,
    resolver = dns.lookup,
    maxBytes = MAX_BYTES,
    timeoutMs = TIMEOUT_MS,
  } = options;
  const lookup = makeLookup(isPrivate, resolver);
  const deadline = Date.now() + timeoutMs;
  let url = new URL(rawUrl);

  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    if (url.protocol !== 'http:' && url.protocol !== 'https:') throw new BlockedError('protocol not allowed');
    const host = url.hostname.replace(/^\[|\]$/g, '');
    if (net.isIP(host) && isPrivate(host)) throw new BlockedError('private address');

    const remaining = deadline - Date.now();
    if (remaining <= 0) throw new Error('timeout');

    const res = await requestOnce(url, {
      headers: { 'user-agent': USER_AGENT, ...headers },
      lookup,
      maxBytes,
      remaining,
    });
    const location = res.headers.location;
    if (res.status >= 300 && res.status < 400 && location) {
      url = new URL(location, url);
      continue;
    }
    return res;
  }
  throw new Error('too many redirects');
}
