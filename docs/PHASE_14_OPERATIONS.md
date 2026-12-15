# AETHERMIND Phase 14 — Operations

## Health

- `GET /api/health/live` — process up, no DB dependency.
- `GET /api/health/ready` / `GET /api/health` — DB `SELECT 1` must pass.
- Every API response carries `X-Request-Id`, `X-API-Version: 1`,
  `Server-Timing`. Send your own `X-Request-Id` (8-64 chars
  `[A-Za-z0-9_-]`) to correlate client and server logs.

## Metrics and logs

- `GET /api/ops/metrics` (platform-admin session only): real counters for
  the serving isolate since start — requests, 5xx, by status/route,
  avg/max duration. Resets on redeploy. Not a substitute for external
  monitoring; wire a log drain + uptime check before production claims.
- Structured JSON log lines for 5xx and >1s requests: requestId, method,
  route template, status, durationMs. No query strings, bodies, or tokens.

## Jobs runbook

States: `queued -> leased -> completed | queued (retry) | dead | cancelled`.

- Enqueue: `POST /api/jobs` (write role, `Idempotency-Key` supported).
- Claim: `POST /api/jobs/claim {workerId, leaseSeconds}` returns job +
  `leaseToken`. Heartbeat before lease expiry.
- Complete/fail must present `workerId + fencingToken + leaseToken`;
  mismatch means the lease was reclaimed — stop, do not retry the mutation.
- Failures back off 5s, 10s, 20s... cap 1h; at `maxAttempts` the job is
  `dead` (dead-letter). Inspect via `GET /api/jobs?status=dead` and
  `GET /api/jobs/:id` event history.
- Recovery: expired leases are claimable automatically;
  `POST /api/jobs/recover` (admin) dead-letters exhausted expired leases
  and reports claimable count.
- Emergency stop blocks enqueue and claim; in-flight leases can still
  complete/fail so work is not stranded.

## Deploy gate (not done in Phase 14)

Owner approval -> fresh D1 backup + drill -> deploy worker (migration 0004
applies on first normalized request, additive) -> live verify health,
jobs claim/complete, export, pagination, headers, console -> push main.
Rollback: previous worker version, or `db/migrations/0004_rollback.sql`
(drops job tables/indexes; deletion columns remain, harmless).

## Data operations

- Export: `GET /api/org/export` (admin) — capped JSON, secrets excluded.
- Deletion: owner `POST /api/org/deletion-request {confirmName}` records
  intent only; operator completes out of band after retention checks.
  `POST /api/org/deletion-cancel` clears it.
- Backups contain password hashes: treat as secret, chmod 600, never commit.
