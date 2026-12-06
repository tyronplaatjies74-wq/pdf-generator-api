import dns from 'node:dns/promises';
import net from 'node:net';
import { withPage } from './browserPool.service.js';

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

async function isSafeUrl(raw) {
  let u;
  try { u = new URL(raw); } catch { return false; }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') return false;
  const host = u.hostname.replace(/^\[|\]$/g, '');
  if (net.isIP(host)) return !isPrivateIp(host);
  try {
    const addrs = await dns.lookup(host, { all: true });
    return addrs.length > 0 && addrs.every((a) => !isPrivateIp(a.address));
  } catch {
    return false;
  }
}

const WATERMARK = `<div style="position:fixed;inset:0;display:flex;align-items:center;justify-content:center;
pointer-events:none;z-index:9999;font:700 72px sans-serif;color:rgba(0,0,0,.08);transform:rotate(-30deg)">SAMPLE · FREE TIER</div>`;

function addWatermark(html) {
  return /<\/body>/i.test(html) ? html.replace(/<\/body>/i, `${WATERMARK}</body>`) : html + WATERMARK;
}

// Matches the @page margin in templates/layouts/base.html
const DEFAULT_MARGIN = { top: '18mm', right: '16mm', bottom: '18mm', left: '16mm' };

export async function renderPdf({ html, options = {}, watermark = false }) {
  const source = watermark ? addWatermark(html) : html;

  // If the caller asks for a format or landscape, that must win over the CSS @page size.
  const useCssPageSize = !options.format && !options.landscape;

  return withPage(async (page) => {
    // Untrusted HTML: no scripts, and every network request is checked against SSRF rules.
    await page.setJavaScriptEnabled(false);
    await page.setRequestInterception(true);
    page.on('request', async (req) => {
      try {
        if (req.isInterceptResolutionHandled()) return;
        const url = req.url();
        const allowed = url.startsWith('data:') || url === 'about:blank' || (await isSafeUrl(url));
        // The page may have closed or the request been cancelled while we were checking it.
        if (req.isInterceptResolutionHandled()) return;
        if (allowed) await req.continue();
        else await req.abort('blockedbyclient');
      } catch {
        // Request already handled or page closed: nothing left to do, and it must not crash the process.
      }
    });

    await page.setContent(source, { waitUntil: 'networkidle0', timeout: 15000 });
    await page.emulateMediaType('print');

    const pdf = await page.pdf({
      format: options.format || 'A4',
      landscape: Boolean(options.landscape),
      printBackground: true,
      preferCSSPageSize: useCssPageSize,
      margin: useCssPageSize ? options.margin : { ...DEFAULT_MARGIN, ...options.margin },
    });
    return Buffer.from(pdf);
  });
}