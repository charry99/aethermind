# AETHERMIND — The Autonomous Agent Economy OS (staging)

Premium 3D agent-economy platform: Living Agent Universe (Three.js), agent identity/discovery,
mission lifecycle, deterministic local swarm simulation (labelled), proof vault hash chain,
simulation-only finance ledger, security events, human governance with emergency stop,
licensing editions and white-label config, admin audit.

## Run (free, local)
```bash
npm install
npm start        # http://localhost:8791
npm test         # 63 tests
```
Demo workspace: click "Open DEMO Universe" (demo@aethermind.local). Demo data is labelled DEMO
and separated from real workspaces, which start empty.

## Honest status
- Staging/local build. $0 revenue, no claimed users.
- Finance/escrow is SIM-USD simulation only. No real funds, no wallet signing, no mainnet,
  no contract deployment. Chain integration is a read-only adapter interface for future
  approved work.
- Swarm execution is deterministic local simulation, labelled in UI and API. No external
  agent/model is called.
- Persistence is a local JSON store for evaluation. Production needs PostgreSQL, hardened
  auth/session management, rate limiting, backups, monitoring and an independent security
  audit before any enterprise/production claim.
- Sale: make an offer via Telegram @alexagent987 or alexagent690@gmail.com. Escrow only,
  transfer after cleared payment. No revenue or sale is guaranteed.

## Architecture
- `src/core.js` — domain engine: auth (scrypt), tenants, agents, missions, swarm sim,
  reputation, evidence chain, ledger sim, security scan, licensing editions.
- `src/server.js` — dependency-light Node HTTP API + static hosting, tenant checks per request.
- `public/index.html` — premium command center + Three.js Living Agent Universe driven by
  real workspace agents (orbit/zoom/search/filter/click-inspect/reset/fullscreen,
  reduced-motion respect, WebGL fallback message).
- `tests/core.test.js` — auth, tenant isolation, lifecycle, swarm labelling, ledger balance,
  emergency stop, evidence chain, reputation, demo labelling, security scan.

## Live staging (free Cloudflare)
- https://aethermind-staging.alexagent690.workers.dev
- Worker `aethermind-staging` + D1 `aethermind-db` + static assets. No paid plan, no card.
- Health: https://aethermind-staging.alexagent690.workers.dev/api/health
  (ok:true, staging, mainnet:false, realFunds:false, finance:simulation-only)
- Deploy: `cd worker && PATH="$HOME/workspace/tools/wrangler/node_modules/.bin:$PATH" CLOUDFLARE_ACCOUNT_ID=0effbd531bc2d00b1f8a1b64c36f0e33 python3 ~/workspace/custom-connectors/custom.cloudflare/bin/cf-wrangler.py deploy`
- Worker tests: `node --test tests/worker-core.test.mjs` (3/3). Local tests 14/14.
- Staging limits in docs/PHASES-AND-LIMITATIONS.md. Not production/enterprise-ready.

## Phase 12 data architecture (DEPLOYED to staging 2026-12-15)
Normalized D1 schema + repository + idempotent migration + concurrency/tenant/financial
tests: docs/PHASE12-DATA-ARCHITECTURE.md and docs/PHASE12-REPORTS.md. Live staging runs
AETHERMIND_DATA_MODE=normalized (Worker 9f9d227b) after verified D1 backup
(backups/aethermind-db-20261215T053435Z.sql) and migration rehearsal. Legacy entity
tables remain untouched for rollback. Premium hero: 3D Living Agent Universe above fold
(screenshots/live-phase12-*.png). Still staging, not production-ready.

## Phase 12.5 NEXUS tech font (DEPLOYED to staging 2026-12-15)
Luxury NEXUS visual transformation + futuristic tech typography (Orbitron display,
Inter body, bundled locally in public/fonts/). Worker version
1f778a45-f482-4583-91fc-100f02fdf9b8, static assets only, normalized D1/backend
preserved. Rollback: redeploy previous Worker version 9f9d227b or restore D1 backup
backups/aethermind-db-20261215T053435Z.sql. Live verified: health normalized,
fonts 200, demo 6 agents, mission draft->settled, ledger balanced, evidence chain ok,
tests 35/35, console errors none, overflow 0. Screenshots screenshots/live-nexus-tech-*.png
(identical deployed assets locally, headless Chromium cannot reach workers.dev via VM proxy).
Still staging, not production-ready.

## Phase 13 security hardening (DEPLOYED to staging 2026-12-15)
Rate limiting, session logout/rotation/revoke-all, login timing + enumeration fixes,
password policy, CSP/security headers on API + assets (`public/_headers` added during
deploy QA: static assets bypass the Worker, so asset headers need that file), CSRF origin
check, method allowlist, input caps/enums, error-leak fix, audit additions, backup drill
(`node db/backup-drill.mjs`). Report: docs/PHASE13-SECURITY.md. Tests 48/48.
Worker version 1c100520-7803-4df3-85ed-0c21fdfcc5c2 (first Phase 13 deploy
19776d9f-cf63-4f1e-99bc-6e5f8a1c2325, then _headers fix redeploy). Fresh pre-deploy D1
backup backups/aethermind-db-20261215T060704Z.sql (SHA-256
c1226300f7f670809156495cd1270e5aefb7421a45e9ced1e556e1813a294f24, drill PASS 427 rows,
FK violations 0; backup contains password hashes, treat as secret). Rollback: redeploy
previous Worker 1f778a45 or restore that backup. Live verified: health normalized,
CSP/HSTS/X-Frame-Options on `/` and `/api/health`, demo login 6 DEMO agents, fresh org
register/login, agent + mission draft->settled (8 transitions), SIM ledger balanced,
evidence chain ok (8), cross-tenant 403 (agents/transition/ledger), emergency stop
blocks then releases, CSRF origin 403, wrong method 405, unknown route 404, logout
revokes (me after logout 401), rate-limit safe probe only (3 bad logins, all generic
400; full 429 path covered by tests, not hammered live), console errors none,
overflow 0 desktop/mobile. Screenshots screenshots/live-phase13-*.png (identical
deployed assets locally with API routed to live Worker; headless Chromium cannot reach
workers.dev via VM proxy). Still staging, not production-ready: per-isolate rate
limiter, CSP unsafe-inline, localStorage token, no MFA/reset/monitoring, independent
audit required.

## Complete audit upgrade (DEPLOYED to staging 2026-12-15)
63/63 tests. 26 sections, 7 state-mapped 3D modes, backend migration 0002 applied
to live D1 (10 new tables verified), agent/mission/org/license/subscription/API-key/
admin APIs. Worker version f4511a64-0310-407a-8c3b-3cd58aa0311d. Fresh pre-deploy D1
backup backups/aethermind-db-20261215T064210Z.sql (SHA-256
0603863dcf52a49a3a61f9f980eff31d924a69ee011f2ddb05d0ba1f27dc1b2f, drill PASS
502 rows, FK violations 0; contains password hashes, treat as secret, never commit).
Rollback: redeploy previous Worker 1c100520 or restore that backup (0002 additive,
rollback file db/migrations/0002_rollback.sql drops only new tables). Live verified:
health normalized, CSP/HSTS on `/`, demo login, new APIs (usage/entitlements/
subscription/settings/search/negotiations/alliances/members/evidence report) 200,
fresh org agent + mission draft->settled, evidence chain ok (8), history 9,
cross-tenant 403, emergency stop blocks (400) then releases, CSRF 403, logout
revokes (me 401), console errors none, overflow 0. Screenshots
screenshots/live-audit-*.png (identical deployed assets locally, API routed live).
Reports: docs/AUDIT-FINAL-2026-12-15.md, docs/AUDIT-INITIAL.md,
docs/3D-STATE-MAPPING.md. Still staging, not production/enterprise-ready:
independent audit, MFA/reset/monitoring, real-GPU perf remain open.

## Phase 14 scalability (DEPLOYED to staging 2026-12-15)
77/77 tests. Pagination, durable execution jobs (lease/fencing/retry/dead-letter),
API v1 alias + health live/ready, correlation IDs, org export/deletion safeguard,
license-expiry downgrade. Worker version bf93acf3-34e0-4dde-9b6f-897c5c3e3b10.
Migration 0004 applied to live D1 (execution_jobs + execution_job_events verified).
Fresh pre-deploy D1 backup backups/aethermind-db-20261215T071714Z.sql (SHA-256
d66ca57a1ebb0f1a17c8c6762a959b6d039600297d03dfab48e356f4e944f1a1, drill PASS
646 rows, FK violations 0; contains password hashes, treat as secret, never commit).
Rollback: redeploy previous Worker 4368c2bc or restore that backup (0004 additive,
rollback file db/migrations/0004_rollback.sql). Live verified: health live/ready,
v1 alias, correlation ID echo, Server-Timing, fresh org agent/mission, pagination
limit=1, job enqueue queued -> claim leased fencing 1, org export no secrets,
cross-tenant 403, emergency stop blocks mission (400) then releases, CSP/HSTS/
X-Frame-Options DENY, console errors none, overflow 0 desktop/mobile. Screenshots
screenshots/live-phase14-*.png (identical deployed assets locally, API routed live).
Reports: docs/PHASE_14_ARCHITECTURE.md, docs/PHASE_14_SCALABILITY_REPORT.md,
docs/PHASE_14_OPERATIONS.md. Verdict PASS WITH FINDINGS, staging only, not
production-ready.

## Phase 15 agent protocols (DEPLOYED to staging 2026-12-15)
85/85 tests. A2A/MCP/OpenAPI/webhook integration gateway, identity challenge,
capability exchange, negotiation lifecycle, SSRF/DNS/replay protections,
dashboard section 27 with TEST FIXTURE labels. Worker version
42e4d305-f370-476c-94e8-57d874e48ca4. Migration 0005 applied to live D1
(external_agents/external_negotiations/external_events/external_replay_nonces
verified). Fresh pre-deploy D1 backup backups/aethermind-db-20261215T073316Z.sql (SHA-256
0f7c0d60280abc9ccd0f48bb2983668456aaf00f9b5737b18733657e4d1d0476, drill PASS
714 rows, FK violations 0; contains password hashes, treat as secret, never
commit). Rollback: redeploy previous Worker bf93acf3 or restore that backup
(0005 additive, rollback file db/migrations/0005_rollback.sql). Live verified:
health normalized simulation-only, CSP/HSTS/X-Frame-Options DENY, integrations
dashboard 200, fixture agent registered unverified + labelled, private endpoint
400, cross-tenant 404 (invisible), unauth 401, CSRF 403, negotiation
DISCOVERED->PROPOSED, emergency stop blocks accept + mission (400) then
releases, fresh org agent + mission draft->settled, console errors none,
overflow 0 desktop/mobile. Screenshots screenshots/live-phase15-*.png (identical
deployed assets locally, API routed live). No live external agent tested;
compatibility is fixture-only, no live integration claim. Reports:
docs/PHASE_15_AGENT_PROTOCOLS.md, docs/PHASE_15_INTEGRATION_SECURITY.md,
docs/PHASE_15_COMPATIBILITY.md. Verdict PASS WITH FINDINGS, staging only, not
production-ready.

## Phase 16 independent audit (DEPLOYED to staging 2026-12-15)
92/92 tests. Independent security/protocol audit, verdict PASS WITH FINDINGS.
Five High findings fixed and live-retested (platform-secret exfiltration,
license self-grant, local emergency stop, external evidence append race,
external execution ignoring cancel/emergency stop) plus Medium fixes.
Commits e2aa8cde and 195221e6. Reports: docs/PHASE_16_INDEPENDENT_AUDIT.md,
docs/PHASE_16_SECURITY_FINDINGS.md, docs/PHASE_16_REMEDIATION_PLAN.md,
docs/PHASE_16_RELIABILITY_REPORT.md. Staging only, not production-ready.

## Phase 17 account security (DEPLOYED to staging 2026-12-15)
99/99 tests, 0 skipped (baseline 92/92). MFA TOTP with AES-GCM-encrypted
secret + hashed single-use recovery codes, email verification + password
reset token flows with truthful outbox (Resend only if RESEND_API_KEY +
EMAIL_FROM configured; otherwise recorded not sent, never faked), account +
email/IP + IP lockout (5 failures/15 min → 15 min lock, HTTP 429), PBKDF2
600,000 with legacy rehash on login, HttpOnly Secure SameSite cookie session
+ CSRF double-submit (Bearer kept as migration path, frontend stores no
session token), session list/revoke, inline JS/CSS extracted so CSP is
script-src 'self' (style-src-attr 'unsafe-inline' remains for dynamic style
attributes). Migration db/migrations/0006_account_security.sql (+ rollback;
nullable columns remain on rollback). Demo stays read-only, tenant isolation
preserved. Screenshots screenshots/phase17-desktop.png and
screenshots/phase17-mobile.png (local QA, overflow 0). AETHERMIND_ACCOUNT_KEY Worker secret configured at deploy (value never printed/committed); MFA setup verified live. No live Resend or
authenticator-app enrollment test yet; email remains truthful outbox until a provider is configured. Report: docs/PHASE_17_ACCOUNT_SECURITY.md.
Verdict PASS WITH FINDINGS, staging only, not production-ready. Live verified: cookie+CSRF, CSP script-src 'self', demo read-only, mission settled, lockout 429, MFA setup gate, generic reset, session revoke. PBKDF2 600k is chained in 100k chunks (Workers WebCrypto cap).

## Phase 18 email delivery (deployed staging 2026-12-15; provider unconfigured)
106/106 tests, 0 skipped (baseline 99/99). Durable outbox with atomic-claim
dispatch, exponential-backoff retry (max 5), Resend Idempotency-Key, provider
message id, AES-GCM encrypted retry payload (raw tokens never stored, erased
on send/failure/expiry/suppression), truthful queued_no_provider state,
Svix-signed Resend webhook (raw-body HMAC, 300s replay window, svix-id
dedupe) for delivered/bounced/complained/suppressed, recipient suppression,
verify/reset deep links prefilled then stripped from URL, cron outbox retry.
Migration db/migrations/0007_email_delivery.sql (+ rollback). No live email
sent and no Resend credential extracted; live sending needs owner-entered
Worker secrets at deploy. Report: docs/PHASE_18_EMAIL_DELIVERY.md. Verdict
PASS WITH FINDINGS, staging only, not production-ready.

## Phase 19 observability (deployed staging 2026-12-15)
113/113 tests, 0 skipped (baseline 106/106). Structured redacted logs,
persisted bounded minute-bucket request/error metrics (migration
db/migrations/0008_observability.sql + rollback), retention pruning on cron,
deep readiness on /api/health/ready (DB, migrations 0001-0008, tables, email
backlog/dead, job leases, SIM ledger balance, provider flags only), 7 alert
rules with dedupe/auto-resolve and truthful delivery (not_configured until
ALERT_WEBHOOK_URL is set; HMAC-signed https webhook when configured),
recorded synthetic checks (uptime only from recorded checks, null when none),
backup-run ledger + local drill automation (node db/ops-backup.mjs), and a
platform-admin ops dashboard in the Admin Console. Report + backup runbook:
docs/PHASE_19_OBSERVABILITY.md. Verdict PASS WITH FINDINGS, staging only, not
production-ready. No live alert/synthetic/backup recording proven yet.

## Phase 20 buyer pack (deployed staging 2026-12-15; not listed)
Premium sale page `public/sale/` (route `/sale/` once deployed) plus `buyer-pack/`:
one-pager, 12-slide deck PPTX/PDF, feature/security/architecture docs, demo
storyboard, valuation research, due-diligence checklist, escrow handover plan,
listing drafts, 11-image gallery. Make-an-offer, $0 revenue, no claimed users,
SIM finance, fixture protocol, PASS WITH FINDINGS. Tests 116/116.
Report: docs/PHASE_20_BUYER_PACK.md.
