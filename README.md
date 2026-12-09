# PDF Generator API

Generate PDFs from HTML or ready-made templates (invoice, receipt, certificate) via a simple JSON API.
Built on Express + Puppeteer with a warm browser pool, SSRF protection, API keys, tiered quotas and Paystack billing.

## Quick start

```bash
cp .env.example .env
npm install
npm run dev          # http://localhost:3000
npm test
```

Docker: `docker build -t pdf-api . && docker run -p 3000:3000 -v pdfdata:/data pdf-api`

## API

All `/v1/pdf/*` endpoints need `X-API-Key: <key>` (or `Authorization: Bearer <key>`).

### Getting an API key
Keys are issued by email link, so only the owner of an address can get one.

```bash
curl -X POST localhost:3000/v1/signup -H 'content-type: application/json' -d '{"email":"you@example.com"}'
# → 202 { "message": "If that address can receive email, a sign-in link is on its way..." }
```

The link opens `/verify.html`. Clicking the button there shows your key once (`POST /v1/verify`).
Signing in again with the same email replaces the key, and the old one stops working.
Links work once and expire after 15 minutes. Each address can request 3 links per hour.
In development with no email configured, the link is printed in the server log.

### `POST /v1/pdf/generate`
Provide **either** `template` + `data`, **or** raw `html`.

```bash
curl -X POST localhost:3000/v1/pdf/generate \
  -H "X-API-Key: $KEY" -H 'content-type: application/json' \
  -d '{
    "template": "invoice",
    "data": {
      "invoiceNumber": "INV-001", "currency": "USD", "issueDate": "2026-01-15", "taxRate": 10,
      "from": {"name": "Acme Co", "email": "billing@acme.co"},
      "to": {"name": "Jane Doe"},
      "items": [{"description": "Design work", "quantity": 2, "unitPrice": 150}]
    },
    "options": {"format": "A4"}
  }' -o invoice.pdf
```

`options`: `format` (A4, A5, Letter, Legal), `landscape` (bool), `margin` (`{top,right,bottom,left}` as `10mm`, `1in`, ...).

Template data fields:

| Template | Fields |
|---|---|
| `invoice` | `invoiceNumber, currency, issueDate, dueDate, from{name,address,email}, to{...}, items[{description,quantity,unitPrice}], taxRate, notes, accentColor` (totals computed if omitted) |
| `receipt` | `merchant{name,address}, receiptNumber, date, currency, items[{description,quantity,unitPrice}], paymentMethod, footer` |
| `certificate` | `heading, recipient, description, date, issuer, signatory, accentColor` |

### Other endpoints
- `GET /v1/pdf/templates` – list templates
- `GET /v1/pdf/usage` – current plan and month usage
- `POST /v1/billing/checkout` `{ "tier": "pro" }` – returns a Paystack checkout URL
- `POST /v1/billing/portal` – returns a link to update the card or cancel the subscription
- `GET /v1/plans` – public plan list (used by the landing page at `/`)
- `GET /health`, `GET /ready` – liveness / readiness

### Errors
JSON `{ "error": "<code>", "message": "..." }`. Notable: `401` bad key, `402 quota_exceeded`, `409 already_subscribed`, `429 rate_limited` (see `Retry-After`), `503 server_busy`, `504 render_timeout`.

## Monetization setup (Paystack)

1. In Paystack, create three monthly plans in ZAR (Starter / Pro / Business) with the same amounts as `priceZar` in `src/config/tiers.js`.
2. Set `PAYSTACK_SECRET_KEY`, `PAYSTACK_PLAN_STARTER`, `PAYSTACK_PLAN_PRO`, `PAYSTACK_PLAN_BUSINESS` and `APP_URL` (use test keys and test-mode plan codes first).
3. Point the Paystack webhook at `POST /webhooks/paystack`. The signature header is verified before any event is used. Handled events: `charge.success`, `subscription.create`, `subscription.disable`.
4. Edit limits and prices in `src/config/tiers.js`.

A subscription upgrades the account when `subscription.create` arrives, and cancelling it returns the account to Free. An account with a paid plan must cancel it (via `/v1/billing/portal`) before choosing another.
Free tier is watermarked and quota-capped; paid tiers are hard-capped at their monthly quota.

## Security notes
- Rendering runs with JavaScript **disabled**. Chrome never connects to the network itself: every resource is fetched by the server, only from public http(s) addresses, over a connection pinned to the address that was checked (this blocks DNS rebinding, localhost, private/link-local ranges and IPv4-mapped IPv6 addresses), and `data:` URIs are the only thing loaded directly.
- Template data is HTML-escaped by Handlebars.
- API keys are stored as SHA-256 hashes and shown once.
- Sign-in links are single-use, expire after 15 minutes, and only their hashes are stored.
- Signup gives the same answer for new and existing emails, so it cannot be used to find out who has an account.

## Before going live
- The database is SQLite in `/data`. On Render, attach a persistent disk mounted at `/data` (paid instances only), or all accounts are lost on restart.
- Register a domain, verify it in Resend, then set `APP_URL`, `RESEND_API_KEY` and `EMAIL_FROM`. Until then signup returns 503 in production.
- Replace `[support email]` in `src/public/terms/index.html` and `src/public/privacy/index.html`.
- Switch Paystack from test to live keys and plan codes once your account is verified.
- Swap in-memory rate limiting for Redis and SQLite for Postgres if you run more than one instance.

## License
Proprietary. All rights reserved. See `LICENSE`.