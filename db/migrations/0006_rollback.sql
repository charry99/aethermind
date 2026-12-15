-- Phase 17 rollback: removes account-security tables. Added nullable columns remain
-- (SQLite/D1 column-drop would require table rebuild); they are inert without Phase 17 code.
DROP TABLE IF EXISTS email_outbox;
DROP TABLE IF EXISTS login_lockouts;
DROP TABLE IF EXISTS mfa_recovery_codes;
DROP TABLE IF EXISTS account_tokens;
DROP INDEX IF EXISTS uq_sessions_session_id;
DELETE FROM schema_migrations WHERE version = '0006_account_security';
