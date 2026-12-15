# Phase 16 Reliability & Performance
Measured local only (node:sqlite in-memory, single process, median of 5; not D1/production):
- 2,000 agents/missions: searchAgents page100 2.74ms/38,250B; SQL search 1.50ms; listMissions page100 0.62ms/34,967B; stats 0.35ms; login PBKDF2 34.68ms. Indexes used: agents org+reputation, missions org+created, ledger org.
- Slice bench 10k: searchAgents 8.57ms, listMissions 0.67ms, stats 1.12ms; verifyEvidenceChain 5,000 records 185.81ms O(n), paid twice per frontend load (stats+evidence) — top backend cost.
- listJobs offset 9,900: 21.29ms (temp B-tree); claim among 10k queued 3.85ms.
- Frontend ?perf=500 headless SwiftShader software GL: 19 FPS, overflow 0. Not real-GPU evidence.
- Backup drill (strengthened): latest backup aethermind-db-20261215T073316Z.sql 714 rows, FK 0, ledger balanced, evidence gaps 0, integrity ok, migrations 0001-0004 (pre-0005 backup, flagged in output). Truncated 1-table file now DRILL FAIL.
- Migrations 0001-0005 repeatable via applyMigration; raw SQL repeat of 0002/0004 fails on duplicate column (documented); full reverse rollback+reapply verified by slice.
- Concurrency: job claim 20→1 winner; duplicate settlement 10→1; concurrent refunds safe; cap races reproduced (see findings, open).
