# Phase 19 — Observability (LOCAL ONLY, not deployed)

Verdict: **PASS WITH FINDINGS**. Staging only, not production-ready.
Finance stays SIM-USD simulation-only; mainnet/real funds off; demo read-only
and tenant isolation preserved. Checkpoint:
`checkpoints/pre-phase19-20261215.tgz`, SHA-256
`176a0055f827bda2c85f44c597cc63b9b44afa5392d98a6766f63cab920e4dd9`, chmod 600.

Tests: baseline 106/106 → **113/113 pass, 0 fail, 0 skipped**
(`tests/phase19.test.mjs`, 7 tests).

## Implemented

- Migration `db/migrations/0008_observability.sql` (+ rollback; drops only ops
  tables, app data untouched): `ops_request_metrics` (minute buckets),
  `ops_error_events`, `ops_health_checks`, `ops_alert_events`,
  `ops_backup_runs`. `SCHEMA_0008` kept byte-identical (test-asserted).
- Structured logs (`structuredLog`): JSON lines with redaction of
  token/secret/password/authorization/cookie/api-key/credential/session/otp/
  email/phone/address/user-agent keys, email-shaped values, bearer/prefix
  secrets and long hex. Internal-error logs carry error name only, never the
  message, body, query string, IP, or PII.
- Persisted bounded metrics: every normalized `/api/*` request upserts a
  minute bucket (method, normalized route with ids collapsed to `:id`,
  status class, count, errors, duration total/max). 5xx also writes an error
  event (request id, route, status, code only). Persistence runs via
  `ctx.waitUntil` in production; failures never break the response.
  Route normalization fixed so plain words (`agents`) are not collapsed.
- Retention (`pruneObservability`, run on cron): metrics 30d, errors 30d +
  5,000 cap, health checks 30d + 10,000 cap, resolved alerts 90d, backup
  runs 365d. `OPS_METRICS_RETENTION_DAYS` / `OPS_ERROR_CAP` override within
  clamped bounds.
- Deep readiness: `GET /api/health/ready` (and `/api/health`) in normalized
  mode runs database ping, migration completeness (0001–0008), required
  tables, email backlog/dead, job dead/expired leases, SIM ledger balance,
  and provider configured-flags (booleans only). Overall ok/degraded/down;
  503 only when down. `/api/health/live` stays a cheap liveness probe.
- Alert rules (7): readiness_down (critical), ledger_unbalanced (critical),
  error_rate_15m >20% with ≥20 requests (high), synthetic_down (high),
  email_dead, jobs_dead, backup_stale >26h with no successful run recorded
  (medium). Firing alerts dedupe by rule, resolve automatically when the
  signal clears, and are evaluated on the existing `*/5` cron and via
  `POST /api/ops/alerts/evaluate` (platform admin).
- Alert provider interface: `ALERT_WEBHOOK_URL` (https required) +
  optional `ALERT_WEBHOOK_SECRET` HMAC-SHA256 signature
  (`X-Aethermind-Signature: sha256=…` over `timestamp.body`), 5s timeout.
  **Truthful delivery:** unconfigured → `delivery_status=not_configured`,
  `sent=false`, never claimed sent. Delivery is attempted once per new
  firing alert; no retry queue yet.
- Synthetic checks: internal deep-readiness check on cron and via
  `POST /api/ops/synthetic`; external `GET /api/health/live` only when
  `SYNTHETIC_ENABLED=1` with `SYNTHETIC_BASE_URL`/`APP_BASE_URL` (https).
  Disabled external checks are recorded as degraded/not-enabled and excluded
  from uptime math. Dashboard synthetic ok-rate is over recorded checks
  only; zero checks → `okRate: null`, never 100%.
- Backup ledger + automation: `ops_backup_runs` records kind
  (export/drill/restore), status, rows, SHA-256, location label.
  `node db/ops-backup.mjs <backup.sql> [--record-db <sqlite>]` restores an
  export into throwaway SQLite, verifies integrity/FK/ledger/evidence
  sequence, prints one JSON line. Verified locally on the Phase 17 backup:
  934 rows, FK 0, ledger balanced, DRILL success. Platform admins record
  live runs via `POST /api/ops/backup-runs`.
- Admin ops dashboard: `GET /api/ops/dashboard` + `GET /api/ops/alerts`
  (platform-admin session only; API keys and org admins blocked, 403).
  Real persisted aggregates (1h/24h, top routes, status classes), recent
  errors, alerts with delivery status, synthetic summary, latest checks,
  backup runs, retention and provider flags. Frontend card in Admin Console
  with Sync / Run synthetic / Evaluate alerts; empty and error states invent
  nothing.

## Backup schedule / runbook (owner-operated; nothing runs paid)

The Worker cannot export D1 itself. Schedule (owner machine or CI, free):

1. Daily export: `wrangler d1 export aethermind-db --remote --output backups/aethermind-db-<UTC>.sql`
   (contains password hashes — chmod 600, never commit/share).
2. Drill: `node db/ops-backup.mjs backups/aethermind-db-<UTC>.sql`
   Expect `"ok":true`; non-zero exit means the backup is not trustworthy.
3. Record: platform-admin `POST /api/ops/backup-runs` with the printed
   `kind/status/rows/sha256/locationLabel/startedAt/finishedAt`.
   Until recorded, `backup_stale` correctly keeps firing.
4. Restore (only with owner approval): restore into a new D1 database,
   run the drill against its export, rebind staging, verify
   `/api/health/ready` and a mission flow before calling it recovered.
5. Keep at least 7 daily exports; delete older only after a newer drill
   passes. Rollback for this phase: redeploy previous Worker, or apply
   `0008_rollback.sql` (ops tables only).

Example cron (owner machine): `15 3 * * *` export + drill + record script.

## Visual QA

`screenshots/phase19-desktop.png` / `phase19-mobile.png`: Admin ops card with
mocked API payload in the exact `opsDashboard()` shape (labelled mock in
`qa-phase19-local.cjs`), overflow 0 at 1440×1000 and 390×844, console
errors none. No live data claim.

## Remaining limits

- No live alert delivery, synthetic external check, or backup recording
  proven on staging; all provider evidence is injected-fetch/local.
- Alert delivery has no retry/backoff queue; a failed webhook is recorded
  `failed` and not re-sent until the alert resolves and re-fires.
- Metrics persistence adds one D1 upsert per API request (waitUntil);
  D1 write cost/throughput at scale is unmeasured. Minute buckets only —
  no percentiles, traces, or log aggregation service.
- Deep readiness runs several aggregate queries per call; do not poll it
  at high frequency. `/api/health/live` is the cheap probe.
- Backup export/record still needs an owner-run schedule; the Worker only
  detects staleness. No off-site backup copy is configured.
- Phase 15–18 limits still open: DNS TOCTOU, A2A JWS, MCP OAuth,
  fixture-only protocol compatibility, no live Resend delivery, no
  external audit/monitoring service, per-isolate rate limits.

## Next gate (owner approval needed)

Fresh D1 backup + drill → deploy staging (migration 0008 applies via Worker
init; cron already `*/5`) → record the backup run → live readiness/ops
dashboard/alert-evaluate retest → optionally set `ALERT_WEBHOOK_URL` secret
and `SYNTHETIC_ENABLED=1` → push main only after approval.

> **Deployed 2026-12-15:** Phases 18-20 live on staging (Worker 21424c99), migrations 0007/0008 applied, cron */5, /sale/ live, tests 116/116. Email provider still unconfigured (truthful queued_no_provider, webhook 501). PASS WITH FINDINGS, staging only.
