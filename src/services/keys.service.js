import crypto from 'node:crypto';
import { db } from './db.service.js';

const hash = (value) => crypto.createHash('sha256').update(value).digest('hex');

const TOKEN_TTL_MS = 15 * 60 * 1000;
const MAX_LINKS_PER_EMAIL_PER_HOUR = 3;

const newKey = () => 'pk_live_' + crypto.randomBytes(24).toString('base64url');

export function createKey({ email, tier = 'free' }) {
  const key = newKey();
  const id = crypto.randomUUID();
  db()
    .prepare('INSERT INTO api_keys (id, key_hash, key_prefix, email, tier) VALUES (?, ?, ?, ?, ?)')
    .run(id, hash(key), key.slice(0, 12), email.toLowerCase(), tier);
  return { id, key, tier };
}

// Replaces the key of an existing account. The old key stops working immediately.
export function rotateKey(id) {
  const key = newKey();
  db().prepare('UPDATE api_keys SET key_hash = ?, key_prefix = ? WHERE id = ?').run(hash(key), key.slice(0, 12), id);
  return key;
}

export function findByKey(key) {
  return db().prepare('SELECT * FROM api_keys WHERE key_hash = ? AND active = 1').get(hash(key));
}

export function findByEmail(email) {
  return db().prepare('SELECT * FROM api_keys WHERE email = ?').get(email.toLowerCase());
}

/**
 * Creates a one-time sign-in token for an email address. Returns the raw token (only its hash is stored),
 * or null if this address already asked for too many links in the last hour.
 */
export function createSignupToken(email) {
  const addr = email.toLowerCase();
  const now = Date.now();
  db().prepare('DELETE FROM signup_tokens WHERE expires_at < ?').run(now - 24 * 60 * 60 * 1000);
  const { n } = db()
    .prepare('SELECT COUNT(*) AS n FROM signup_tokens WHERE email = ? AND created_at > ?')
    .get(addr, now - 60 * 60 * 1000);
  if (n >= MAX_LINKS_PER_EMAIL_PER_HOUR) return null;

  const token = crypto.randomBytes(32).toString('base64url');
  db()
    .prepare('INSERT INTO signup_tokens (token_hash, email, expires_at, created_at) VALUES (?, ?, ?, ?)')
    .run(hash(token), addr, now + TOKEN_TTL_MS, now);
  return token;
}

/**
 * Redeems a token once. New email -> creates a free account. Existing email -> replaces that account's key.
 * Returns { key, tier, rotated } or null when the token is unknown, used, expired, or the account is disabled.
 */
export function redeemSignupToken(token) {
  const run = db().transaction((tok) => {
    const row = db().prepare('SELECT * FROM signup_tokens WHERE token_hash = ?').get(hash(tok));
    if (!row || row.used_at || row.expires_at < Date.now()) return null;

    const claimed = db()
      .prepare('UPDATE signup_tokens SET used_at = ? WHERE token_hash = ? AND used_at IS NULL')
      .run(Date.now(), row.token_hash);
    if (claimed.changes !== 1) return null;

    const existing = findByEmail(row.email);
    if (!existing) {
      const { key, tier } = createKey({ email: row.email });
      return { key, tier, rotated: false };
    }
    if (!existing.active) return null;
    return { key: rotateKey(existing.id), tier: existing.tier, rotated: true };
  });
  return run(token);
}

export function setStripeCustomer(id, customerId) {
  db().prepare('UPDATE api_keys SET stripe_customer_id = ? WHERE id = ?').run(customerId, id);
}

export function setTier({ keyId, customerId, tier, subscriptionId }) {
  if (keyId) {
    db().prepare('UPDATE api_keys SET tier = ?, stripe_subscription_id = ?, stripe_customer_id = COALESCE(?, stripe_customer_id) WHERE id = ?')
      .run(tier, subscriptionId ?? null, customerId ?? null, keyId);
  } else if (customerId) {
    db().prepare('UPDATE api_keys SET tier = ?, stripe_subscription_id = ? WHERE stripe_customer_id = ?')
      .run(tier, subscriptionId ?? null, customerId);
  }
}