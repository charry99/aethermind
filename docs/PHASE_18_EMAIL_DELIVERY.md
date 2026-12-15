# AETHERMIND Phase 18 — Durable Email Delivery

Status: **local only, PASS WITH FINDINGS.** Nothing deployed, pushed, or sent.
Live staging still runs Phase 17 commit `a5591631`. No live email was sent in
this phase and no Resend credential was read, extracted, or printed. The
existing Resend connector credential is surrogate-based and cannot be copied
into a Cloudflare Worker secret; live sending needs the owner to enter a
Resend API key as a Worker secret through the secure flow at deploy time.

Checkpoint: `checkpoints/pre-phase18-20261215.tgz`,
SHA-256 `b3b80d992efd8409964fd4e76da00e89006283c56f5d9f6a52cac28338dd432c`, chmod 600.

## What changed

- Migration `0007_email_delivery` (+ rollback): rebuilds `email_outbox` with
  attempts/max attempts, next/last attempt, provider message id, unique
  idempotency key, encrypted retry payload, token expiry, dispatch claim
  lease, delivery status and delivered/bounced/complained timestamps.
  Adds `email_events` (webhook dedupe) and `email_suppressions`
  (recipient SHA-256 hash only). Phase 17 rows are preserved.
- `worker/src/email.mjs`: enqueue, atomic-claim dispatch, cron-style
  `processEmailOutbox`, Resend send with `Idempotency-Key`, templates,
  Svix webhook verification/handling, suppression checks, sanitized status.
- Worker: `POST /api/webhooks/resend` (raw-body Svix signature is the auth;
  501 when unconfigured, 401 on bad signature), `scheduled()` outbox retry,
  cron `*/5 * * * *` in `worker/wrangler.toml`, migration 0007 in init.
- Frontend: `?verifyToken=` / `?resetToken=` deep links prefill the Account
  recovery card and are stripped from URL/history immediately. Account
  Security shows provider/webhook configured truth and the latest email
  status/attempts. No inline handlers; CSP unchanged.

## Truthful state model

`queued_no_provider` (not sent) → `queued` → `sending` → `sent` (provider
accepted, message id stored) → `delivered` / `delivery_delayed` / `bounced` /
`complained` / `suppressed` / `failed` **only** from a signature-verified
webhook. Provider/network failure → `retry_scheduled` with exponential
backoff (60s, 120s, 240s, 480s + up to 30s jitter, cap 1h), max 5 attempts →
`dead`. Permanent provider rejection (4xx except 408/429) → `failed`.
Token expired before dispatch → `expired`, never sent. Suppressed recipient
→ `suppressed`, provider never called.

Raw account tokens are never stored. The retry payload is AES-GCM ciphertext
under `AETHERMIND_ACCOUNT_KEY` and is erased on send, permanent failure,
expiry, bounce, complaint, or suppression. Without that key there is no
durable retry: one immediate attempt only, stated in the outbox detail.
Without a provider, an encrypted payload is retained until token expiry so
configuring Resend later can still dispatch it via the cron.

Idempotency: the outbox key is `eml_` + SHA-256(user, purpose, token). The
same key is sent as Resend's `Idempotency-Key` header on every retry, and a
duplicate enqueue replays the existing row without a second send.

## Webhook security

Resend signs webhooks through Svix: `svix-id`, `svix-timestamp`,
`svix-signature` (`v1,<base64 HMAC-SHA256>` over `id.timestamp.rawBody`,
key = base64-decoded `whsec_` secret). Verification uses the raw body,
a 300-second replay window, multiple signature values, and constant-time
compare. Events dedupe on `svix-id`. Out-of-order events never downgrade a
terminal or delivered state. Permanent bounce, complaint, and provider
suppression add the recipient hash to `email_suppressions`; future account
email to that address is recorded `suppressed` and not sent. Unknown event
types are recorded and ignored; unmatched message ids are tolerated.

## Templates and deep links

Verify (24h) and reset (30m) emails have subject, text, and HTML with a
button link `APP_BASE_URL/?verifyToken=…#auth` (or `resetToken`), the raw
token as fallback, expiry, single-use, and ignore-if-not-requested copy.
`APP_BASE_URL` must be https (http only for localhost); anything else falls
back to token-only text. HTML is escaped.

## Verification (local, mock/injected providers only)

- Phase 18 tests: 7/7 (`tests/phase18.test.mjs`) — migration
  sync/idempotent/rollback/re-apply; no-provider truth + later dispatch;
  retry/backoff timing, same idempotency key, dead after 5, duplicate
  replay; Resend fetch shape (header, from, HTML link, 429 retryable,
  422 permanent); Svix signature/replay/dedupe/delivered/bounced/complained/
  suppression; worker webhook route 501/401/200 and account-status truth;
  expired payload and template escaping.
- Full suite: **106/106 pass, 0 fail, 0 skipped** (baseline 99/99).
- Screenshots: `screenshots/phase18-desktop.png`, `phase18-mobile.png`
  (local static assets, mocked API, deep-link token prefilled and stripped
  from URL). See QA output in the phase report.

## Remaining limits / next gate

- No live Resend send, delivery, bounce, or webhook received. Compatibility
  is mock/fixture evidence only.
- Live gate (owner approval): fresh D1 backup → owner enters `RESEND_API_KEY`
  (+ `EMAIL_FROM`, `APP_BASE_URL`, `RESEND_WEBHOOK_SECRET` after creating the
  Resend webhook endpoint for `/api/webhooks/resend`) as Worker secrets →
  deploy staging (migration 0007 + cron) → one real test email to the
  owner's inbox → verify delivered webhook → push main.
- New unverified users can still sign in (Phase 17 deliberate choice) until
  live email is proven; then consider gating.
- Suppression has no admin unsuppress UI yet. Open/click tracking is recorded
  as delivery status only, not used for decisions.
- Bearer token still returned for API migration; style-attr unsafe-inline,
  per-isolate rate limits, DNS TOCTOU, A2A JWS/MCP OAuth, monitoring, and
  real-GPU performance remain open from earlier phases.
- Staging only, not production-ready. Finance SIM-USD simulation-only,
  mainnet/real funds off, demo read-only, tenant isolation preserved.

> **Deployed 2026-12-15:** Phases 18-20 live on staging (Worker 21424c99), migrations 0007/0008 applied, cron */5, /sale/ live, tests 116/116. Email provider still unconfigured (truthful queued_no_provider, webhook 501). PASS WITH FINDINGS, staging only.
