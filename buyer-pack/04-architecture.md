# Architecture

## Stack
- Frontend: static HTML/CSS/JS, Orbitron + Inter bundled locally, Three.js 0.170 vendored
- Backend: Cloudflare Worker (ES modules), D1 SQLite normalized schema, static assets binding
- Local dev: dependency-light Node server + SQLite adapter with schema parity tests
- Only runtime dependency: three. No paid services required to run staging

## Layout
- `public/` command center, `public/sale/` buyer sale page, fonts, vendor
- `worker/src/` index, core, db, upgrade, integrations, jobs, account, email,
  observability, security, schema-sql
- `db/migrations/` 0001-0008, each with rollback; `db/backup-drill.mjs`, `db/ops-backup.mjs`
- `tests/` 13 suites, 116 tests local. `docs/` phase reports and audits

## Data
- Normalized schema, composite tenant FKs, indexes, checks, optimistic concurrency
- Idempotency keys on writes, entity-level atomic updates, safe state transitions
- SIM-USD integer minor units, balanced double-entry style journals
- Migrations checksum-verified and idempotent; reverse rollback + reapply tested

## Scale evidence (measured, local SQLite, not D1 capacity proof)
- Pagination default 100, max 500. searchAgents page 100: 2.74ms / 38KB
- listMissions page 100: 0.62ms. PBKDF2 login about 35ms
- verifyEvidenceChain 5k records: 185.81ms O(n), top measured cost
- 500 synthetic 3D nodes: 19 FPS SwiftShader software rendering, 10 draw calls.
  No thousands-of-nodes claim. Real-GPU performance unproven
- Load test: 5 orgs x 20 concurrent mission creates, 100 unique, zero cross-tenant leak

## Deployment shape for buyer
- Buyer Cloudflare account, own Worker + D1, own secrets:
  AETHERMIND_ACCOUNT_KEY, RESEND_API_KEY, EMAIL_FROM, APP_BASE_URL, RESEND_WEBHOOK_SECRET
- Cron */5 for email outbox retry and observability evaluation
- Backup export is owner-run with drill verification; off-site copy is buyer responsibility
