import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';

const { fetchPinned, BlockedError } = await import('../src/services/safeFetch.service.js');
const { handleRequest } = await import('../src/services/pdf.service.js');

let server, port, lastHost;

before(async () => {
  server = http.createServer((req, res) => {
    lastHost = req.headers.host;
    if (req.url === '/redirect-private') {
      res.writeHead(302, { Location: 'http://10.0.0.1/secret' });
      return res.end();
    }
    res.writeHead(200, { 'content-type': 'text/plain' });
    res.end('hello world');
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  port = server.address().port;
});

after(() => server.close());

const allowAll = () => false;

test('blocks private targets by default (hostname and IP literal)', async () => {
  await assert.rejects(fetchPinned(`http://localhost:${port}/`), BlockedError);
  await assert.rejects(fetchPinned(`http://127.0.0.1:${port}/`), BlockedError);
  await assert.rejects(fetchPinned('ftp://example.com/'), BlockedError);
});

test('fetches when the address is allowed', async () => {
  const res = await fetchPinned(`http://127.0.0.1:${port}/`, { isPrivate: allowAll });
  assert.equal(res.status, 200);
  assert.equal(res.body.toString(), 'hello world');
});

test('connects to the address it checked and resolves the name only once (DNS rebinding)', async () => {
  let calls = 0;
  // First answer is the local test server; a rebinding attacker's second answer would be internal.
  const resolver = (_host, _opts, cb) => {
    calls++;
    cb(null, [{ address: calls === 1 ? '127.0.0.1' : '10.0.0.1', family: 4 }]);
  };
  const isPrivate = (ip) => ip === '10.0.0.1';
  const res = await fetchPinned(`http://rebind.test:${port}/`, { resolver, isPrivate });
  assert.equal(res.status, 200);
  assert.equal(calls, 1);
  assert.equal(lastHost, `rebind.test:${port}`);
});

test('blocks a hostname that resolves to a private address', async () => {
  const resolver = (_host, _opts, cb) => cb(null, [{ address: '10.0.0.1', family: 4 }]);
  await assert.rejects(fetchPinned('http://evil.test/', { resolver }), BlockedError);
});

test('blocks redirects to private addresses', async () => {
  const isPrivate = (ip) => ip !== '127.0.0.1';
  await assert.rejects(fetchPinned(`http://127.0.0.1:${port}/redirect-private`, { isPrivate }), BlockedError);
});

test('rejects oversized responses', async () => {
  await assert.rejects(fetchPinned(`http://127.0.0.1:${port}/`, { isPrivate: allowAll, maxBytes: 5 }));
});

function fakeRequest(url, { method = 'GET' } = {}) {
  const calls = [];
  return {
    calls,
    isInterceptResolutionHandled: () => false,
    url: () => url,
    method: () => method,
    headers: () => ({ accept: 'image/*' }),
    continue: async () => calls.push(['continue']),
    abort: async (reason) => calls.push(['abort', reason]),
    respond: async (r) => calls.push(['respond', r.status, r.body.toString()]),
  };
}

test('page requests: data URLs pass, other methods are refused', async () => {
  const data = fakeRequest('data:text/plain,hi');
  await handleRequest(data, async () => assert.fail('should not fetch'));
  assert.deepEqual(data.calls, [['continue']]);

  const post = fakeRequest('http://example.com/', { method: 'POST' });
  await handleRequest(post, async () => assert.fail('should not fetch'));
  assert.deepEqual(post.calls, [['abort', 'blockedbyclient']]);
});

test('page requests: allowed resources are served, blocked ones are aborted', async () => {
  const ok = fakeRequest('http://example.com/logo.png');
  await handleRequest(ok, async () => ({ status: 200, headers: { 'content-type': 'image/png' }, body: Buffer.from('png') }));
  assert.deepEqual(ok.calls, [['respond', 200, 'png']]);

  const blocked = fakeRequest('http://169.254.169.254/latest/meta-data');
  await handleRequest(blocked, (url) => fetchPinned(url));
  assert.deepEqual(blocked.calls, [['abort', 'blockedbyclient']]);
});
