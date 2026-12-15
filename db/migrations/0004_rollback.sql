-- Rollback 0004: drops job tables + Phase 14 indexes.
-- organizations.deletion_* columns remain (SQLite/D1 column drop is not portable);
-- they are nullable and ignored by pre-Phase-14 code.
DROP TABLE IF EXISTS execution_job_events;
DROP TABLE IF EXISTS execution_jobs;
DROP INDEX IF EXISTS idx_missions_org_created;
DROP INDEX IF EXISTS idx_agents_org_created;
DROP INDEX IF EXISTS idx_ledger_journals_org_created;
DROP INDEX IF EXISTS idx_workflows_org_created;
DROP INDEX IF EXISTS idx_licenses_org_created;
DROP INDEX IF EXISTS idx_api_keys_org_created;
DELETE FROM schema_migrations WHERE version = '0004_scalability_jobs';
