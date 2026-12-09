import crypto from 'node:crypto';
import { env, paystackEnabled } from '../config/env.js';
import { TIERS } from '../config/tiers.js';
import { HttpError } from '../utils/httpError.js';
import { db } from './db.service.js';
import { setStripeCustomer, setTier } from './keys.service.js';
import { logger } from '../utils/logger.js';

// Note: the api_keys columns stripe_customer_id / stripe_subscription_id are reused to hold the
// Paystack customer code and subscription code (renaming them would need a database migration).

const API = 'https://api.paystack.co';

async function paystack(method, path, body) {
  let res;
  try {
    res = await fetch(`${API}${path}`, {
      method,
      headers: { Authorization: `Bearer ${env.PAYSTACK_SECRET_KEY}`, 'Content-Type': 'application/json' },
      body: body ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(10_000),
    });
  } catch (err) {
    logger.error({ err }, 'paystack request failed');
    throw new HttpError(502, 'payment_provider_error', 'Could not reach the payment provider. Please try again.');
  }
  const json = await res.json().catch(() => ({}));
  if (!res.ok || !json.status) {
    logger.error({ status: res.status, message: json.message, path }, 'paystack rejected the request');
    throw new HttpError(502, 'payment_provider_error', 'The payment provider could not complete that request.');
  }
  return json.data;
}

const planToTier = () => Object.fromEntries(Object.entries(env.PAYSTACK_PLANS).map(([tier, code]) => [code, tier]));

export async function createCheckoutSession(client, tier) {
  if (!paystackEnabled()) throw new HttpError(501, 'billing_disabled', 'Billing is not configured');
  const plan = env.PAYSTACK_PLANS[tier];
  if (!plan) throw new HttpError(400, 'invalid_tier', 'Unknown tier');
  if (client.tier !== 'free' && client.stripe_subscription_id) {
    throw new HttpError(409, 'already_subscribed', 'You already have a paid plan. Cancel it through /v1/billing/portal before choosing another.');
  }

  const data = await paystack('POST', '/transaction/initialize', {
    email: client.email,
    // With a plan code, Paystack charges the plan's own amount; this value is required by the API.
    amount: TIERS[tier].priceZar * 100,
    currency: 'ZAR',
    plan,
    callback_url: `${env.APP_URL}/billing/success/`,
    metadata: { key_id: client.id, tier },
  });
  return data.authorization_url;
}

// A link where the customer can update their card or cancel their subscription.
export async function createPortalLink(client) {
  if (!paystackEnabled()) throw new HttpError(501, 'billing_disabled', 'Billing is not configured');
  if (!client.stripe_subscription_id) throw new HttpError(400, 'no_subscription', 'You do not have a paid plan');
  const data = await paystack('GET', `/subscription/${encodeURIComponent(client.stripe_subscription_id)}/manage/link`);
  return data.link;
}

export function verifySignature(rawBody, signature) {
  if (!signature || !env.PAYSTACK_SECRET_KEY) return false;
  const expected = crypto.createHmac('sha512', env.PAYSTACK_SECRET_KEY).update(rawBody).digest('hex');
  const a = Buffer.from(expected);
  const b = Buffer.from(String(signature));
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

const byCustomer = (code) => db().prepare('SELECT * FROM api_keys WHERE stripe_customer_id = ?').get(code);
const byEmail = (email) => db().prepare('SELECT * FROM api_keys WHERE email = ?').get(String(email).toLowerCase());
const bySubscription = (code) => db().prepare('SELECT * FROM api_keys WHERE stripe_subscription_id = ?').get(code);

/**
 * Events can arrive in any order and more than once, so every handler only sets state and
 * can safely run twice. The account is found by Paystack customer code first, then by email
 * (the email we sent when starting the checkout).
 */
export async function handleEvent(event) {
  const d = event.data || {};
  switch (event.type ?? event.event) {
    case 'charge.success': {
      const keyId = d.metadata?.key_id;
      if (keyId && d.customer?.customer_code) setStripeCustomer(keyId, d.customer.customer_code);
      break;
    }
    case 'subscription.create': {
      const tier = planToTier()[d.plan?.plan_code];
      const account = byCustomer(d.customer?.customer_code) || (d.customer?.email && byEmail(d.customer.email));
      if (!tier || !account) {
        logger.warn({ plan: d.plan?.plan_code, found: Boolean(account) }, 'subscription.create could not be matched');
        break;
      }
      setTier({ keyId: account.id, customerId: d.customer.customer_code, tier, subscriptionId: d.subscription_code });
      break;
    }
    case 'subscription.disable': {
      // Only downgrade if this is the subscription the account is currently on.
      const account = bySubscription(d.subscription_code);
      if (account) setTier({ keyId: account.id, tier: 'free', subscriptionId: null });
      break;
    }
    default:
      logger.debug({ type: event.event }, 'ignored paystack event');
  }
}
