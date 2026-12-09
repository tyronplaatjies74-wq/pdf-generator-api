import { Router } from 'express';
import express from 'express';
import { auth } from '../middleware/auth.middleware.js';
import { perIpLimit } from '../middleware/rateLimit.middleware.js';
import { validate, signupSchema, verifySchema, checkoutSchema } from '../middleware/validate.middleware.js';
import { createSignupToken, redeemSignupToken } from '../services/keys.service.js';
import { sendSignInEmail } from '../services/email.service.js';
import { createCheckoutSession, createPortalLink, verifySignature, handleEvent } from '../services/billing.service.js';
import { env, paystackEnabled } from '../config/env.js';
import { HttpError } from '../utils/httpError.js';
import { TIERS } from '../config/tiers.js';
import { logger } from '../utils/logger.js';

export const accountRouter = Router();

// Public: powers the pricing table on the landing page, so tiers.js stays the single source of truth.
accountRouter.get('/plans', (_req, res) =>
  res.json({ plans: Object.entries(TIERS).map(([id, t]) => ({ id, ...t })) }));

// Step 1: ask for a sign-in link. The answer is identical for new and existing emails,
// so this endpoint cannot be used to find out who has an account.
accountRouter.post('/signup', perIpLimit(5), validate(signupSchema), async (req, res, next) => {
  try {
    const token = createSignupToken(req.body.email);
    if (token) await sendSignInEmail(req.body.email, `${env.APP_URL}/verify.html#token=${token}`);
    res.status(202).json({
      message: 'If that address can receive email, a sign-in link is on its way. It expires in 15 minutes.',
    });
  } catch (err) {
    next(err);
  }
});

// Step 2: the link opens /verify.html, whose button calls this. The token is single-use.
accountRouter.post('/verify', perIpLimit(10), validate(verifySchema), (req, res, next) => {
  try {
    const result = redeemSignupToken(req.body.token);
    if (!result) throw new HttpError(400, 'invalid_token', 'This link is invalid or has expired. Please request a new one.');
    res.status(201).json({
      apiKey: result.key,
      tier: result.tier,
      rotated: result.rotated,
      note: result.rotated
        ? 'Your previous key no longer works. Store this key now; it cannot be shown again.'
        : 'Store this key now; it cannot be shown again.',
    });
  } catch (err) {
    next(err);
  }
});

accountRouter.post('/billing/checkout', auth, validate(checkoutSchema), async (req, res, next) => {
  try {
    res.json({ url: await createCheckoutSession(req.client, req.body.tier) });
  } catch (err) {
    next(err);
  }
});

// Update card details or cancel the subscription.
accountRouter.post('/billing/portal', auth, async (req, res, next) => {
  try {
    res.json({ url: await createPortalLink(req.client) });
  } catch (err) {
    next(err);
  }
});

// Mounted in app.js BEFORE express.json(): the signature is checked against the raw body.
export const webhookRouter = Router();
webhookRouter.post('/paystack', express.raw({ type: 'application/json' }), async (req, res) => {
  if (!paystackEnabled()) return res.status(501).end();
  if (!verifySignature(req.body, req.get('x-paystack-signature'))) {
    logger.warn('bad paystack signature');
    return res.status(400).send('Invalid signature');
  }
  try {
    await handleEvent(JSON.parse(req.body.toString('utf8')));
    res.sendStatus(200);
  } catch (err) {
    logger.error({ err }, 'paystack handler failed');
    res.status(500).end(); // Paystack will retry
  }
});
