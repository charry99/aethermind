# AETHERMIND Phase 13 — Security Hardening (2026-12-15, DEPLOYED to staging)

Live staging: https://aethermind-staging.alexagent690.workers.dev
Worker version 1c100520-7803-4df3-85ed-0c21fdfcc5c2. Pre-deploy backup
backups/aethermind-db-20261215T060704Z.sql, SHA-256
c1226300f7f670809156495cd1270e5aefb7421a45e9ced1e556e1813a294f24, drill PASS
(427 rows, FK violations 0). Deploy QA found static assets bypass the Worker
(`run_worker_first` only `/api/*`), so `/` initially lacked CSP/HSTS live; fixed with
`public/_headers` carrying the same header set and redeployed. Live verified after:
health normalized, CSP/HSTS/X-Frame-Options DENY on `/` and `/api/health`, demo login
6 DEMO agents, fresh org register/login, agent + mission draft->settled, SIM ledger
balanced, evidence chain ok (8), cross-tenant 403, emergency stop blocks/releases,
CSRF origin 403, wrong method 405, unknown 404, logout revokes (401 after), rate-limit
safe probe (3 bad logins generic 400; 429 path test-covered, not hammered live),
tests 48/48, console errors none, overflow 0. Screenshots
screenshots/live-phase13-*.png. Rollback: previous Worker 1f778a45 or backup restore.
No mainnet, no real finance (SIM-USD only), no production-ready claim.
Tests: **48/48 pass, 0 skipped** (35 existing + 13 Phase 13 in `tests/phase13.test.mjs`).

## Findings fixed

| # | Finding | Fix |
|---|---|---|
| 1 | No rate limiting (auth brute force open) | `worker/src/security.mjs`: auth 20/5min/IP, writes 120/min/IP, reads 600/min/IP, 429 + `Retry-After`. Per-isolate in-memory (see limits). |
| 2 | No server logout / rotation / revoke-all; legacy sessions never expired | `POST /api/logout`, `POST /api/session/rotate`, `POST /api/sessions/revoke-all` (normalized + legacy). Legacy sessions now carry 7-day expiry. Frontend logout calls server revoke. |
| 3 | Login timing leak (unknown email skipped PBKDF2) | Dummy-hash verify on unknown email, both paths. Generic `invalid credentials`. |
| 4 | Registration enumerated accounts (`email already registered`) | Generic `registration failed`. |
| 5 | Weak password floor (8 chars) | 10+ chars, letter + number, max 200. Existing logins unaffected; demo password still valid. |
| 6 | No CSP / HSTS / Permissions-Policy; assets had no security headers | Full header set on API **and** static assets: CSP, HSTS, `X-Frame-Options: DENY`, nosniff, no-referrer, COOP/CORP, Permissions-Policy. |
| 7 | Cross-origin POSTs accepted; any content-type | Origin must match host when present; POST must be `application/json`. (Auth is Bearer, not cookie, so classic CSRF did not apply; this is defence in depth.) |
| 8 | Any method on any route | Route/method allowlist, 405 for wrong method, 404 unknown route. |
| 9 | Unbounded inputs: capabilities arrays, protocols, budget, ledger amount, memo, category/status/verification free text | Caps: 20 capabilities × 40 chars sanitized, 10 protocols, budget/amount 0–1,000,000 SIM-USD, memo 200, enums forced for status/verification/risk/ledger kind, control chars stripped. |
| 10 | White-label accent/brand injection surface | Accent must match `#rrggbb`, brand angle brackets stripped. |
| 11 | Internal error messages leaked to clients | Known validation errors 400, conflicts 409, everything else generic 500 (detail only in Worker log). |
| 12 | Body cap 100 KB | 64 KB, 413. |
| 13 | Audit gaps: login, white-label change | `auth.login` and `whitelabel.updated` audit records added (org.created, mission, swarm, ledger, emergency-stop already audited). |
| 14 | Local dev server path traversal (`public/../data/db.json` reachable) | Static root pinned to `public/` (+ node_modules vendor), body cap 64 KB, security headers. Local only, never deployed. |

Already sound before Phase 13 (verified, kept): PBKDF2 100k + per-user salt, constant-time compare,
session tokens stored hashed, 7-day expiry + revocation column (normalized), parameterized SQL
everywhere (injection tests inert), tenant check per request + composite FKs, emergency stop
owner/admin only, evidence hash chain, frontend `esc()` on user data in `innerHTML` sinks,
no server-side outbound fetch (no SSRF surface), no API keys exist in the product.

## Checks run

- **XSS**: user fields escaped in frontend; server strips control chars and `< >` in white-label
  brand; CSP `frame-ancestors 'none'`, `object-src 'none'`. Residual: CSP still allows
  `'unsafe-inline'` script/style because `public/index.html` is a single inline file.
  Removing it needs an inline-script extraction refactor (open item).
- **SQLi**: all queries parameterized; injection strings tested inert (login, search, names).
- **SSRF**: no server-side URL fetching exists; nothing to allowlist.
- **Secrets scan**: no API keys/tokens/private keys in source (pattern scan clean).
  **Warning:** `backups/*.sql` exports contain password *hashes* and session data by design.
  Treat backups as secrets: never commit to a public repo, never share, rotate demo/QA
  passwords if a backup ever leaves this machine.
- **Dependency audit**: one runtime dependency, `three@0.170.0`, vendored for the Worker.
  `npm audit` registry endpoint is blocked by this environment's policy (403), so no live
  advisory check was possible here; re-run `npm audit` from an unrestricted network before
  any production claim. No other dependencies to audit.
- **Tenant isolation regression**: cross-tenant 403, forged org denied, session tests,
  emergency stop, audit trail — all in Phase 12 + 13 suites.
- **Backup/restore drill**: `node db/backup-drill.mjs` restores the Phase 12 D1 export into
  throwaway SQLite: 98 rows, FK violations 0, SHA-256 matches Phase 12 record. **PASS.**
  Procedure for a fresh backup before any deploy: export D1
  (`wrangler d1 export aethermind-db --remote --output=backups/<ts>.sql`), run the drill,
  record SHA-256, keep the file off public repos. Rollback: redeploy previous Worker version;
  normalized tables are additive, legacy tables untouched.
- **Monitoring/health**: `GET /api/health` verifies D1 with `SELECT 1` and reports
  mode/dataMode/mainnet/realFunds/finance. No external uptime monitor or alerting is wired
  (open item; free options: Cloudflare health checks / Workers logs + a cron ping).

## Known limits / open items

1. Rate limiter is per-isolate memory: resets on cold start, not shared across isolates.
   Production needs Cloudflare rate-limiting rules or Durable Object counters.
2. CSP `'unsafe-inline'` until inline script/style are extracted to files with hashes/nonces.
3. Token in `localStorage`: XSS would expose it. Mitigated by escaping + CSP; httpOnly cookie
   session is the production-grade move (then CSRF tokens become mandatory).
4. No MFA, no email verification, no password reset flow, no account lockout beyond rate limit.
5. No API-key system exists; if added, store only hashes with scopes + expiry.
6. No WAF/bot management, no external monitoring/alerting, no log retention policy.
7. Independent security audit still required. This is internal hardening, not a certification.

## Deploy gate (owner approval required)

1. Fresh D1 backup + `node db/backup-drill.mjs` PASS + SHA-256 recorded.
2. Deploy Worker (static + API), keep `AETHERMIND_DATA_MODE=normalized`.
3. Live verify: health, headers/CSP on `/` and `/api/health`, demo login, register,
   create agent, mission lifecycle, logout revokes, rate-limit smoke (do not hammer prod),
   cross-tenant 403, emergency stop on/off, console errors, desktop/mobile screenshots.
4. Rollback ready: previous Worker version.
