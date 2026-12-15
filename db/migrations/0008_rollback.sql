-- Phase 19 rollback: drops only observability tables. App data is untouched.
DROP TABLE IF EXISTS ops_backup_runs;
DROP TABLE IF EXISTS ops_alert_events;
DROP TABLE IF EXISTS ops_health_checks;
DROP TABLE IF EXISTS ops_error_events;
DROP TABLE IF EXISTS ops_request_metrics;
DELETE FROM schema_migrations WHERE version = '0008_observability';
