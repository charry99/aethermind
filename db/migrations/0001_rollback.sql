-- Rollback for 0001: drops ONLY normalized tables. Legacy aethermind_entities/meta untouched,
-- so rollback = revert Worker DATA_MODE to legacy; original JSON documents remain the source.
-- Run only after verified backup. Order respects foreign keys.
PRAGMA foreign_keys = OFF;
DROP TABLE IF EXISTS idempotency_keys;
DROP TABLE IF EXISTS licenses;
DROP TABLE IF EXISTS audit_records;
DROP TABLE IF EXISTS security_events;
DROP TABLE IF EXISTS ledger_entries;
DROP TABLE IF EXISTS ledger_journals;
DROP TABLE IF EXISTS ledger_accounts;
DROP TABLE IF EXISTS evidence_records;
DROP TABLE IF EXISTS reputation_events;
DROP TABLE IF EXISTS workflow_executions;
DROP TABLE IF EXISTS workflow_definitions;
DROP TABLE IF EXISTS mission_events;
DROP TABLE IF EXISTS mission_assignments;
DROP TABLE IF EXISTS missions;
DROP TABLE IF EXISTS agent_capabilities;
DROP TABLE IF EXISTS agents;
DROP TABLE IF EXISTS organization_settings;
DROP TABLE IF EXISTS sessions;
DROP TABLE IF EXISTS memberships;
DROP TABLE IF EXISTS users;
DROP TABLE IF EXISTS organizations;
DROP TABLE IF EXISTS schema_migrations;
PRAGMA foreign_keys = ON;
