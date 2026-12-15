# Phase 17 — Account Security (LOCAL ONLY, 2026-12-15)

Verdict: **PASS WITH FINDINGS**. Implemented and tested locally. NOT deployed,
NOT pushed. Live staging still runs commit `195221e6` (Phase 16, 92/92 tests).
Finance stays SIM-USD simulation-only; `mainnet:false`, `realFunds:false`.
No users, revenue, or production readiness is claimed.

Checkpoint before work: `checkpoints/pre-phase17-20261215.tgz`
(SHA-256 `b4b3738902172ab1c49dbc00237eb9ab412eb6bd6c8235aacf7187f7063ccaa2`,
chmod 600; excludes node_modules, backups, data, checkpoints, screenshots).

## What was built

### Migration 0006 (`db/migrations/0006_account_security.sql`)
- `users`: `email_verified_at`, `mfa_secret_enc`, `mfa_pending_enc`,
  `mfa_enabled_at`, `mfa_last_counter`. Existing users grandfathered as
  email-verified at `created_at`, so existing logins keep working.
- `sessions`: `session_id`, `csrf_hash`, `user_agent`, `ip_hash`,
  `auth_method`, `last_seen_at` + unique partial index on `session_id`.
- New tables: `account_tokens` (email_verify / password_reset / mfa_challenge,
  SHA-256 hashes only, expiry, single-use), `mfa_recovery_codes` (hashes only),
  `login_lockouts` (hashed keys), `email_outbox`
  (`queued_no_provider` / `sent` / `failed`).
- `SCHEMA_0006` in `worker/src/schema-sql.mjs` is asserted byte-equal to the
  migration file by test. Worker init applies 0001–0006 in normalized mode.
- Rollback `0006_rollback.sql` drops the new tables/index/migration row.
  Added nullable columns remain (SQLite/D1 column removal needs a table
  rebuild); they are inert without Phase 17 code. Documented in the file.

### Passwords
- New hashes: PBKDF2 **600,000** iterations total, chained in 100,000-iteration chunks because Cloudflare Workers WebCrypto caps a single PBKDF2 call at 100,000 (found live at deploy: register/login 500, fixed and retested). Stored iteration count is parsed
  and honored (valid range 1–2,000,000).
- Legacy 100,000-iteration hashes still verify and are rehashed to 600,000 on
  successful login (normalized and legacy in-memory core paths).
- Unknown-email dummy hash raised to 600,000 for timing parity.

### Email verification + password reset (no fake sending)
- Registration queues verification; new users start unverified but can sign in
  (usability preserved while no provider is configured). Status exposed via
  `/api/me` and `GET /api/account/status`.
- Verify token: 24 h, single-use, prior unused token invalidated on re-issue.
- Reset token: 30 min, single-use. Reset request response is generic for
  unknown emails (no enumeration). Demo account cannot be reset.
- Successful reset: new 600,000 hash, all sessions revoked, MFA challenges
  invalidated, account/pair lockouts cleared, auth cookies cleared.
- Provider: Resend is used **only** when both `RESEND_API_KEY` and
  `EMAIL_FROM` secrets/vars are configured (`APP_BASE_URL` optional). Without
  them the outbox row is `queued_no_provider` and explicitly records the email
  was **not sent**; only the token hash exists, so it cannot be recovered
  later — the user must re-request after provider setup. Provider failure
  records `failed`; no token is stored in the outbox. Tests use an injected
  provider labelled `injected-test-provider` (test fixture, not a live claim).
  **No real Resend delivery has been tested.** Secret values are never exposed.

### MFA TOTP + recovery codes
- RFC 6238 TOTP: SHA-1 HMAC, 30 s period, 6 digits, ±1 counter window.
  Replay blocked via `mfa_last_counter` (enrollment code cannot be reused
  for login).
- Setup requires current password and the `AETHERMIND_ACCOUNT_KEY` Worker
  secret (exactly 32 bytes, 64 hex or base64/base64url). Missing/invalid key
  fails clearly; there is no insecure fallback key.
- TOTP secret stored AES-GCM encrypted (random 12-byte IV, `v1.<iv>.<ct>`);
  pending secret kept separate from the enabled secret.
- Confirming a valid code enables MFA and issues 8 recovery codes, shown once;
  only SHA-256 hashes of normalized codes are stored. Recovery login is
  single-use.
- Password login for MFA users returns `mfaRequired:true` + a 5-minute hashed
  challenge token and creates **no** session. `POST /api/account/mfa/verify`
  accepts TOTP or recovery code, then creates the session.
- Disable requires current password plus TOTP or recovery code.
- Demo cannot setup/confirm/disable MFA or request verify/reset. API keys
  cannot manage account security or sessions.
- No live authenticator-app enrollment has been tested; tests derive TOTP
  deterministically from the enrolled secret.

### Lockout
- Scopes: account, email+IP pair, IP. Keys hashed before storage.
- 5 failures within 15 minutes → locked 15 minutes. Correct password stays
  blocked during account lock, including from a different IP. Unknown email
  returns generic invalid credentials and records pair/IP failure. Successful
  login clears account + pair (not the broader IP bucket). Locked → HTTP 429
  with `Retry-After`. MFA failures also count. Per-isolate IP rate limiting
  from Phase 13 remains; global Cloudflare rules are still a production gate.

### Cookie sessions + CSRF
- Login/MFA verify set `am_session` (HttpOnly, Secure, SameSite=Lax, Path=/,
  7-day Max-Age) and readable `am_csrf` double-submit cookie (Secure,
  SameSite=Lax). Session and CSRF tokens are random 32-byte hex; only hashes
  stored server-side.
- Cookie auth takes precedence over Bearer when present. Cookie-authenticated
  writes require `X-CSRF-Token` matching the stored CSRF hash (timing-safe
  compare), on top of existing Origin + JSON content-type checks.
- Bearer session auth still works as the migration/API-client path; login
  response still returns the bearer + CSRF token for API compatibility, but
  the frontend does not store the session token (old `am_token` removed on
  load; in-page flag is a boolean only).
- Logout revokes + clears cookies. Rotate issues new session ID/CSRF + cookies.
  Revoke-all clears cookies.
- `GET /api/sessions` lists ID, current flag, created/expiry, revoked state,
  user agent, auth method, last seen — never token hashes.
  `POST /api/sessions/:id/revoke` revokes one. Legacy sessions without
  `session_id` list as `legacy_<first16hash>` and revoke by user-scoped prefix.
  Demo can list but not revoke (read-only).

### CSP / frontend extraction
- Inline CSS → `public/app.css`; classic inline scripts → `public/app.js`;
  Three.js module → `public/universe.js` (imports `/vendor/three.module.js`
  directly; import map removed). `index.html` loads `/app.css`, deferred
  `/app.js`, module `/universe.js`.
- All inline `onclick`/`onchange`/`oninput` handlers converted to delegated
  `data-action` / `data-change-action` / `data-input-action` dispatch.
- CSP (Worker `security.mjs` and `public/_headers`): `script-src 'self'`
  (no script `unsafe-inline`/`unsafe-eval`), `style-src 'self'`.
  `style-src-attr 'unsafe-inline'` remains because dynamic inline style
  attributes are still used for bars/layout — a documented residual limit.
- Frontend: `credentials:'same-origin'`, writes send `X-CSRF-Token` from the
  readable cookie, `loadAll()` probes `/api/me` so the HttpOnly cookie session
  restores after reload (401 quietly marks signed out). Login UI handles the
  MFA challenge; Account recovery card + Security-section account UI added
  (status, resend verification, MFA setup/confirm/disable, session
  list/revoke, one-time recovery-code display). UI states plainly that email
  is sent only when a provider is configured.

### Routes added
`GET /api/sessions`, `POST /api/sessions/:id/revoke`,
`GET /api/account/status`, `POST /api/account/email/request`,
`POST /api/account/email/verify`, `POST /api/account/password/request-reset`,
`POST /api/account/password/reset`, `POST /api/account/mfa/setup`,
`POST /api/account/mfa/confirm`, `POST /api/account/mfa/disable`,
`POST /api/account/mfa/verify`.

Demo read-only behavior and tenant isolation are preserved. `.env.example`
gained commented placeholders: `AETHERMIND_ACCOUNT_KEY`, `RESEND_API_KEY`,
`EMAIL_FROM`, `APP_BASE_URL` (no values).

## Verification
- Baseline before Phase 17: **92/92 pass, 0 skipped**.
- After Phase 17: **99/99 pass, 0 fail, 0 skipped** (full suite ~26.5 s).
  Phase 17 tests alone: **7/7** (`tests/phase17.test.mjs`):
  1. Migration sync/idempotent/rollback + existing-user grandfathering.
  2. PBKDF2 600,000 new hash; legacy 100,000 verify + rehash.
  3. Lockout after 5 failures; correct password locked; account scope across
     IPs; unknown email generic.
  4. Email verify/reset: no-provider outbox truth, injected provider,
     single-use tokens, reset revokes sessions.
  5. MFA key/password gates, encrypted secret, hashed recovery codes,
     challenge login, replay rejection, recovery single-use, disable.
  6. Worker cookie flags, CSRF missing → 403, CSRF present → 201, Bearer
     migration, session list/revoke, demo MFA read-only.
  7. Frontend extracted assets, no inline handlers/scripts/style block, no
     localStorage session token, CSP `script-src 'self'`.
- Visual QA (local QA server, in-memory SQLite, normalized mode):
  `screenshots/phase17-desktop.png`, `screenshots/phase17-mobile.png`.
  Access section with Account recovery card renders premium at 1440×1000 and
  390×844, horizontal overflow 0 both, `am_token` absent from localStorage.
  Demo cookie login verified in-browser: `am_session` HttpOnly + `am_csrf`
  cookies present, account status loaded ("Email verified: yes · MFA:
  disabled"). Only console error is the expected signed-out `/api/me` 401
  probe. WebGL runs under software rendering in headless; no real-GPU proof.

## Remaining findings / limits
- No live Resend delivery test; email flows are outbox-truthful but unproven
  end-to-end with a real provider.
- MFA is unavailable until `AETHERMIND_ACCOUNT_KEY` secret is configured.
- No live authenticator-app enrollment test.
- New unverified users can still sign in (deliberate until email is live).
- Bearer token still returned in login response for API migration (frontend
  does not store it).
- Inline style attributes still require `style-src-attr 'unsafe-inline'`.
- Per-isolate rate limiting; no Cloudflare WAF/rate rules verified.
- Rollback leaves nullable Phase 17 columns in place.
- Local SQLite tests are not D1 production-capacity proof.
- Phase 15/16 limits remain (DNS TOCTOU, A2A JWS, MCP OAuth, fixture-only
  compatibility, no independent external audit, no monitoring/load test).

## Next gate (needs owner approval)
Fresh D1 backup → configure secrets if desired (`AETHERMIND_ACCOUNT_KEY`,
optionally Resend) → deploy staging (migration 0006 applies via Worker init)
→ live account-security retest → push main only after approval. Nothing in
this phase was deployed, pushed, or spent.
