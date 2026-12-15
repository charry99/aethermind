-- Phase 15 rollback: drops only integration tables, preserves all prior data.
DROP TABLE IF EXISTS external_replay_nonces;
DROP TABLE IF EXISTS external_events;
DROP TABLE IF EXISTS external_negotiations;
DROP TABLE IF EXISTS external_agents;
DELETE FROM schema_migrations WHERE version='0005_agent_integrations';
