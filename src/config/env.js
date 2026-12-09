const bool = (v, d) => (v === undefined || v === '' ? d : v === 'true');
const int = (v, d) => (v === undefined || v === '' ? d : parseInt(v, 10));

const e = process.env;

export const env = {
  NODE_ENV: e.NODE_ENV || 'development',
  PORT: int(e.PORT, 3000),
  LOG_LEVEL: e.LOG_LEVEL || 'info',
  DATABASE_PATH: e.DATABASE_PATH || './data/app.db',

  CHROME_PATH: e.CHROME_PATH || undefined,
  CHROME_NO_SANDBOX: bool(e.CHROME_NO_SANDBOX, false),
  BROWSER_POOL_SIZE: int(e.BROWSER_POOL_SIZE, 2),
  BROWSER_RECYCLE_AFTER: int(e.BROWSER_RECYCLE_AFTER, 200),
  MAX_CONCURRENT_RENDERS: int(e.MAX_CONCURRENT_RENDERS, 6),
  RENDER_TIMEOUT_MS: int(e.RENDER_TIMEOUT_MS, 20000),
  QUEUE_TIMEOUT_MS: int(e.QUEUE_TIMEOUT_MS, 10000),

  // Paystack (card payments in rand). Billing routes return 501 until the key and plan codes are set.
  PAYSTACK_SECRET_KEY: e.PAYSTACK_SECRET_KEY || '',
  PAYSTACK_PLANS: {
    starter: e.PAYSTACK_PLAN_STARTER || '',
    pro: e.PAYSTACK_PLAN_PRO || '',
    business: e.PAYSTACK_PLAN_BUSINESS || '',
  },

  // Public base URL used in sign-in emails. Never taken from request headers.
  APP_URL: (e.APP_URL || `http://localhost:${int(e.PORT, 3000)}`).replace(/\/+$/, ''),
  RESEND_API_KEY: e.RESEND_API_KEY || '',
  EMAIL_FROM: e.EMAIL_FROM || '',
};

export function validateEnv() {
  const errors = [];
  for (const k of ['PORT', 'BROWSER_POOL_SIZE', 'BROWSER_RECYCLE_AFTER', 'MAX_CONCURRENT_RENDERS', 'RENDER_TIMEOUT_MS', 'QUEUE_TIMEOUT_MS']) {
    if (!Number.isInteger(env[k]) || env[k] <= 0) errors.push(`${k} must be a positive integer`);
  }
  if (env.PAYSTACK_SECRET_KEY) {
    for (const [tier, code] of Object.entries(env.PAYSTACK_PLANS)) {
      if (!code) errors.push(`PAYSTACK_PLAN_${tier.toUpperCase()} is required when PAYSTACK_SECRET_KEY is set`);
    }
    if (!e.APP_URL) errors.push('APP_URL is required when PAYSTACK_SECRET_KEY is set (customers return to it after paying)');
  }
  if (env.RESEND_API_KEY) {
    if (!env.EMAIL_FROM) errors.push('EMAIL_FROM is required when RESEND_API_KEY is set');
    if (!e.APP_URL) errors.push('APP_URL is required when RESEND_API_KEY is set (used in sign-in links)');
  }
  if (errors.length) {
    throw new Error(`Invalid environment configuration:\n - ${errors.join('\n - ')}`);
  }
}

export const paystackEnabled = () => Boolean(env.PAYSTACK_SECRET_KEY);
export const emailEnabled = () => Boolean(env.RESEND_API_KEY && env.EMAIL_FROM);
