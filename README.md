# PDF Generator API

Generate PDFs from HTML or ready-made templates (invoice, receipt, certificate) via a simple JSON API.
Built on Express + Puppeteer with a warm browser pool, SSRF protection, API keys, tiered quotas and Stripe billing.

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
- `GET /v1/pdf/usage` – current month usage
- `POST /v1/billing/checkout` `{ "tier": "pro" }` – returns a Stripe Checkout URL
- `GET /v1/plans` – public plan list (used by the landing page at `/`)
- `GET /health`, `GET /ready` – liveness / readiness

### Errors
JSON `{ "error": "<code>", "message": "..." }`. Notable: `401` bad key, `402 quota_exceeded`, `429 rate_limited` (see `Retry-After`), `503 server_busy`, `504 render_timeout`.

## Monetization setup

1. Create three recurring Prices in Stripe (Starter / Pro / Business) and put their IDs in `.env`.
2. Point a Stripe webhook at `POST /webhooks/stripe` for `checkout.session.completed` and `customer.subscription.created|updated|deleted`.
3. Edit limits and prices in `src/config/tiers.js`.

Free tier is watermarked and quota-capped; paid tiers are hard-capped at their monthly quota (add Stripe metered overage later).

## Security notes
- Rendering runs with JavaScript **disabled**, and every network request is checked: only public http(s) hosts and `data:` URIs load (blocks localhost, private/link-local ranges, IPv4-mapped IPv6 addresses, `file://`).
- Template data is HTML-escaped by Handlebars.
- API keys are stored as SHA-256 hashes and shown once.
- Sign-in links are single-use, expire after 15 minutes, and only their hashes are stored.
- Signup gives the same answer for new and existing emails, so it cannot be used to find out who has an account.

## Before going live
- Register a domain, verify it in Resend, then set `APP_URL`, `RESEND_API_KEY` and `EMAIL_FROM`. Until then signup returns 503 in production.
- Swap in-memory rate limiting for Redis and SQLite for Postgres if you run more than one instance.
- Add Terms of Service and a Privacy Policy pages at `/terms` and `/privacy` (the footer links to them). This service stores no documents, so say so.
- Close the DNS rebinding gap in the SSRF check by pinning the resolved address for each request.

## License
Proprietary. All rights reserved. See `LICENSE`.