import { withPage } from './browserPool.service.js';
import { fetchPinned, isPrivateIp } from './safeFetch.service.js';

export { isPrivateIp };

/**
 * Handles every network request the page makes. Chrome never connects to the network itself:
 * we fetch the resource through fetchPinned (public addresses only, connection pinned to the
 * checked address) and hand the result to the page.
 */
export async function handleRequest(req, fetcher = fetchPinned) {
  try {
    if (req.isInterceptResolutionHandled()) return;
    const url = req.url();
    if (url.startsWith('data:') || url === 'about:blank') return await req.continue();
    if (req.method() !== 'GET') return await req.abort('blockedbyclient');

    const res = await fetcher(url, { headers: { accept: req.headers().accept || '*/*' } });
    if (req.isInterceptResolutionHandled()) return;

    const headers = {};
    if (res.headers['access-control-allow-origin']) headers['access-control-allow-origin'] = res.headers['access-control-allow-origin'];
    await req.respond({ status: res.status, contentType: res.headers['content-type'], headers, body: res.body });
  } catch {
    // Blocked, failed, already handled or page closed: the resource simply does not load.
    try {
      if (!req.isInterceptResolutionHandled()) await req.abort('blockedbyclient');
    } catch {
      /* page already gone */
    }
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
    page.on('request', (req) => handleRequest(req));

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
