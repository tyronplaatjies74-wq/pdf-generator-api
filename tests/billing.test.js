import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';

process.env.NODE_ENV = 'test';
process.env.DATABASE_PATH = ':memory:';
process.env.PAYSTACK_SECRET_KEY = 'sk_test_secret';
process.env.PAYSTACK_PLAN_STARTER = 'PLN_starter';
process.env.PAYSTACK_PLAN_PRO = 'PLN_pro';
process.env.PAYSTACK_PLAN_BUSINESS = 'PLN_business';
process.env.APP_URL = 'https://api.example.com';

const { createApp } = await import('../src/app.js');
const { env } = await import('../src/config/env.js');
const { TIERS } = await import('../src/config/tiers.js');
const { db, closeDb } = await import('../src/services/db.service.js');
const { outbox } = await import('../src/services/email.service.js');

let server, base;
const realFetch = globalThis.fetch;
const paystackCalls = [];
let paystackReply = {};

before(() => {
  db();
  server = createApp().listen(0);
  base = `http://127.0.0.1:${server.address().port}`;
  // Intercept only calls to Paystack; everything else (our own app) goes through.
  globalThis.fetch = (url, opts) => {
    if (!String(url).startsWith('https://api.paystack.co')) return realFetch(url, opts);
    paystackCalls.push({ url: String(url), method: opts?.method, headers: opts?.headers, body: opts?.body && JSON.parse(opts.body) });
    return Promise.resolve(new Response(JSON.stringify(paystackReply), { status: 200, headers: { 'content-type': 'application/json' } }));
  };
});

after(() => {
  globalThis.fetch = realFetch;
  server.close();
  closeDb();
});

const json = (path, body, headers = {}) =>
  realFetch(`${base}${path}`, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body) });

async function newAccount(email) {
  await json('/v1/signup', { email });
  const token = outbox.filter((m) => m.to === email).at(-1).link.split('#token=')[1];
  return (await (await json('/v1/verify', { token })).json()).apiKey;
}

const usage = async (key) => (await realFetch(`${base}/v1/pdf/usage`, { headers: { 'x-api-key': key } })).json();

function webhook(event, { secret = env.PAYSTACK_SECRET_KEY, signature } = {}) {
  const body = JSON.stringify(event);
  const sig = signature ?? crypto.createHmac('sha512', secret).update(body).digest('hex');
  return realFetch(`${base}/webhooks/paystack`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-paystack-signature': sig }, body });
}

const subscriptionCreate = (customer, plan, sub) => ({
  event: 'subscription.create',
  data: { subscription_code: sub, status: 'active', plan: { plan_code: plan }, customer },
});

let key, keyId;

test('checkout starts a Paystack transaction with the plan, rand amount and our account id', async () => {
  key = await newAccount('ana@example.com');
  keyId = db().prepare('SELECT id FROM api_keys WHERE email = ?').get('ana@example.com').id;
  paystackReply = { status: true, data: { authorization_url: 'https://checkout.paystack.com/abc', reference: 'ref1' } };

  const res = await json('/v1/billing/checkout', { tier: 'starter' }, { 'x-api-key': key });
  assert.equal(res.status, 200);
  assert.equal((await res.json()).url, 'https://checkout.paystack.com/abc');

  const call = paystackCalls.at(-1);
  assert.equal(call.url, 'https://api.paystack.co/transaction/initialize');
  assert.equal(call.headers.Authorization, 'Bearer sk_test_secret');
  assert.deepEqual(call.body, {
    email: 'ana@example.com', amount: TIERS.starter.priceZar * 100, currency: 'ZAR', plan: 'PLN_starter',
    callback_url: 'https://api.example.com/billing/success/', metadata: { key_id: keyId, tier: 'starter' },
  });
});

test('billing reports 501 when it is not configured', async () => {
  const saved = env.PAYSTACK_SECRET_KEY;
  env.PAYSTACK_SECRET_KEY = '';
  try {
    assert.equal((await json('/v1/billing/checkout', { tier: 'pro' }, { 'x-api-key': key })).status, 501);
    assert.equal((await webhook({ event: 'x' })).status, 501);
  } finally {
    env.PAYSTACK_SECRET_KEY = saved;
  }
});

test('webhooks without a valid signature are rejected', async () => {
  assert.equal((await webhook({ event: 'subscription.create' }, { signature: 'nope' })).status, 400);
  assert.equal((await webhook({ event: 'subscription.create' }, { secret: 'someone-elses-key' })).status, 400);
  assert.equal((await usage(key)).tier, 'free');
});

test('a paid subscription upgrades the plan, and repeated delivery is harmless', async () => {
  const customer = { customer_code: 'CUS_ana', email: 'ana@example.com' };
  assert.equal((await webhook({ event: 'charge.success', data: { customer, metadata: { key_id: keyId } } })).status, 200);
  assert.equal((await webhook(subscriptionCreate(customer, 'PLN_starter', 'SUB_1'))).status, 200);
  assert.equal((await webhook(subscriptionCreate(customer, 'PLN_starter', 'SUB_1'))).status, 200); // retry

  const u = await usage(key);
  assert.equal(u.tier, 'starter');
  assert.equal(u.limit, 2000);
});

test('subscription.create arriving before charge.success still finds the account by email', async () => {
  const other = await newAccount('ben@example.com');
  await webhook(subscriptionCreate({ customer_code: 'CUS_ben', email: 'Ben@Example.com' }, 'PLN_pro', 'SUB_2'));
  assert.equal((await usage(other)).tier, 'pro');
});

test('an unknown plan changes nothing', async () => {
  const third = await newAccount('cy@example.com');
  await webhook(subscriptionCreate({ customer_code: 'CUS_cy', email: 'cy@example.com' }, 'PLN_unknown', 'SUB_3'));
  assert.equal((await usage(third)).tier, 'free');
});

test('a subscribed account cannot start a second subscription', async () => {
  const res = await json('/v1/billing/checkout', { tier: 'pro' }, { 'x-api-key': key });
  assert.equal(res.status, 409);
  assert.equal((await res.json()).error, 'already_subscribed');
});

test('the portal link comes from Paystack for the current subscription', async () => {
  paystackReply = { status: true, data: { link: 'https://paystack.com/manage/xyz' } };
  const res = await json('/v1/billing/portal', {}, { 'x-api-key': key });
  assert.equal((await res.json()).url, 'https://paystack.com/manage/xyz');
  assert.equal(paystackCalls.at(-1).url, 'https://api.paystack.co/subscription/SUB_1/manage/link');
});

test('cancelling an old subscription does not downgrade the current one; cancelling the current one does', async () => {
  await webhook({ event: 'subscription.disable', data: { subscription_code: 'SUB_OLD' } });
  assert.equal((await usage(key)).tier, 'starter');

  await webhook({ event: 'subscription.disable', data: { subscription_code: 'SUB_1' } });
  assert.equal((await usage(key)).tier, 'free');
});

test('a Paystack failure is reported without leaking details', async () => {
  const saved = globalThis.fetch;
  globalThis.fetch = (url, opts) =>
    String(url).startsWith('https://api.paystack.co')
      ? Promise.resolve(new Response(JSON.stringify({ status: false, message: 'Invalid key' }), { status: 401 }))
      : saved(url, opts);
  try {
    const res = await json('/v1/billing/checkout', { tier: 'pro' }, { 'x-api-key': key });
    assert.equal(res.status, 502);
    assert.equal((await res.json()).error, 'payment_provider_error');
  } finally {
    globalThis.fetch = saved;
  }
});