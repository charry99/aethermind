# AETHERMIND Phase 14 — Scalability Report

Verdict: **PASS WITH FINDINGS** (local scope). Not production-ready.
No deploy, no push, staging untouched.

## Test evidence (actual runs, 2026-12-15)

- Baseline: 68/68 pass. Final: **77/77 pass, 0 fail, 0 skipped**
  (`npm test`, 9 new Phase 14 tests in `tests/phase14.test.mjs`).
- Load test: 5 orgs x 20 concurrent mission creates = 100 concurrent,
  49.6-400 ms wall (node:sqlite single process), 100 unique IDs, zero
  cross-tenant rows, ledger balanced per org, duplicate idempotency keys
  converge to one mission.
- Job claim contention: 10 concurrent claims on 1 job, exactly 1 winner;
  stale worker complete rejected by fencing after reclaim.
- Bench: `node db/bench-phase14.mjs 2000` before/after table in
  PHASE_14_ARCHITECTURE.md. Payload per list call cut ~20x
  (763 KB -> 38 KB agents, 698 KB -> 35 KB missions at 2,000 rows).
- Backup drill: PASS (98 rows, FK violations 0) on existing backup.
  Migration 0004 idempotent replay + rollback tested; org data preserved.

## What these numbers do NOT prove

- Single-process in-memory SQLite is not D1. Real D1 latency, write
  serialization, and multi-isolate behaviour are unmeasured until a
  staging deploy + load test is approved.
- 100 concurrent creates is a correctness test, not a capacity claim.
  No production-scale throughput is claimed.
- 3D: 500 synthetic nodes measured previously at 17 FPS under SwiftShader
  software rendering; real-GPU performance still unmeasured. Frontend now
  loads at most 200 agents/missions for the universe view.

## Findings

1. Unbounded lists were the top bottleneck — fixed with pagination caps.
2. Mission list sort used a temp B-tree — fixed with composite index
   (EXPLAIN QUERY PLAN verified).
3. No durable execution model existed — jobs table with leases/fencing/
   retry/dead-letter added; runner itself is future work.
4. No correlation IDs or request metrics — added, isolate-scoped.
5. License expiry did not downgrade limits — fixed via effectiveEdition.
6. Evidence verification O(n) per stats call — open; needs incremental
   checkpoint hash if evidence grows past ~10k records/org.
7. Offset pagination + per-isolate rate limits — open, documented.

## Acceptance criteria

Existing tests pass (68/68 baseline preserved), new reliability tests pass
(9/9), tenant isolation intact (cross-tenant job/export tests), mission
execution idempotent, DB integrity verified (FK drill, migration checksum),
backup recovery successful, observability from real events only,
performance claims reproducible via bench script, limitations documented.
