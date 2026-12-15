# AETHERMIND Phase 14 — Architecture

Local only. Not deployed, not pushed. Staging remains Phase 13 fix build
(worker `4368c2bc`, commit `72b145ad`). No production, paid infra, billing,
mainnet, or real finance. Finance stays SIM-USD simulation only.

## Current architecture (measured, not assumed)

```text
Browser (public/index.html, Three.js vendored, Orbitron/Inter local)
  |  Bearer session or amk_ API key, /api/* and /api/v1/* (alias)
Cloudflare Worker (worker/src/index.mjs)
  |-- security.mjs      headers, CSRF, per-IP + per-principal rate limits
  |-- observability.mjs correlation IDs, structured logs, isolate metrics
  |-- db.mjs            normalized repository (agents/missions/ledger/evidence)
  |-- upgrade.mjs       orgs, licenses, subscription config, keys, export
  |-- jobs.mjs          durable execution jobs (Phase 14)
  `-- D1 (SQLite dialect) migrations 0001-0004, composite tenant FKs
Local dev/tests: node:sqlite adapter exposing the D1 interface.
```

Trust boundaries unchanged from Phase 13 audit: every tenant query carries
`org_id`, composite FKs enforce it, API keys are scope-checked and blocked
from admin surfaces, platform-admin is DB-only.

## Bottlenecks measured before changes

`node db/bench-phase14.mjs 2000` (node:sqlite in-memory, single process,
2,000 agents + 2,000 missions seeded directly; local numbers only):

| Path | Before | After |
|---|---|---|
| searchAgents | 2,000 rows, 762,671 B, 20.31 ms median | page 100, 38,250 B, 2.53 ms |
| searchAgents q | loaded all, filtered in JS, 19.9 ms | SQL LIKE, 1.12 ms |
| listMissions | 2,000 rows, 697,781 B, 12.88 ms, temp B-tree sort | page 100, 34,967 B, 0.60 ms, index sort |
| stats | 11 count queries, 0.39 ms | 1 aggregate query, 0.34 ms |
| listAudit LIMIT 100 | 0.27 ms | 0.28 ms (already bounded) |
| login PBKDF2 100k | 26.07 ms | 25.82 ms (unchanged, by design) |

Conclusion: the real bottleneck was unbounded response size, not D1 query
speed at this scale. No evidence justifies replacing D1.

## Changes

- Pagination everywhere lists were unbounded: `limit` default 100, max 500,
  `offset` max 100,000 (agents, missions, ledger, evidence, security, audit,
  licenses, api-keys; jobs return pagination metadata). Frontend requests
  `limit=200` for agents/missions/ledger.
- SQL-side agent search (name/description/category LIKE, escaped).
- Migration `0004_scalability_jobs`: `execution_jobs` + `execution_job_events`,
  org deletion-request columns, indexes `idx_missions_org_created`,
  `idx_agents_org_created`, `idx_ledger_journals_org_created`,
  `idx_workflows_org_created`, `idx_licenses_org_created`,
  `idx_api_keys_org_created`, job claim/lease indexes. Rollback file included;
  deletion columns remain after rollback (nullable, ignored by old code).
- Durable jobs: enqueue (idempotent, edition pending cap, emergency-stop
  guarded), atomic claim (single UPDATE, oldest ready), lease + heartbeat,
  fencing token increments per claim, complete/fail require owner+fencing+
  lease token, exponential backoff (5s doubling, cap 1h), dead-letter at
  max attempts, expired-lease reclaim, recovery sweep, cancel, event history.
  This is a lease/record system. It does not run external agents and is not
  claimed as distributed execution; claim atomicity is proven in one SQLite
  process (10 concurrent claims, 1 winner). D1 serializes writes server-side,
  but multi-isolate claim contention is untested until deployed.
- API: `/api/v1/*` alias, unsupported `/api/vN/` 404, `X-API-Version: 1`,
  `/api/health/live` (no DB), `/api/health/ready` + `/api/health` (DB check),
  per-principal rate buckets in addition to per-IP.
- Observability: `X-Request-Id` correlation (client-supplied validated or
  generated), `Server-Timing`, structured JSON logs for 5xx/slow (>1s) with
  route template only (no query/body/token), `/api/ops/metrics`
  platform-admin only, isolate-scoped real counters.
- SaaS: org data export (admin, capped 500/collection, secrets excluded),
  deletion request/cancel safeguard (org-owner + exact name confirm, no data
  deleted by the call), license-expiry downgrade to starter limits
  (`effectiveEdition`), 20 active API-key cap, pending-job edition caps.
  Subscription remains config-only, `payment_status='none'`, no billing.
- Frontend: bounded list requests, animation loop pauses when tab hidden,
  material texture dispose on redraw.

## Remaining limitations

- D1 single-writer serialization is the write ceiling; no load test against
  real D1 yet. Evidence-chain verification is O(n) full scan per stats call.
- Rate limiting and metrics are per-isolate memory; production needs
  Cloudflare rate rules + external monitoring/log drain.
- Job workers are external callers of the claim API; no built-in runner,
  no Cron/Queue binding configured (would need deploy approval).
- Session token in localStorage, CSP `unsafe-inline`, no MFA/reset
  (Phase 13 open items, unchanged).
- Offset pagination degrades at very deep offsets; cursor pagination is the
  next step if registries exceed ~50k rows/org.
