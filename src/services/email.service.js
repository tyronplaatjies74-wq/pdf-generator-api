import { env, emailEnabled } from '../config/env.js';
import { HttpError } from '../utils/httpError.js';
import { logger } from '../utils/logger.js';

// Captured messages when NODE_ENV=test, so tests can read the link without sending email.
export const outbox = [];

export async function sendSignInEmail(to, link) {
  if (env.NODE_ENV === 'test') {
    outbox.push({ to, link });
    return;
  }

  if (!emailEnabled()) {
    if (env.NODE_ENV === 'production') {
      throw new HttpError(503, 'email_unavailable', 'Sign-up is temporarily unavailable');
    }
    logger.info({ to, link }, 'email not configured: sign-in link (development only)');
    return;
  }

  const text = [
    'Use this link to get your PDF API key. It works once and expires in 15 minutes.',
    '',
    link,
    '',
    'If you already have a key, this link will replace it.',
    "If you didn't ask for this, you can ignore this email.",
  ].join('\n');

  const res = await fetch('https://api.resend.com/emails', {
    method: 'POST',
    headers: { Authorization: `Bearer ${env.RESEND_API_KEY}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      from: env.EMAIL_FROM,
      to: [to],
      subject: 'Your PDF API sign-in link',
      text,
      html: `<p>Use this link to get your PDF API key. It works once and expires in 15 minutes.</p>
<p><a href="${link}">Get my API key</a></p>
<p>If you already have a key, this link will replace it.<br>If you didn't ask for this, you can ignore this email.</p>`,
    }),
    signal: AbortSignal.timeout(10_000),
  }).catch((err) => {
    logger.error({ err }, 'email request failed');
    throw new HttpError(502, 'email_failed', 'Could not send the email. Please try again.');
  });

  if (!res.ok) {
    logger.error({ status: res.status }, 'email provider rejected the message');
    throw new HttpError(502, 'email_failed', 'Could not send the email. Please try again.');
  }
}