# AETHERMIND Phase 12 — Production-Grade Data Architecture (2026-12-15, local only, NOT deployed)

## Data model audit (legacy)
Legacy staging: `aethermind_entities(kind,id,org_id,doc)` JSON documents + `aethermind_meta`
sessions. Every write loaded the whole store, mutated in memory, then `DELETE` + reinserted
every entity in one batch. Risks found:
1. Lost updates: two concurrent writers each overwrite the other's changes (whole-store save).
2. No version/optimistic concurrency, no idempotency keys: retries duplicate agents/missions/ledger.
3. No FKs/indexes beyond (kind,org_id); orphan/cross-tenant references possible in documents.
4. Defects: mission could assign another org's agent; reputation applied without org check;
   ledger accepted another org's missionId; duplicate settlement possible; swarm duplicate runs;
   security scan duplicated open events; sessions never expired; white-label had no role check.
5. Float money amounts; evidence chain had no sequence uniqueness under concurrency.

## Normalized schema
`db/migrations/0001_normalized_schema.sql` (additive; legacy tables untouched):
organizations, users (unique email), memberships (unique org+user), sessions (expiry/revoke),
organization_settings, agents (unique org+id, version), agent_capabilities (composite FK),
missions (status CHECK, SIM-USD CHECK, composite FK to agents, version, last_transition_id),
mission_assignments, mission_events (unique idempotency), workflow_definitions,
workflow_executions (unique org+mission+idempotency), reputation_events,
evidence_records (unique org+seq, unique org+hash), ledger_accounts, ledger_journals
(unique settlement-per-mission partial index, unique idempotency), ledger_entries
(one-sided CHECK, integer minor units, simulation=1 CHECK), security_events
(unique open dedupe), audit_records, licenses, idempotency_keys, schema_migrations.
Tenant ownership is enforced by org_id on every table plus composite foreign keys
(e.g. missions(org_id,assigned_agent_id) -> agents(org_id,id)).

## Repository
`worker/src/db.mjs`: entity-level atomic writes via D1 batch; conditional updates with
version checks (agents, missions, settings, org); guarded inserts keyed by a unique
transition id so a losing concurrent transition writes no event/audit/reputation;
idempotency keys for agent/mission/swarm/ledger/transition; evidence append retries on
unique-seq contention; balanced-journal validation; duplicate settlement rejected by
check + partial unique index; session expiry (7 days) + revocation; role checks for
emergency stop and white-label. Worker routes to it only when
`AETHERMIND_DATA_MODE=normalized`; default legacy preserves current staging behaviour.

## Migration
`db/migrate.mjs`: audits source (duplicates, orphans, invalid, unbalanced journals,
cross-org assignment), applies versioned migration with checksum guard, inserts with
INSERT OR IGNORE (idempotent), skips/reports orphans, never deletes original data,
verifies foreign_key_check + journal balance + counts. Rollback:
`db/migrations/0001_rollback.sql` drops only normalized tables; legacy documents remain
the source of truth, so rollback = revert data mode after verified backup.

## Hero redesign (same pass)
Living Agent Universe moved into the hero (right panel, above fold): glowing central
core, 4 orbital rings, agent nodes with halos from real workspace data, glass stat
panels (agents/missions/proof/security, DEMO-labelled when demo org), gradient display
typography, no empty black space. Mobile stacks copy, stats, then universe.
Screenshots: screenshots/phase12-desktop.png, phase12-hero.png, phase12-mobile.png,
phase12-mobile-universe.png. Console errors: none. Demo flow shows 6 DEMO agents.

## Known limitations / not production-ready
- NOT deployed. Staging still runs legacy entity store until owner approves:
  verified D1 backup/export, migration rehearsal against staging export, deploy,
  flip AETHERMIND_DATA_MODE=normalized, live verification, rollback ready.
- D1 batch atomicity assumed per Cloudflare semantics; local tests use node:sqlite
  adapter mirroring that interface (serialized batches). Load/concurrency on real D1 untested.
- Evidence append is retry-based; very high write contention needs a sequencer/queue.
- No rate limiting, CSRF hardening, backups/monitoring, or independent security audit yet.
- Finance remains SIM-USD simulation only. No mainnet, no real funds, no signing.

## Deployment (2026-12-15, owner approved)
- Verified D1 backup: backups/aethermind-db-20261215T053435Z.sql
  sha256 de57c3963744597525b630fffe3949ea3f24b9769fc8ed77e7901636fd8ee996
  Restore rehearsal: 97 legacy entities + 9 sessions imported cleanly locally.
- Migration rehearsal on staging export (db/rehearse-staging.mjs): audit duplicates 0,
  orphans 0, invalid 0; FK violations 0; unbalanced journals 0; rerun inserted 0 (idempotent).
  Counts: organizations 3, users 3, agents 8, missions 3, evidence 23, ledger entries 6, audit 40.
- Remote D1: normalized schema + 161 migrated rows applied additively; legacy
  aethermind_entities untouched (rollback = remove AETHERMIND_DATA_MODE var + redeploy;
  full restore from backup export if ever needed).
- Deployed Worker version 9f9d227b-7371-4b6d-8467-7eb8c299c900 with
  AETHERMIND_DATA_MODE=normalized and premium hero. Health: dataMode normalized,
  mainnet false, realFunds false, finance simulation-only.
- Live verification passed: demo login (6 DEMO agents), register/login, create agent in
  universe data, mission draft->settled (8 transitions), SIM ledger balanced (10/10),
  duplicate settlement rejected, evidence chain ok, cross-tenant 403, emergency stop
  blocks/releases, swarm simulation labelled. Tests 35/35. Console errors none.
  Screenshots screenshots/live-phase12-desktop.png + live-phase12-mobile.png
  (identical deployed assets, API routed to live Worker; headless Chromium cannot
  reach workers.dev through VM proxy). Fixed 3D race: module polls agent data and
  redraws, so nodes render regardless of load order.
- Still staging, not production-ready: no rate limiting/CSRF hardening, backups are
  manual exports, no monitoring/load test/independent audit. Finance SIM-USD only.
