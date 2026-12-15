-- Rollback for 0002: drops ONLY tables created by 0002 and removes its migration row.
-- Columns added by 0002 to 0001 tables are left in place: they are additive, defaulted
-- and inert for 0001 code, and DROP COLUMN support varies across SQLite/D1 versions.
-- Run only after a verified backup. Legacy entity store is untouched.
PRAGMA foreign_keys = OFF;
DROP TABLE IF EXISTS user_settings;
DROP TABLE IF EXISTS api_keys;
DROP TABLE IF EXISTS subscriptions;
DROP TABLE IF EXISTS usage_events;
DROP TABLE IF EXISTS org_invites;
DROP TABLE IF EXISTS alliances;
DROP TABLE IF EXISTS negotiations;
DROP TABLE IF EXISTS mission_logs;
DROP TABLE IF EXISTS mission_dependencies;
DROP TABLE IF EXISTS agent_permissions;
DELETE FROM schema_migrations WHERE version = '0002_backend_upgrade';
PRAGMA foreign_keys = ON;
