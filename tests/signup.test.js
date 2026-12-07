import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';

process.env.NODE_ENV = 'test';
process.env.DATABASE_PATH = ':memory:';

const { createApp } = await import('../src/app.js');
const { db, closeDb } = await import('../src/services/db.service.js');
const { outbox } = await import('../src/services/email.service.js');
const { createSignupToken } = await import('../src/services/keys.service.js');

let server, base;

before(() => {
  db();
  server = createApp().listen(0);
  base = `http://127.0.0.1:${server.address().port}`;
});

after(() => {
  server.close();
  closeDb();
});

const json = (path, body) =>
  fetch(`${base}${path}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
const tokenFrom = (msg) => msg.link.split('#token=')[1];
const usage = (key) => fetch(`${base}/v1/pdf/usage`, { headers: { 'x-api-key': key } });

let firstKey;

test('signup sends a link and creates no key until the link is used', async () => {
  const res = await json('/v1/signup', { email: 'Ana@Example.com' });
  assert.equal(res.status, 202);
  assert.equal((await res.json()).apiKey, undefined);
  assert.equal(outbox.at(-1).to, 'Ana@Example.com');
  assert.match(outbox.at(-1).link, /\/verify\.html#token=[A-Za-z0-9_-]{43}$/);
  assert.equal(db().prepare('SELECT COUNT(*) AS n FROM api_keys').get().n, 0);
});

test('the link gives a working key, once', async () => {
  const token = tokenFrom(outbox.at(-1));
  const res = await json('/v1/verify', { token });
  assert.equal(res.status, 201);
  const body = await res.json();
  assert.equal(body.tier, 'free');
  assert.equal(body.rotated, false);
  firstKey = body.apiKey;
  assert.equal((await usage(firstKey)).status, 200);

  assert.equal((await json('/v1/verify', { token })).status, 400); // already used
});

test('signing in again replaces the old key, and the answer reveals nothing', async () => {
  const existing = await json('/v1/signup', { email: 'ana@example.com' });
  const brandNew = await json('/v1/signup', { email: 'new@example.com' });
  assert.equal(existing.status, 202);
  assert.deepEqual(await existing.json(), await brandNew.json()); // same answer either way

  const res = await json('/v1/verify', { token: tokenFrom(outbox.find((m) => m.to === 'ana@example.com')) });
  const body = await res.json();
  assert.equal(body.rotated, true);
  assert.equal((await usage(firstKey)).status, 401);
  assert.equal((await usage(body.apiKey)).status, 200);
});

test('malformed, unknown and expired tokens are rejected', async () => {
  assert.equal((await json('/v1/verify', { token: 'short' })).status, 400);
  assert.equal((await json('/v1/verify', { token: 'a'.repeat(43) })).status, 400);

  const token = createSignupToken('late@example.com');
  db().prepare('UPDATE signup_tokens SET expires_at = 1').run();
  assert.equal((await json('/v1/verify', { token })).status, 400);
});

test('one address cannot be flooded with links', () => {
  const tokens = [1, 2, 3, 4].map(() => createSignupToken('flood@example.com'));
  assert.equal(tokens.filter(Boolean).length, 3);
  assert.equal(tokens[3], null);
});